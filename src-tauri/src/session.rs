//! pi session files of the conversations: creation, lookup and binding to the index.
//!
//! Role: T4 of docs/piano-fase-6-storage.md. pi keeps the model's context in a JSONL file per
//! conversation; the shell decides where those files live (`<app data>/sessions/`) and what
//! working folder each one points to (`<app data>/files/<files_dir>/`), because pi must never
//! pick paths by itself. The UI's pi chat adapter (`ui/src/data/adapters/pi/session-sync.ts`) asks
//! [`conv_session`] which file a chat uses, tells pi to `switch_session` to it, and reports back
//! what pi created (`conv_set_session`) and which entry each user prompt became
//! (`msg_set_pi_entry`). These three commands are deliberately not part of the UI ports.
//!
//! Safety: conversation ids are validated with `store::is_safe_id`; every session path stays
//! under `<data>/sessions` and every working folder under `<data>/files` (a corrupted row or a
//! hostile argument can never make the shell write or delete elsewhere).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::store::sessions::{self, ParentFork, UserMessage};
use crate::store::{IndexState, Result, StoreError, conversations, is_safe_id};

/// Version of pi's session header we write (pi/bin/pi/docs/session-format.md, "Session Version").
const SESSION_VERSION: u32 = 3;

/// Answer of `conv_session`: everything the adapter needs to put pi on this conversation.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
  /// File to `switch_session` to. `None` for a branch that has no session yet: pi's `fork`
  /// creates it from the parent's session (see `parent`).
  pub session_path: Option<String>,
  /// Working folder of the chat (`files/<files_dir>`, canonical), also the `cwd` of the header.
  pub cwd: String,
  /// The file was created by this call (new chat, or a stored file that had disappeared).
  pub created: bool,
  /// Fork point for a branch without session; `None` for roots and when it cannot be resolved
  /// (the adapter then asks again with `force_new`).
  pub parent: Option<ParentFork>,
  /// User messages of the transcript with their pi entry ids, for the realignment step.
  pub user_messages: Vec<UserMessage>,
}

/// Canonical form of `path`, or `path` itself when it does not exist. pi reports canonical paths
/// (on macOS `/private/var/...` for `/var/...`), so everything we hand out or store is canonical
/// to make the adapter's string comparison with `get_state.sessionFile` reliable.
fn canon(path: &Path) -> PathBuf {
  std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Writes a session file that holds only pi's header line, refusing to overwrite an existing file.
///
/// pi accepts such a file in `switch_session` and takes the tools' cwd from the header (spike T0).
fn write_header(path: &Path, cwd: &Path, stamp: &str) -> Result<()> {
  let header = json!({ "type": "session", "version": SESSION_VERSION, "id": uuid::Uuid::new_v4().to_string(), "timestamp": stamp, "cwd": cwd.display().to_string() });
  let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
  file.write_all(format!("{header}\n").as_bytes())?;
  Ok(())
}

/// Creates a fresh header-only session for `conversation_id` in `sessions_dir` and returns its
/// path. The name is `<id>.jsonl`; when that file is taken (a leftover) a random suffix is added.
fn create_session_file(sessions_dir: &Path, conversation_id: &str, cwd: &Path, stamp: &str) -> Result<PathBuf> {
  std::fs::create_dir_all(sessions_dir)?;
  let mut path = sessions_dir.join(format!("{conversation_id}.jsonl"));
  if path.exists() {
    path = sessions_dir.join(format!("{conversation_id}-{}.jsonl", &uuid::Uuid::new_v4().simple().to_string()[..8]));
  }
  write_header(&path, cwd, stamp)?;
  Ok(canon(&path))
}

/// Resolves the session of a conversation, creating the file when a root chat has none.
///
/// - Known `pi_session`: returned as is (re-created as a header-only file if it vanished).
/// - Root chat (or `force_new`) without session: creates `files/<files_dir>/` and
///   `sessions/<id>.jsonl`, and binds it to the chat.
/// - Branch without session: nothing is created; `session_path` is `None` and `parent` says where
///   it forks from. The adapter then calls pi's `fork` and binds the result with [`set_session`].
///
/// `force_new` is the fallback for a branch whose parent cannot be forked (parent never ran, its
/// message is gone): the branch simply starts with an empty context of its own.
pub fn session_info(conn: &Connection, data_dir: &Path, conversation_id: &str, force_new: bool) -> Result<SessionInfo> {
  // An unsent chat has no row yet (the user message is written in parallel): create it like an upsert would.
  conversations::ensure(conn, conversation_id)?;
  let row = sessions::get_row(conn, conversation_id)?.ok_or_else(|| StoreError::new("not_found", "conversation vanished"))?;
  if !is_safe_id(&row.files_dir) {
    return Err(StoreError::new("invalid_id", "invalid conversation folder"));
  }
  let cwd_dir = data_dir.join("files").join(&row.files_dir);
  std::fs::create_dir_all(&cwd_dir)?;
  let cwd = canon(&cwd_dir);
  // Created up front so `canon` resolves it: stored paths are canonical, so the containment check must be too.
  let sessions_dir = data_dir.join("sessions");
  std::fs::create_dir_all(&sessions_dir)?;
  let sessions_root = canon(&sessions_dir);
  let user_messages = sessions::user_messages(conn, conversation_id)?;
  let stamp = conversations::now(conn)?;
  let respond = |session_path: Option<PathBuf>, created: bool, parent: Option<ParentFork>| SessionInfo {
    session_path: session_path.map(|p| p.display().to_string()),
    cwd: cwd.display().to_string(),
    created,
    parent,
    user_messages: user_messages.clone(),
  };

  if let Some(stored) = &row.pi_session {
    let path = PathBuf::from(stored);
    if !within(&sessions_root, &path) {
      return Err(StoreError::new("invalid_input", "stored pi session is outside the sessions folder"));
    }
    if path.is_file() {
      return Ok(respond(Some(canon(&path)), false, None));
    }
    // The file was deleted behind our back: restart it empty at the same path so the chat keeps working.
    std::fs::create_dir_all(&sessions_dir)?;
    write_header(&path, &cwd, &stamp)?;
    return Ok(respond(Some(canon(&path)), true, None));
  }

  let is_branch = row.forked_from_id.is_some() && !force_new;
  if is_branch {
    let parent = match (&row.forked_from_id, row.fork_seq) {
      (Some(parent_id), Some(seq)) => sessions::parent_fork(conn, parent_id, seq)?,
      _ => None,
    };
    return Ok(respond(None, false, parent));
  }

  let path = create_session_file(&sessions_dir, conversation_id, &cwd, &stamp)?;
  sessions::set_pi_session(conn, conversation_id, Some(&path.display().to_string()))?;
  Ok(respond(Some(path), true, None))
}

/// True when `path` is lexically inside `root` and has no `..` component (the file may not exist yet).
fn within(root: &Path, path: &Path) -> bool {
  path.starts_with(root) && !path.components().any(|c| c.as_os_str() == "..")
}

/// Binds the session file pi created (via `fork` or realignment) to the conversation.
///
/// The path must be an existing file inside `<data>/sessions` (checked after `canonicalize`, so a
/// symlink cannot lead out). A superseded file of the same chat is deleted when nobody else uses
/// it: rewinding a chat replaces its file, and keeping the old ones would only leak disk space.
pub fn set_session(conn: &Connection, data_dir: &Path, conversation_id: &str, path: &str) -> Result<()> {
  if !is_safe_id(conversation_id) {
    return Err(StoreError::new("invalid_id", "invalid conversation id"));
  }
  let sessions_root = canon(&data_dir.join("sessions"));
  let canonical = std::fs::canonicalize(path).map_err(|_| StoreError::new("invalid_input", "pi session file does not exist"))?;
  if !canonical.starts_with(&sessions_root) || !canonical.is_file() {
    return Err(StoreError::new("invalid_input", "pi session must be a file inside the sessions folder"));
  }
  let canonical_text = canonical.display().to_string();
  let previous = sessions::get_row(conn, conversation_id)?.and_then(|r| r.pi_session);
  sessions::set_pi_session(conn, conversation_id, Some(&canonical_text))?;
  if let Some(old) = previous
    && old != canonical_text
  {
    let old_path = PathBuf::from(&old);
    if within(&sessions_root, &canon(&old_path)) && !sessions::session_in_use(conn, &old, conversation_id)? {
      let _ = std::fs::remove_file(&old_path);
    }
  }
  Ok(())
}

/// `<app data>` of the running app.
fn data_dir(app: &AppHandle) -> Result<PathBuf> {
  app.path().app_data_dir().map_err(|e| StoreError::new("internal", format!("cannot resolve the app data folder: {e}")))
}

/// Which pi session file a conversation uses (creating it for a new root chat). Called by the pi
/// chat adapter before every prompt. `force_new` is explained on [`session_info`].
#[tauri::command]
pub async fn conv_session(app: AppHandle, state: State<'_, IndexState>, id: String, force_new: Option<bool>) -> Result<SessionInfo> {
  let data = data_dir(&app)?;
  state.with(|c| session_info(c, &data, &id, force_new.unwrap_or(false)))
}

/// Records the session file pi created for a conversation (after `fork`).
#[tauri::command]
pub async fn conv_set_session(app: AppHandle, state: State<'_, IndexState>, id: String, path: String) -> Result<()> {
  let data = data_dir(&app)?;
  state.with(|c| set_session(c, &data, &id, &path))
}

/// Records the pi entry id a user message became, so a later turn can rewind pi to before it.
#[tauri::command]
pub async fn msg_set_pi_entry(state: State<'_, IndexState>, id: String, message_id: String, entry_id: String) -> Result<()> {
  state.with(|c| sessions::set_pi_entry(c, &id, &message_id, &entry_id))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::branches::fork;
  use crate::store::conversations::upsert_message;
  use crate::store::open_in_memory;

  /// Fresh data folder for one test.
  fn data_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aion-session-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  /// Scenario: a new root chat gets its folder and a header-only session file bound to it; asking again returns the same file.
  #[test]
  fn creates_a_root_session_once() {
    let data = data_dir("root");
    let conn = open_in_memory().unwrap();
    let first = session_info(&conn, &data, "c1", false).unwrap();
    assert!(first.created && first.parent.is_none());
    let path = PathBuf::from(first.session_path.clone().unwrap());
    assert!(path.starts_with(canon(&data.join("sessions"))));
    let lines: Vec<_> = std::fs::read_to_string(&path).unwrap().lines().map(str::to_string).collect();
    assert_eq!(lines.len(), 1);
    let header: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!((header["type"].as_str(), header["version"].as_i64()), (Some("session"), Some(3)));
    assert_eq!(header["cwd"].as_str().unwrap(), first.cwd);
    assert!(Path::new(&first.cwd).ends_with("files/c1"));

    let second = session_info(&conn, &data, "c1", false).unwrap();
    assert_eq!((second.created, second.session_path), (false, first.session_path));
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a stored session file that was deleted is re-created empty at the same path.
  #[test]
  fn recreates_a_vanished_session_file() {
    let data = data_dir("vanished");
    let conn = open_in_memory().unwrap();
    let first = session_info(&conn, &data, "c1", false).unwrap();
    std::fs::remove_file(first.session_path.as_ref().unwrap()).unwrap();
    let again = session_info(&conn, &data, "c1", false).unwrap();
    assert!(again.created);
    assert!(Path::new(again.session_path.as_ref().unwrap()).is_file());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: unsafe conversation ids never reach the file system.
  #[test]
  fn rejects_unsafe_ids() {
    let data = data_dir("unsafe");
    let conn = open_in_memory().unwrap();
    for bad in ["..", "a/b", ""] {
      assert_eq!(session_info(&conn, &data, bad, false).unwrap_err().code, "invalid_id");
    }
    assert!(!data.join("sessions").exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a branch has no session of its own (pi's fork creates it) and shares the root's working folder; force_new gives it an empty one.
  #[test]
  fn branch_defers_to_pi_fork_and_force_new_starts_empty() {
    let data = data_dir("branch");
    let conn = open_in_memory().unwrap();
    for (id, role) in [("m1", "user"), ("m2", "assistant")] {
      upsert_message(&conn, "a", &serde_json::json!({ "id": id, "role": role, "content": id })).unwrap();
    }
    let root = session_info(&conn, &data, "a", false).unwrap();
    sessions::set_pi_entry(&conn, "a", "m1", "e1").unwrap();
    let branch = fork(&conn, "a", "m1", "edited").unwrap()["conversation_id"].as_str().unwrap().to_string();

    let info = session_info(&conn, &data, &branch, false).unwrap();
    assert_eq!(info.session_path, None);
    assert!(!info.created);
    assert_eq!(info.cwd, root.cwd, "branches share the root's working folder");
    let parent = info.parent.unwrap();
    assert_eq!((parent.id.as_str(), parent.fork_entry_id.as_deref(), parent.fork_ordinal), ("a", Some("e1"), 0));
    assert_eq!(parent.session_path, root.session_path);

    let fresh = session_info(&conn, &data, &branch, true).unwrap();
    assert!(fresh.created);
    assert_ne!(fresh.session_path, root.session_path);
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: binding a pi-created session replaces and deletes the old file, and refuses paths outside sessions/.
  #[test]
  fn set_session_validates_the_path_and_removes_the_superseded_file() {
    let data = data_dir("set");
    let conn = open_in_memory().unwrap();
    let first = session_info(&conn, &data, "c1", false).unwrap();
    let old = first.session_path.unwrap();
    let new = data.join("sessions/forked.jsonl");
    std::fs::write(&new, "{}\n").unwrap();
    set_session(&conn, &data, "c1", &new.display().to_string()).unwrap();
    assert!(!Path::new(&old).exists(), "the superseded file is removed");
    let stored = sessions::get_row(&conn, "c1").unwrap().unwrap().pi_session.unwrap();
    assert_eq!(PathBuf::from(&stored), canon(&new));

    let outside = data.join("outside.jsonl");
    std::fs::write(&outside, "x").unwrap();
    assert_eq!(set_session(&conn, &data, "c1", &outside.display().to_string()).unwrap_err().code, "invalid_input");
    assert_eq!(set_session(&conn, &data, "c1", &data.join("sessions/missing.jsonl").display().to_string()).unwrap_err().code, "invalid_input");
    assert_eq!(set_session(&conn, &data, "../x", &new.display().to_string()).unwrap_err().code, "invalid_id");
    assert!(outside.exists());
    let _ = std::fs::remove_dir_all(&data);
  }
}
