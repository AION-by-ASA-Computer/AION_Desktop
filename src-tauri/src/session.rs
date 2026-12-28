//! pi session files of the conversations: creation, lookup and binding to the index.
//!
//! Role: T3 of the "one folder per chat" plan (T4 of docs/piano-fase-6-storage.md for the
//! original design). pi keeps the model's context in a JSONL file per conversation; the shell
//! decides where those files live and what working folder each one points to, because pi must
//! never pick paths by itself. Paths come from [`crate::layout`]:
//!
//! ```text
//! <app data>/sessions/<session_dir>/workspace/          cwd of the chat (header of the JSONL)
//! <app data>/sessions/<session_dir>/.pi/<chat id>.jsonl  context of one chat (root or branch)
//! <app data>/sessions/_pi/                             staging for files pi creates itself
//! ```
//!
//! A chat of a project works in the project folder instead (the user's real folder, see
//! `crate::projects`): the header's `cwd` is that folder, while `.pi/` and `uploads/` stay in
//! `sessions/<session_dir>/`. The header is realigned when the project is relinked to a moved
//! folder (see [`align_header_cwd`]).
//!
//! The UI's pi chat adapter (`ui/src/data/adapters/pi/session-sync.ts`) asks [`conv_session`]
//! which file a chat uses, tells pi to `switch_session` to it, and reports back what pi created
//! (`conv_set_session`) and which entry each user prompt became (`msg_set_pi_entry`). These three
//! commands are deliberately not part of the UI ports.
//!
//! Where pi writes the file made by its `fork` command (checked with pi 1.10.0): in the staging
//! folder, which is its `PI_CODING_AGENT_SESSION_DIR`; and it writes none while the fork holds no
//! message. [`set_session`] moves the file into the chat's `.pi/`, creates an empty one there when
//! pi wrote none, and also accepts a file already in the chat's `.pi/`. The adapter MUST then
//! `switch_session` to the path `conv_set_session` returns, because pi still points at the old one.
//!
//! Safety: conversation ids are validated with `store::is_safe_id`; a stored or reported session
//! path must be a `.jsonl` inside `sessions/<chat folder>/.pi/` or in `sessions/_pi/` and nowhere
//! else (a corrupted row or a hostile argument can never make the shell write or delete elsewhere).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::layout;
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
  /// Working folder of the chat, canonical, also the `cwd` of the header:
  /// `sessions/<session_dir>/workspace`, or the project folder for a chat of a project.
  pub cwd: String,
  /// Folder of the chat group on disk (`sessions/<session_dir>`, canonical), where `uploads/`
  /// live. Explicit because it is no longer always the parent of `cwd` (project chats).
  pub session_root: String,
  /// A session header was rewritten by this call (the project folder moved): the adapter must
  /// `switch_session` even when pi already has the file open, so pi reloads the new `cwd`.
  pub reload: bool,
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

/// True when `path` is a place where a pi session file may live: `<sessions>/_pi/<file>.jsonl`
/// (staging) or `<sessions>/<chat folder>/.pi/<file>.jsonl`. `sessions_root` must be canonical.
///
/// Purely lexical (the file may not exist yet) and strict about the depth, so a session path can
/// never point into `uploads/`, `workspace/` or outside `sessions/`. Used both before trusting a
/// stored `pi_session` and before deleting a superseded file.
pub(crate) fn is_context_location(sessions_root: &Path, path: &Path) -> bool {
  if !layout::is_within(sessions_root, path) {
    return false;
  }
  let Ok(rel) = path.strip_prefix(sessions_root) else { return false };
  let parts: Vec<String> =
    rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
  let is_jsonl = |file: &str| file.ends_with(".jsonl") && file.len() > ".jsonl".len();
  match parts.as_slice() {
    [stage, file] => stage.eq_ignore_ascii_case(layout::STAGING_DIR) && is_jsonl(file),
    [dir, ctx, file] => {
      ctx == layout::CONTEXT_DIR && is_safe_id(dir) && !layout::is_reserved(dir) && is_jsonl(file)
    }
    _ => false,
  }
}

/// `<dir>/<stem>.jsonl`, or `<dir>/<stem>-<8 random hex>.jsonl` when that name is taken (a
/// leftover from an earlier run), so creating or moving a file never overwrites another one.
fn unique_jsonl(dir: &Path, stem: &str) -> PathBuf {
  let plain = dir.join(format!("{stem}.jsonl"));
  if !plain.exists() {
    return plain;
  }
  dir.join(format!("{stem}-{}.jsonl", &uuid::Uuid::new_v4().simple().to_string()[..8]))
}

/// Writes a session file that holds only pi's header line, refusing to overwrite an existing file.
///
/// pi accepts such a file in `switch_session` and takes the tools' cwd from the header (spike T0
/// of Phase 6). The parent folder (`.pi/` or `_pi/`) is created here because it may not exist yet.
fn write_header(path: &Path, cwd: &Path, stamp: &str) -> Result<()> {
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent)?;
  }
  let header = json!({ "type": "session", "version": SESSION_VERSION, "id": uuid::Uuid::new_v4().to_string(), "timestamp": stamp, "cwd": cwd.display().to_string() });
  let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
  file.write_all(format!("{header}\n").as_bytes())?;
  Ok(())
}

/// Creates a fresh header-only session for `conversation_id` in the `.pi/` folder of the root
/// chat `session_dir` and returns its canonical path. The name is `<id>.jsonl`, with a random
/// suffix when that file is taken.
fn create_session_file(
  data_dir: &Path,
  session_dir: &str,
  conversation_id: &str,
  cwd: &Path,
  stamp: &str,
) -> Result<PathBuf> {
  // `context_file` validates the chat id (the folder id was validated by the caller's `workspace_dir`).
  layout::context_file(data_dir, session_dir, conversation_id)?;
  let ctx_dir = layout::context_dir(data_dir, session_dir)?;
  std::fs::create_dir_all(&ctx_dir)?;
  let path = unique_jsonl(&ctx_dir, conversation_id);
  write_header(&path, cwd, stamp)?;
  Ok(canon(&path))
}

/// Rewrites the `cwd` of the header of the session file `path` when it is not `cwd`. Returns
/// whether the file changed.
///
/// Needed for project chats: their working folder is the project folder, which the user can move
/// and relink; pi takes the tools' cwd from the header, so a stale header would make the agent
/// work in a folder that no longer exists. Only the first line changes, and the file is replaced
/// atomically (pi appends to it by path, never through a long-lived handle across turns).
/// A file whose first line is not a pi header is left alone.
fn align_header_cwd(path: &Path, cwd: &Path) -> Result<bool> {
  let Ok(text) = std::fs::read_to_string(path) else { return Ok(false) };
  let (first, rest) = text.split_once('\n').unwrap_or((text.as_str(), ""));
  let Ok(mut header) = serde_json::from_str::<serde_json::Value>(first) else { return Ok(false) };
  let wanted = cwd.display().to_string();
  if header.get("type").and_then(|t| t.as_str()) != Some("session")
    || header.get("cwd").and_then(|c| c.as_str()) == Some(wanted.as_str())
  {
    return Ok(false);
  }
  header["cwd"] = serde_json::Value::String(wanted);
  crate::profiles::write_atomic(path, &format!("{header}\n{rest}"))?;
  Ok(true)
}

/// Working folder of a conversation: the canonical project folder for a project chat (error
/// `project_folder_missing` when it is gone: no turn may run in a folder that does not exist),
/// else `sessions/<session_dir>/workspace`, created on demand.
fn chat_cwd(
  conn: &Connection,
  data_dir: &Path,
  conversation_id: &str,
  session_dir: &str,
) -> Result<PathBuf> {
  if let Some(root) = crate::projects::store::root_of_conversation(conn, conversation_id)? {
    if !root.is_dir() {
      return Err(crate::projects::active::folder_missing());
    }
    return Ok(canon(&root));
  }
  // Validates the folder name (and refuses the reserved `_pi`) before anything is created.
  let workspace = layout::workspace_dir(data_dir, session_dir)?;
  std::fs::create_dir_all(&workspace)?;
  Ok(canon(&workspace))
}

/// Resolves the session of a conversation, creating the file when a root chat has none.
///
/// - Known `pi_session`: returned as is (re-created as a header-only file if it vanished).
/// - Root chat (or `force_new`) without session: creates `sessions/<session_dir>/workspace/` and
///   `sessions/<session_dir>/.pi/<id>.jsonl`, and binds it to the chat.
/// - Branch without session: nothing is created; `session_path` is `None` and `parent` says where
///   it forks from. The adapter then calls pi's `fork` and binds the result with [`set_session`].
///
/// `force_new` is the fallback for a branch whose parent cannot be forked (parent never ran, its
/// message is gone): the branch simply starts with an empty context of its own, in the `.pi/`
/// folder of its root chat like every other file of the group.
pub fn session_info(
  conn: &Connection,
  data_dir: &Path,
  conversation_id: &str,
  force_new: bool,
) -> Result<SessionInfo> {
  // An unsent chat has no row yet (the user message is written in parallel): create it like an upsert would.
  conversations::ensure(conn, conversation_id)?;
  let row = sessions::get_row(conn, conversation_id)?
    .ok_or_else(|| StoreError::new("not_found", "conversation vanished"))?;
  let cwd = chat_cwd(conn, data_dir, conversation_id, &row.session_dir)?;
  // Created so it canonicalizes like `cwd` (a project chat has no `workspace/` inside it).
  let group_dir = layout::session_root(data_dir, &row.session_dir)?;
  std::fs::create_dir_all(&group_dir)?;
  let session_root = canon(&group_dir);
  // Created up front so `canon` resolves it: stored paths are canonical, so the containment check must be too.
  let sessions_dir = layout::sessions_root(data_dir);
  std::fs::create_dir_all(&sessions_dir)?;
  let sessions_root = canon(&sessions_dir);
  let user_messages = sessions::user_messages(conn, conversation_id)?;
  let stamp = conversations::now(conn)?;
  let respond = |session_path: Option<PathBuf>,
                 created: bool,
                 parent: Option<ParentFork>,
                 reload: bool| SessionInfo {
    session_path: session_path.map(|p| p.display().to_string()),
    cwd: cwd.display().to_string(),
    session_root: session_root.display().to_string(),
    reload,
    created,
    parent,
    user_messages: user_messages.clone(),
  };

  if let Some(stored) = &row.pi_session {
    let path = PathBuf::from(stored);
    if !is_context_location(&sessions_root, &path) {
      return Err(StoreError::new(
        "invalid_input",
        "stored pi session is outside the chat's .pi folder",
      ));
    }
    if path.is_file() {
      let reload = align_header_cwd(&path, &cwd)?;
      return Ok(respond(Some(canon(&path)), false, None, reload));
    }
    // The file was deleted behind our back: restart it empty at the same path so the chat keeps working.
    write_header(&path, &cwd, &stamp)?;
    return Ok(respond(Some(canon(&path)), true, None, false));
  }

  let is_branch = row.forked_from_id.is_some() && !force_new;
  if is_branch {
    let parent = match (&row.forked_from_id, row.fork_seq) {
      (Some(parent_id), Some(seq)) => sessions::parent_fork(conn, parent_id, seq)?,
      _ => None,
    };
    // pi forks from the parent's file and the branch inherits its cwd: realign the parent first.
    // Same chat group, same working folder; the path is only trusted inside `sessions/`.
    let mut reload = false;
    if let Some(parent_path) = parent.as_ref().and_then(|p| p.session_path.as_deref()) {
      let parent_path = canon(Path::new(parent_path));
      if is_context_location(&sessions_root, &parent_path) {
        reload = align_header_cwd(&parent_path, &cwd)?;
      }
    }
    return Ok(respond(None, false, parent, reload));
  }

  let path = create_session_file(data_dir, &row.session_dir, conversation_id, &cwd, &stamp)?;
  sessions::set_pi_session(conn, conversation_id, Some(&path.display().to_string()))?;
  Ok(respond(Some(path), true, None, false))
}

/// Moves `from` to `to` (rename, falling back to copy + remove across file systems).
fn move_file(from: &Path, to: &Path) -> Result<()> {
  if std::fs::rename(from, to).is_ok() {
    return Ok(());
  }
  std::fs::copy(from, to)?;
  std::fs::remove_file(from)?;
  Ok(())
}

/// True when `path` is a `.jsonl` directly in the staging folder `<sessions>/_pi/` that does not
/// exist: the session of a fork that kept no message, which pi has not written (see [`set_session`]).
/// `sessions_root` must be canonical.
///
/// The folder is canonicalized, since the missing file itself cannot be. A symlink with that name
/// does exist (`symlink_metadata` does not follow it), so it still goes through the strict checks.
fn is_unwritten_fork(sessions_root: &Path, path: &Path) -> bool {
  let missing = matches!(
    std::fs::symlink_metadata(path),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound
  );
  let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return false };
  let parent = canon(parent);
  missing
    && parent == sessions_root.join(layout::STAGING_DIR)
    && is_context_location(sessions_root, &parent.join(name))
}

/// Binds the session file pi created (via `fork` or realignment) to the conversation and returns
/// the FINAL canonical path of that file.
///
/// `path` must be an existing `.jsonl` that, after `canonicalize` (so a symlink cannot lead out),
/// sits either in the staging folder `sessions/_pi/` or in the `.pi/` folder of THIS chat's own
/// root folder; anything else is refused with `invalid_input`. A file found in staging is MOVED
/// into the chat's `.pi/` (a free name is picked there), so every context of a chat group ends up
/// next to its files. The returned path differs from `path` in that case and the adapter must
/// `switch_session` to it.
///
/// A staging path whose file does NOT exist is the other thing pi reports: it writes a session only
/// once it holds a user or assistant message, so a fork before the first message of a chat
/// (regenerating or editing that message) leaves a path and no file. There is no context to adopt
/// then, and the chat gets a fresh header-only file in its own `.pi/` (see [`is_unwritten_fork`]).
///
/// A superseded file of the same chat is deleted when it sits in some `.pi/` or in `_pi/` and
/// nobody else uses it: rewinding a chat replaces its file, and keeping the old ones would only
/// leak disk space. Paths anywhere else are never deleted.
pub fn set_session(
  conn: &Connection,
  data_dir: &Path,
  conversation_id: &str,
  path: &str,
) -> Result<String> {
  if !is_safe_id(conversation_id) {
    return Err(StoreError::new("invalid_id", "invalid conversation id"));
  }
  let row = sessions::get_row(conn, conversation_id)?.ok_or_else(|| {
    StoreError::new("not_found", format!("unknown conversation {conversation_id}"))
  })?;
  // Validates the chat folder name; the canonical locations are rebuilt below from the canonical root.
  layout::context_dir(data_dir, &row.session_dir)?;
  let sessions_dir = layout::sessions_root(data_dir);
  std::fs::create_dir_all(&sessions_dir)?;
  let sessions_root = canon(&sessions_dir);
  let own_context = sessions_root.join(&row.session_dir).join(layout::CONTEXT_DIR);
  let staging = sessions_root.join(layout::STAGING_DIR);

  let final_path = if is_unwritten_fork(&sessions_root, Path::new(path)) {
    // Nothing to move: pi will open this empty session when the adapter switches to it.
    let cwd = chat_cwd(conn, data_dir, conversation_id, &row.session_dir)?;
    let stamp = conversations::now(conn)?;
    create_session_file(data_dir, &row.session_dir, conversation_id, &cwd, &stamp)?
  } else {
    let canonical = std::fs::canonicalize(path)
      .map_err(|_| StoreError::new("invalid_input", "pi session file does not exist"))?;
    let parent = canonical.parent().map(Path::to_path_buf).unwrap_or_default();
    let in_staging = parent == staging;
    if !canonical.is_file()
      || !is_context_location(&sessions_root, &canonical)
      || !(in_staging || parent == own_context)
    {
      return Err(StoreError::new(
        "invalid_input",
        "pi session must be a .jsonl in this chat's .pi folder or in the staging folder",
      ));
    }
    // A file pi wrote in staging is adopted: moved next to the other contexts of the chat group.
    if in_staging {
      std::fs::create_dir_all(&own_context)?;
      let stem = canonical
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| conversation_id.to_string());
      let target = unique_jsonl(&own_context, &stem);
      move_file(&canonical, &target)?;
      canon(&target)
    } else {
      canonical
    }
  };

  let final_text = final_path.display().to_string();
  let previous = row.pi_session;
  sessions::set_pi_session(conn, conversation_id, Some(&final_text))?;
  if let Some(old) = previous
    && old != final_text
  {
    let old_path = canon(Path::new(&old));
    if is_context_location(&sessions_root, &old_path)
      && !sessions::session_in_use(conn, &old, conversation_id)?
    {
      let _ = std::fs::remove_file(&old_path);
    }
  }
  Ok(final_text)
}

/// `<app data>` of the running app.
fn data_dir(app: &AppHandle) -> Result<PathBuf> {
  app
    .path()
    .app_data_dir()
    .map_err(|e| StoreError::new("internal", format!("cannot resolve the app data folder: {e}")))
}

/// Which pi session file a conversation uses (creating it for a new root chat). Called by the pi
/// chat adapter before every prompt. `force_new` is explained on [`session_info`].
#[tauri::command]
pub async fn conv_session(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
  force_new: Option<bool>,
) -> Result<SessionInfo> {
  let data = data_dir(&app)?;
  state.with(|c| session_info(c, &data, &id, force_new.unwrap_or(false)))
}

/// Records the session file pi created for a conversation (after `fork`) and returns the FINAL
/// path of that file: when pi wrote it in the staging folder (or has not written it yet, for a fork
/// without messages) the shell puts it into the chat's `.pi/` folder, so the caller must `switch_session` pi to the returned path (see [`set_session`]).
#[tauri::command]
pub async fn conv_set_session(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
  path: String,
) -> Result<String> {
  let data = data_dir(&app)?;
  state.with(|c| set_session(c, &data, &id, &path))
}

/// Records the pi entry id a user message became, so a later turn can rewind pi to before it.
#[tauri::command]
pub async fn msg_set_pi_entry(
  state: State<'_, IndexState>,
  id: String,
  message_id: String,
  entry_id: String,
) -> Result<()> {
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

  /// Writes a dummy session file (creating its folder) and returns its path.
  fn write_session(path: &Path) -> PathBuf {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, "{}\n").unwrap();
    path.to_path_buf()
  }

  /// Scenario: a new root chat gets `workspace/` as cwd and a header-only file in its `.pi/`, bound to it; asking again returns the same file.
  #[test]
  fn creates_a_root_session_once() {
    let data = data_dir("root");
    let conn = open_in_memory().unwrap();
    let first = session_info(&conn, &data, "c1", false).unwrap();
    assert!(first.created && first.parent.is_none());
    let path = PathBuf::from(first.session_path.clone().unwrap());
    let root = canon(&data.join("sessions"));
    assert_eq!(path, root.join("c1/.pi/c1.jsonl"));
    assert!(Path::new(&first.cwd).ends_with("sessions/c1/workspace"));
    assert!(Path::new(&first.cwd).is_dir());
    let lines: Vec<_> =
      std::fs::read_to_string(&path).unwrap().lines().map(str::to_string).collect();
    assert_eq!(lines.len(), 1);
    let header: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!((header["type"].as_str(), header["version"].as_i64()), (Some("session"), Some(3)));
    assert_eq!(header["cwd"].as_str().unwrap(), first.cwd);

    let second = session_info(&conn, &data, "c1", false).unwrap();
    assert_eq!((second.created, second.session_path), (false, first.session_path));
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a leftover file with the wanted name is never overwritten; the new session gets a suffixed name.
  #[test]
  fn does_not_overwrite_a_leftover_context_file() {
    let data = data_dir("taken");
    let conn = open_in_memory().unwrap();
    write_session(&data.join("sessions/c1/.pi/c1.jsonl"));
    let info = session_info(&conn, &data, "c1", false).unwrap();
    let name = Path::new(info.session_path.as_ref().unwrap())
      .file_name()
      .unwrap()
      .to_string_lossy()
      .into_owned();
    assert!(name.starts_with("c1-") && name.ends_with(".jsonl"), "{name}");
    assert_eq!(std::fs::read_to_string(data.join("sessions/c1/.pi/c1.jsonl")).unwrap(), "{}\n");
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a stored session file that was deleted (even with its `.pi/` folder) is re-created empty at the same path.
  #[test]
  fn recreates_a_vanished_session_file() {
    let data = data_dir("vanished");
    let conn = open_in_memory().unwrap();
    let first = session_info(&conn, &data, "c1", false).unwrap();
    std::fs::remove_dir_all(data.join("sessions/c1/.pi")).unwrap();
    let again = session_info(&conn, &data, "c1", false).unwrap();
    assert!(again.created);
    assert_eq!(again.session_path, first.session_path);
    assert!(Path::new(again.session_path.as_ref().unwrap()).is_file());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: unsafe or reserved conversation ids never reach the file system.
  #[test]
  fn rejects_unsafe_ids() {
    let data = data_dir("unsafe");
    let conn = open_in_memory().unwrap();
    for bad in ["..", "a/b", "", "_pi"] {
      assert_eq!(session_info(&conn, &data, bad, false).unwrap_err().code, "invalid_id", "{bad:?}");
    }
    assert!(!data.join("sessions").exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a stored pi_session outside `.pi/`/`_pi/` (the old flat `sessions/<id>.jsonl`, the workspace, another place) is refused, not trusted.
  #[test]
  fn refuses_a_stored_session_outside_the_context_folders() {
    let data = data_dir("stored-outside");
    let conn = open_in_memory().unwrap();
    session_info(&conn, &data, "c1", false).unwrap();
    let root = canon(&data.join("sessions"));
    for bad in [
      root.join("c1.jsonl"),
      root.join("c1/workspace/x.jsonl"),
      root.join("c1/.pi/sub/x.jsonl"),
      data.join("outside.jsonl"),
      root.join("c1/.pi/../../x.jsonl"),
    ] {
      sessions::set_pi_session(&conn, "c1", Some(&bad.display().to_string())).unwrap();
      assert_eq!(
        session_info(&conn, &data, "c1", false).unwrap_err().code,
        "invalid_input",
        "{bad:?}"
      );
    }
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a branch has no session of its own (pi's fork creates it) and shares the root's workspace; force_new gives it an empty file in the ROOT's `.pi/`.
  #[test]
  fn branch_defers_to_pi_fork_and_force_new_starts_empty() {
    let data = data_dir("branch");
    let conn = open_in_memory().unwrap();
    for (id, role) in [("m1", "user"), ("m2", "assistant")] {
      upsert_message(&conn, "a", &serde_json::json!({ "id": id, "role": role, "content": id }))
        .unwrap();
    }
    let root = session_info(&conn, &data, "a", false).unwrap();
    sessions::set_pi_entry(&conn, "a", "m1", "e1").unwrap();
    let branch =
      fork(&conn, "a", "m1", "edited").unwrap()["conversation_id"].as_str().unwrap().to_string();

    let info = session_info(&conn, &data, &branch, false).unwrap();
    assert_eq!(info.session_path, None);
    assert!(!info.created);
    assert_eq!(info.cwd, root.cwd, "branches share the root's workspace");
    let parent = info.parent.unwrap();
    assert_eq!(
      (parent.id.as_str(), parent.fork_entry_id.as_deref(), parent.fork_ordinal),
      ("a", Some("e1"), 0)
    );
    assert_eq!(parent.session_path, root.session_path);

    let fresh = session_info(&conn, &data, &branch, true).unwrap();
    assert!(fresh.created);
    assert_ne!(fresh.session_path, root.session_path);
    assert_eq!(fresh.cwd, root.cwd);
    let fresh_path = PathBuf::from(fresh.session_path.unwrap());
    assert_eq!(fresh_path, canon(&data.join("sessions")).join(format!("a/.pi/{branch}.jsonl")));
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a file pi wrote in `_pi/` is MOVED into the chat's `.pi/` (even if the name is taken), the final path is returned and stored, and the superseded file is removed.
  #[test]
  fn set_session_moves_a_staged_file_into_the_chat_context_folder() {
    let data = data_dir("move");
    let conn = open_in_memory().unwrap();
    let first = session_info(&conn, &data, "c1", false).unwrap();
    let old = first.session_path.unwrap();
    let root = canon(&data.join("sessions"));
    let staged = write_session(&root.join("_pi/forked.jsonl"));
    // A file with the target name already exists: the move must pick another name, not overwrite it.
    write_session(&root.join("c1/.pi/forked.jsonl"));

    let final_path = set_session(&conn, &data, "c1", &staged.display().to_string()).unwrap();
    let final_path = PathBuf::from(final_path);
    assert!(!staged.exists(), "staging file moved away");
    assert!(final_path.is_file());
    assert_eq!(final_path.parent().unwrap(), root.join("c1/.pi"));
    assert_ne!(final_path, root.join("c1/.pi/forked.jsonl"));
    assert!(!Path::new(&old).exists(), "the superseded file is removed");
    let stored = sessions::get_row(&conn, "c1").unwrap().unwrap().pi_session.unwrap();
    assert_eq!(PathBuf::from(stored), final_path);
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: the first message was regenerated or edited, so pi's fork holds no message and its file is not on disk: the chat (root or new branch) gets an empty session in the group's `.pi/`; the root's old file is replaced, the parent of a branch keeps its own.
  #[test]
  fn set_session_starts_empty_when_pi_has_not_written_the_fork() {
    let data = data_dir("unwritten");
    let conn = open_in_memory().unwrap();
    upsert_message(&conn, "a", &serde_json::json!({ "id": "m1", "role": "user", "content": "hi" }))
      .unwrap();
    let info = session_info(&conn, &data, "a", false).unwrap();
    let old = info.session_path.unwrap();
    let branch =
      fork(&conn, "a", "m1", "edited").unwrap()["conversation_id"].as_str().unwrap().to_string();
    let root = canon(&data.join("sessions"));
    std::fs::create_dir_all(root.join("_pi")).unwrap();
    let pending = root.join("_pi/pending.jsonl").display().to_string();

    // The branch first, while the parent still has the file it forked from.
    for id in [branch.as_str(), "a"] {
      let path = PathBuf::from(set_session(&conn, &data, id, &pending).unwrap());
      assert_eq!(path.parent().unwrap(), root.join("a/.pi"), "{id}");
      let text = std::fs::read_to_string(&path).unwrap();
      assert_eq!(text.lines().count(), 1, "header only");
      let header: serde_json::Value = serde_json::from_str(&text).unwrap();
      assert_eq!(header["cwd"].as_str().unwrap(), info.cwd);
      // The next turn finds the same file.
      let next = session_info(&conn, &data, id, false).unwrap();
      assert_eq!((next.created, next.session_path), (false, Some(path.display().to_string())));
      assert_eq!(Path::new(&old).exists(), id != "a", "{id}");
    }
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a file pi already wrote in the chat's own `.pi/` is bound as is (no move) and the old one is removed.
  #[test]
  fn set_session_accepts_a_file_already_in_the_context_folder() {
    let data = data_dir("in-place");
    let conn = open_in_memory().unwrap();
    let old = session_info(&conn, &data, "c1", false).unwrap().session_path.unwrap();
    let new = write_session(&data.join("sessions/c1/.pi/forked.jsonl"));
    let final_path = set_session(&conn, &data, "c1", &new.display().to_string()).unwrap();
    assert_eq!(PathBuf::from(final_path), canon(&new));
    assert!(!Path::new(&old).exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: paths outside sessions/, in another chat's `.pi/`, in the workspace, missing files (except a pending fork in staging) and unsafe ids are all refused and nothing is touched.
  #[test]
  fn set_session_refuses_paths_outside_this_chats_folders() {
    let data = data_dir("refuse");
    let conn = open_in_memory().unwrap();
    session_info(&conn, &data, "c1", false).unwrap();
    session_info(&conn, &data, "c2", false).unwrap();
    let outside = write_session(&data.join("outside.jsonl"));
    let other_chat = write_session(&data.join("sessions/c2/.pi/x.jsonl"));
    let in_workspace = write_session(&data.join("sessions/c1/workspace/x.jsonl"));
    let not_jsonl = write_session(&data.join("sessions/_pi/notes.txt"));
    for bad in [
      &outside,
      &other_chat,
      &in_workspace,
      &not_jsonl,
      // Missing files: only a `.jsonl` directly in staging can be a fork pi has not written.
      &data.join("sessions/_pi/missing.txt"),
      &data.join("sessions/_pi/sub/missing.jsonl"),
      &data.join("sessions/c1/.pi/missing.jsonl"),
      &data.join("missing.jsonl"),
    ] {
      assert_eq!(
        set_session(&conn, &data, "c1", &bad.display().to_string()).unwrap_err().code,
        "invalid_input",
        "{bad:?}"
      );
    }
    assert_eq!(
      set_session(&conn, &data, "../x", &outside.display().to_string()).unwrap_err().code,
      "invalid_id"
    );
    assert_eq!(
      set_session(&conn, &data, "ghost", &outside.display().to_string()).unwrap_err().code,
      "not_found"
    );
    assert!(outside.exists() && other_chat.exists() && in_workspace.exists() && not_jsonl.exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a symlink in staging that points outside sessions/ is refused (the check is on the canonical path) and its target is untouched.
  #[cfg(unix)]
  #[test]
  fn set_session_refuses_a_staging_symlink_that_escapes() {
    let data = data_dir("symlink");
    let conn = open_in_memory().unwrap();
    session_info(&conn, &data, "c1", false).unwrap();
    let outside = write_session(&data.join("outside.jsonl"));
    std::fs::create_dir_all(data.join("sessions/_pi")).unwrap();
    let link = data.join("sessions/_pi/link.jsonl");
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    assert_eq!(
      set_session(&conn, &data, "c1", &link.display().to_string()).unwrap_err().code,
      "invalid_input"
    );
    assert!(outside.exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: the superseded file is kept when another chat still uses it, and never deleted when it is not in a `.pi/`/`_pi/` folder.
  #[test]
  fn set_session_deletes_the_superseded_file_only_when_safe() {
    let data = data_dir("superseded");
    let conn = open_in_memory().unwrap();
    let old = session_info(&conn, &data, "c1", false).unwrap().session_path.unwrap();
    session_info(&conn, &data, "c2", false).unwrap();
    // c2 (wrongly) shares c1's file: it must survive the rewind of c1.
    sessions::set_pi_session(&conn, "c2", Some(&old)).unwrap();
    let new = write_session(&data.join("sessions/c1/.pi/new1.jsonl"));
    set_session(&conn, &data, "c1", &new.display().to_string()).unwrap();
    assert!(Path::new(&old).exists(), "still used by c2");

    // A stored path outside the context folders is never removed, even if it exists.
    let outside = write_session(&data.join("outside.jsonl"));
    sessions::set_pi_session(&conn, "c1", Some(&outside.display().to_string())).unwrap();
    let newer = write_session(&data.join("sessions/c1/.pi/new2.jsonl"));
    set_session(&conn, &data, "c1", &newer.display().to_string()).unwrap();
    assert!(outside.exists(), "outside files are never deleted");
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a project chat works in the project folder (cwd and header), keeps `.pi/` in
  /// `sessions/<dir>` (`session_root`), its branch inherits the folder, and after a relink the
  /// stored header is rewritten with `reload` set; a vanished folder is `project_folder_missing`.
  #[test]
  fn project_chats_work_in_the_project_folder() {
    let data = data_dir("project");
    let conn = open_in_memory().unwrap();
    let folder = data.join("Gara");
    std::fs::create_dir_all(&folder).unwrap();
    let project =
      crate::projects::store::insert(&conn, "p1", "Gara", "", &canon(&folder), None).unwrap();
    crate::projects::store::create_conversation(&conn, &project, "a", None).unwrap();
    upsert_message(&conn, "a", &serde_json::json!({ "id": "m1", "role": "user", "content": "hi" }))
      .unwrap();

    let info = session_info(&conn, &data, "a", false).unwrap();
    assert_eq!(PathBuf::from(&info.cwd), canon(&folder));
    assert_eq!(PathBuf::from(&info.session_root), canon(&data.join("sessions/a")));
    assert!(!data.join("sessions/a/workspace").exists(), "no workspace for a project chat");
    let path = PathBuf::from(info.session_path.clone().unwrap());
    let header = |p: &Path| -> serde_json::Value {
      serde_json::from_str(std::fs::read_to_string(p).unwrap().lines().next().unwrap()).unwrap()
    };
    assert_eq!(header(&path)["cwd"].as_str().unwrap(), info.cwd);

    // A branch works in the same folder.
    let branch =
      fork(&conn, "a", "m1", "edited").unwrap()["conversation_id"].as_str().unwrap().to_string();
    assert_eq!(session_info(&conn, &data, &branch, false).unwrap().cwd, info.cwd);

    // The user moved the folder and relinked it: the header follows, and pi must reload.
    std::fs::write(&path, format!("{}\n{{\"type\":\"message\"}}\n", header(&path))).unwrap();
    let moved = data.join("Gara spostata");
    std::fs::rename(&folder, &moved).unwrap();
    crate::projects::store::set_root(&conn, "p1", &canon(&moved)).unwrap();
    let after = session_info(&conn, &data, "a", false).unwrap();
    assert!(after.reload);
    assert_eq!(header(&path)["cwd"].as_str().unwrap(), after.cwd);
    assert!(std::fs::read_to_string(&path).unwrap().ends_with("{\"type\":\"message\"}\n"));
    assert!(!session_info(&conn, &data, "a", false).unwrap().reload, "aligned once");

    std::fs::remove_dir_all(&moved).unwrap();
    let err = session_info(&conn, &data, "a", false).unwrap_err();
    assert_eq!(err.code, "project_folder_missing");
    let _ = std::fs::remove_dir_all(&data);
  }
}
