//! Index-side bookkeeping of pi sessions: which JSONL file belongs to which conversation and
//! which pi entry each user message became.
//!
//! Role: the SQL half of T4 (docs/piano-fase-6-storage.md). `conversations.pi_session` and
//! `messages.pi_entry_id` are written ONLY here (the generic message upserts never touch
//! them) and read only by [`crate::session`], which adds the file-system half. The UI never sees
//! these columns through the `conversations` port: they are exposed to the pi chat adapter alone,
//! through the `conv_session`, `conv_set_session` and `msg_set_pi_entry` commands.
//! Every function takes a `&Connection`, so the tests use an in-memory database.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{Result, StoreError};

/// Session-related columns of one conversation.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionRow {
  /// pi JSONL file of the chat, `None` until the first turn (root) or the first fork (branch).
  pub pi_session: Option<String>,
  /// Chat folder name under `sessions/` (the root's id; branches share their root's).
  pub session_dir: String,
  pub forked_from_id: Option<String>,
  pub fork_seq: Option<i64>,
}

/// One user message of a transcript with the pi entry it was sent as (if known).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserMessage {
  pub id: String,
  pub seq: i64,
  /// pi's `entryId` for this prompt; `None` for chats from before Phase 6, rejected turns and the
  /// messages a branch copied from its parent.
  pub pi_entry_id: Option<String>,
}

/// Reads the session columns of a conversation; `None` when it does not exist.
pub fn get_row(conn: &Connection, conversation_id: &str) -> Result<Option<SessionRow>> {
  Ok(
    conn
      .query_row(
        "SELECT pi_session, session_dir, forked_from_id, fork_seq FROM conversations WHERE id = ?1",
        [conversation_id],
        |r| {
          Ok(SessionRow {
            pi_session: r.get(0)?,
            session_dir: r.get(1)?,
            forked_from_id: r.get(2)?,
            fork_seq: r.get(3)?,
          })
        },
      )
      .optional()?,
  )
}

/// Binds a conversation to a pi session file (or clears it with `None`). Path validation is the
/// caller's job: this layer only stores. Errors with `not_found` for an unknown chat.
pub fn set_pi_session(conn: &Connection, conversation_id: &str, path: Option<&str>) -> Result<()> {
  let n = conn.execute(
    "UPDATE conversations SET pi_session = ?2 WHERE id = ?1",
    params![conversation_id, path],
  )?;
  if n == 0 {
    return Err(StoreError::new("not_found", format!("unknown conversation {conversation_id}")));
  }
  Ok(())
}

/// True when another conversation than `except` is bound to `path` (used before deleting a file).
pub fn session_in_use(conn: &Connection, path: &str, except: &str) -> Result<bool> {
  let n: i64 = conn.query_row(
    "SELECT count(*) FROM conversations WHERE pi_session = ?1 AND id <> ?2",
    params![path, except],
    |r| r.get(0),
  )?;
  Ok(n > 0)
}

/// Records the pi entry id of a user message. `not_found` when the message is not stored (for
/// example its write failed): the caller logs it and moves on, the next turn just cannot realign.
pub fn set_pi_entry(
  conn: &Connection,
  conversation_id: &str,
  message_id: &str,
  entry_id: &str,
) -> Result<()> {
  if entry_id.is_empty() || entry_id.len() > 128 {
    return Err(StoreError::new("invalid_input", "invalid pi entry id"));
  }
  let n = conn.execute(
    "UPDATE messages SET pi_entry_id = ?3 WHERE conversation_id = ?1 AND id = ?2",
    params![conversation_id, message_id, entry_id],
  )?;
  if n == 0 {
    return Err(StoreError::new(
      "not_found",
      format!("message {message_id} not found in {conversation_id}"),
    ));
  }
  Ok(())
}

/// User messages of a chat in transcript order, with their pi entry ids.
pub fn user_messages(conn: &Connection, conversation_id: &str) -> Result<Vec<UserMessage>> {
  let mut stmt = conn.prepare("SELECT id, seq, pi_entry_id FROM messages WHERE conversation_id = ?1 AND role = 'user' ORDER BY seq")?;
  let rows = stmt
    .query_map([conversation_id], |r| {
      Ok(UserMessage { id: r.get(0)?, seq: r.get(1)?, pi_entry_id: r.get(2)? })
    })?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  Ok(rows)
}

/// Where a branch diverges from its parent, in terms pi understands.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParentFork {
  pub id: String,
  /// The parent's pi session file, if the parent ever ran a turn.
  pub session_path: Option<String>,
  /// pi entry id of the parent's user message at `fork_seq`, if recorded.
  pub fork_entry_id: Option<String>,
  /// Zero-based position of that message among the parent's user messages: the index into pi's
  /// `get_fork_messages` when the entry id is not recorded (messages a branch inherited).
  pub fork_ordinal: i64,
}

/// Fork point of a branch (`forked_from_id` + `fork_seq`); `None` when the parent or its message
/// at `fork_seq` is gone, in which case the branch must start a fresh session.
pub fn parent_fork(
  conn: &Connection,
  parent_id: &str,
  fork_seq: i64,
) -> Result<Option<ParentFork>> {
  let Some(parent) = get_row(conn, parent_id)? else { return Ok(None) };
  let users = user_messages(conn, parent_id)?;
  // The edited message is always a user message of the parent at exactly `fork_seq`.
  let Some(ordinal) = users.iter().position(|m| m.seq == fork_seq) else { return Ok(None) };
  Ok(Some(ParentFork {
    id: parent_id.to_string(),
    session_path: parent.pi_session,
    fork_entry_id: users[ordinal].pi_entry_id.clone(),
    fork_ordinal: ordinal as i64,
  }))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::branches::fork;
  use crate::store::conversations::upsert_message;
  use crate::store::open_in_memory;
  use serde_json::json;

  /// Chat `a`: user m1 / assistant m2 / user m3 / assistant m4.
  fn seed(conn: &Connection) {
    for (id, role) in [("m1", "user"), ("m2", "assistant"), ("m3", "user"), ("m4", "assistant")] {
      upsert_message(conn, "a", &json!({ "id": id, "role": role, "content": id })).unwrap();
    }
  }

  /// Scenario: a pi entry id is stored on a user message, survives a later upsert of the same message, and unknown ids fail.
  #[test]
  fn stores_the_pi_entry_id_and_upserts_keep_it() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    set_pi_entry(&conn, "a", "m1", "e1").unwrap();
    upsert_message(&conn, "a", &json!({ "id": "m1", "role": "user", "content": "edited text" }))
      .unwrap();
    let users = user_messages(&conn, "a").unwrap();
    assert_eq!(
      users.iter().map(|m| m.pi_entry_id.as_deref()).collect::<Vec<_>>(),
      [Some("e1"), None]
    );
    assert_eq!(set_pi_entry(&conn, "a", "nope", "e").unwrap_err().code, "not_found");
    assert_eq!(set_pi_entry(&conn, "a", "m1", "").unwrap_err().code, "invalid_input");
  }

  /// Scenario: the session path is bound to the chat, replaced, cleared; unknown chats are refused.
  #[test]
  fn binds_and_clears_the_session_path() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    assert_eq!(get_row(&conn, "a").unwrap().unwrap().pi_session, None);
    set_pi_session(&conn, "a", Some("/s/a.jsonl")).unwrap();
    assert_eq!(get_row(&conn, "a").unwrap().unwrap().pi_session.as_deref(), Some("/s/a.jsonl"));
    assert!(session_in_use(&conn, "/s/a.jsonl", "other").unwrap());
    assert!(!session_in_use(&conn, "/s/a.jsonl", "a").unwrap());
    set_pi_session(&conn, "a", None).unwrap();
    assert_eq!(get_row(&conn, "zzz").unwrap(), None);
    assert_eq!(set_pi_session(&conn, "zzz", None).unwrap_err().code, "not_found");
  }

  /// Scenario: a branch's fork point is the parent's user message at fork_seq, with its entry id and ordinal; its own messages start without entry ids.
  #[test]
  fn resolves_the_parent_fork_point() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    set_pi_entry(&conn, "a", "m3", "e3").unwrap();
    set_pi_session(&conn, "a", Some("/s/a.jsonl")).unwrap();
    let r = fork(&conn, "a", "m3", "edited").unwrap();
    let branch = r["conversation_id"].as_str().unwrap();
    let row = get_row(&conn, branch).unwrap().unwrap();
    assert_eq!(
      (row.forked_from_id.as_deref(), row.fork_seq, row.pi_session.as_deref()),
      (Some("a"), Some(3), None)
    );
    let p = parent_fork(&conn, "a", 3).unwrap().unwrap();
    assert_eq!(
      p,
      ParentFork {
        id: "a".into(),
        session_path: Some("/s/a.jsonl".into()),
        fork_entry_id: Some("e3".into()),
        fork_ordinal: 1
      }
    );
    assert!(user_messages(&conn, branch).unwrap().iter().all(|m| m.pi_entry_id.is_none()));
    // A fork point that is not a user message of the parent resolves to nothing.
    assert_eq!(parent_fork(&conn, "a", 2).unwrap(), None);
    assert_eq!(parent_fork(&conn, "gone", 1).unwrap(), None);
  }
}
