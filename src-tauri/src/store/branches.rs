//! Branches of a conversation: forking at an edited message and the branch navigator data.
//!
//! Role: Rust port of `fork` and `branchInfo` of `ui/src/data/adapters/store/memory.ts`. A branch
//! is a conversation with `forked_from_id`, `root_id` and `fork_seq`: it holds a copy of the
//! messages before the edited one, then the edited message. Branches share the root's working
//! folder (`session_dir`), because pi's `fork` keeps the source session's cwd
//! (docs/piano-fase-6-storage.md, "Decisioni di progetto").
//! Called by: [`super::conversations::history`] (navigator data) and [`super::commands`] (fork).

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use super::conversations::now;
use super::{Result, StoreError};

/// `(forked_from_id, fork_seq)` of a conversation, or `None` when it does not exist.
fn fork_point(conn: &Connection, id: &str) -> Result<Option<(Option<String>, Option<i64>)>> {
  Ok(
    conn
      .query_row("SELECT forked_from_id, fork_seq FROM conversations WHERE id = ?1", [id], |r| {
        Ok((r.get(0)?, r.get(1)?))
      })
      .optional()?,
  )
}

/// Id of the message at position `seq` of a chat, or "" when there is none.
fn message_id_at(conn: &Connection, id: &str, seq: i64) -> Result<String> {
  let found: Option<String> = conn
    .query_row(
      "SELECT id FROM messages WHERE conversation_id = ?1 AND seq = ?2",
      params![id, seq],
      |r| r.get(0),
    )
    .optional()?;
  Ok(found.unwrap_or_default())
}

/// Branch navigator data for the message at `seq` of chat `id` (the UI's `MessageBranchInfo`).
///
/// The message was authored by the nearest ancestor-or-self `A` that was not forked after `seq`.
/// If `A` itself forked at `seq`, the alternatives are its siblings under the same parent;
/// otherwise `A` holds the original and its children forked at `seq` are the alternatives.
/// Returns `None` when the message has no alternative version.
pub fn branch_info(conn: &Connection, id: &str, seq: i64) -> Result<Option<Value>> {
  let Some(mut author) = fork_point(conn, id)?.map(|p| (id.to_string(), p)) else {
    return Ok(None);
  };
  // Walk up while the author forked after this message: that part of its history is inherited.
  while let (_, (Some(parent), Some(fork_seq))) = &author
    && *fork_seq > seq
  {
    let parent = parent.clone();
    match fork_point(conn, &parent)? {
      Some(p) => author = (parent, p),
      None => break,
    }
  }
  let (author_id, (author_parent, author_fork_seq)) = author;
  let group = match (&author_parent, author_fork_seq) {
    (Some(parent), Some(fs)) if fs == seq => parent.clone(),
    _ => author_id.clone(),
  };
  let mut stmt = conn.prepare("SELECT id FROM conversations WHERE forked_from_id = ?1 AND fork_seq = ?2 ORDER BY created_at, rowid")?;
  let children = stmt
    .query_map(params![group, seq], |r| r.get::<_, String>(0))?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  let mut variants = vec![group];
  variants.extend(children);
  if variants.len() < 2 {
    return Ok(None);
  }
  let current = variants.iter().position(|v| *v == author_id).unwrap_or(0);
  let mut list = Vec::with_capacity(variants.len());
  for (index, v) in variants.iter().enumerate() {
    list.push(
      json!({ "conversation_id": v, "message_id": message_id_at(conn, v, seq)?, "index": index }),
    );
  }
  Ok(Some(json!({
    "total": variants.len(),
    // 1-based: the ported BranchNavigator prints it as is ("1 / 2").
    "current_index": current + 1,
    "prev_branch_conversation_id": if current > 0 { json!(variants[current - 1]) } else { Value::Null },
    "next_branch_conversation_id": if current + 1 < variants.len() { json!(variants[current + 1]) } else { Value::Null },
    "variants": list,
  })))
}

/// Creates a branch of `conversation_id` that diverges at `source_message_id`, whose content is
/// replaced by `new_content`. Returns the UI's `ForkResult`.
///
/// The branch copies title, profile, metadata, folder and project of the source (a branch of a
/// project chat works in the same project folder; a branch of a side thread is an ordinary chat, as
/// in AION_Agents, so the parent link is not copied) and starts without a pi
/// session or `pi_entry_id`s: pi's own `fork` creates the session the first time the branch runs.
pub fn fork(
  conn: &Connection,
  conversation_id: &str,
  source_message_id: &str,
  new_content: &str,
) -> Result<Value> {
  let tx = conn.unchecked_transaction()?;
  let source = tx
    .query_row(
      "SELECT title, profile_slug, metadata, folder_id, root_id, session_dir, project_id FROM conversations WHERE id = ?1",
      [conversation_id],
      |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, String>(5)?, r.get::<_, Option<String>>(6)?)),
    )
    .optional()?;
  let at = tx
    .query_row(
      "SELECT seq, role, body FROM messages WHERE conversation_id = ?1 AND id = ?2",
      params![conversation_id, source_message_id],
      |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
    )
    .optional()?;
  let (
    Some((title, profile, metadata, folder, root, session_dir, project)),
    Some((at_seq, role, body)),
  ) = (source, at)
  else {
    return Err(StoreError::new(
      "not_found",
      format!("cannot fork {conversation_id}: message {source_message_id} not found"),
    ));
  };

  let branch_id = uuid::Uuid::new_v4().to_string();
  let edited_id = uuid::Uuid::new_v4().to_string();
  let stamp = now(&tx)?;
  let root_id = root.unwrap_or_else(|| conversation_id.to_string());
  tx.execute(
    "INSERT INTO conversations (id, title, profile_slug, metadata, folder_id, created_at, updated_at, forked_from_id, root_id, fork_seq, session_dir, project_id)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?11)",
    params![branch_id, title, profile, metadata, folder, stamp, conversation_id, root_id, at_seq, session_dir, project],
  )?;
  // Everything before the edited message is shared history; `pi_entry_id` is deliberately not copied.
  tx.execute(
    "INSERT INTO messages (conversation_id, id, seq, role, content, created_at, body)
     SELECT ?1, id, seq, role, content, created_at, body FROM messages WHERE conversation_id = ?2 AND seq < ?3",
    params![branch_id, conversation_id, at_seq],
  )?;
  // The edited copy: same attachments and metadata, but a fresh id, the new text and no timeline.
  let mut edited_body: Map<String, Value> = serde_json::from_str(&body)?;
  edited_body.insert("timeline".into(), Value::Null);
  tx.execute(
    "INSERT INTO messages (conversation_id, id, seq, role, content, created_at, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    params![branch_id, edited_id, at_seq, role, new_content, stamp, Value::Object(edited_body).to_string()],
  )?;
  tx.commit()?;
  Ok(
    json!({ "conversation_id": branch_id, "message_id": edited_id, "root_conversation_id": root_id, "fork_seq": at_seq }),
  )
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::conversations::{delete, history, list, upsert_message};
  use crate::store::open_in_memory;

  /// Seeds chat `a` with user q1 / assistant a1 / user q2 / assistant a2.
  fn seed(conn: &Connection) {
    for (id, role, text) in [
      ("m1", "user", "q1"),
      ("m2", "assistant", "a1"),
      ("m3", "user", "q2"),
      ("m4", "assistant", "a2"),
    ] {
      upsert_message(
        conn,
        "a",
        &json!({ "id": id, "role": role, "content": text, "timeline": [{ "type": "text" }] }),
      )
      .unwrap();
    }
  }

  /// Scenario: forking copies the messages before the edited one, then the edited copy, and records the branch point.
  #[test]
  fn fork_copies_messages_before_the_edited_one_and_records_the_branch_point() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    let r = fork(&conn, "a", "m3", "q2 edited").unwrap();
    let branch = r["conversation_id"].as_str().unwrap();
    assert_eq!(r["root_conversation_id"], "a");
    assert_eq!(r["fork_seq"], 3);
    let msgs = history(&conn, branch).unwrap();
    let texts: Vec<_> = msgs.iter().map(|m| m["content"].as_str().unwrap()).collect();
    assert_eq!(texts, ["q1", "a1", "q2 edited"]);
    assert_eq!(msgs[2]["id"], r["message_id"]);
    assert_ne!(msgs[2]["id"], "m3");
    assert!(msgs[2]["timeline"].is_null());
    // The branch shares the root's working folder.
    let dir: String = conn
      .query_row("SELECT session_dir FROM conversations WHERE id = ?1", [branch], |r| r.get(0))
      .unwrap();
    assert_eq!(dir, "a");
  }

  /// Scenario: navigator data appears only on the forked message, for both the original and the branch.
  #[test]
  fn navigator_data_for_the_forked_message_only() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    let r = fork(&conn, "a", "m3", "q2 edited").unwrap();
    let branch = r["conversation_id"].as_str().unwrap().to_string();

    let original = history(&conn, "a").unwrap();
    assert!(original[0].get("branches").is_none());
    let info = &original[2]["branches"];
    assert_eq!(info["total"], 2);
    assert_eq!(info["current_index"], 1);
    assert_eq!(info["prev_branch_conversation_id"], Value::Null);
    assert_eq!(info["next_branch_conversation_id"], json!(branch));
    assert_eq!(info["variants"][1]["message_id"], r["message_id"]);

    let forked = history(&conn, &branch).unwrap();
    assert!(forked[1].get("branches").is_none());
    assert_eq!(forked[2]["branches"]["current_index"], 2);
    assert_eq!(forked[2]["branches"]["prev_branch_conversation_id"], "a");
  }

  /// Scenario: deleting a chat removes its whole branch subtree and reports the chat first.
  #[test]
  fn deletes_the_whole_branch_subtree() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    let b1 = fork(&conn, "a", "m3", "x").unwrap()["conversation_id"].as_str().unwrap().to_string();
    let b1_msg = history(&conn, &b1).unwrap()[0]["id"].as_str().unwrap().to_string();
    let b2 =
      fork(&conn, &b1, &b1_msg, "y").unwrap()["conversation_id"].as_str().unwrap().to_string();
    let outcome = delete(&conn, "a").unwrap();
    assert_eq!(outcome.ids[0], "a");
    assert_eq!(outcome.ids.len(), 3);
    assert!(outcome.ids.contains(&b1) && outcome.ids.contains(&b2));
    assert!(list(&conn, None).unwrap().is_empty());
    // Messages went with their chats (FK cascade).
    let left: i64 = conn.query_row("SELECT count(*) FROM messages", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
    assert_eq!(outcome.orphan_dirs, ["a"]);
  }

  /// Scenario: deleting only a branch keeps the shared working folder (the root still uses it).
  #[test]
  fn deleting_a_branch_keeps_the_shared_folder() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    let b = fork(&conn, "a", "m3", "x").unwrap()["conversation_id"].as_str().unwrap().to_string();
    let outcome = delete(&conn, &b).unwrap();
    assert_eq!(outcome.ids, [b]);
    assert!(outcome.orphan_dirs.is_empty());
  }

  /// Scenario: forking from an unknown message fails with `not_found`.
  #[test]
  fn fork_throws_when_the_source_message_is_unknown() {
    let conn = open_in_memory().unwrap();
    seed(&conn);
    assert_eq!(fork(&conn, "a", "nope", "x").unwrap_err().code, "not_found");
    assert_eq!(fork(&conn, "missing", "m1", "x").unwrap_err().code, "not_found");
  }
}
