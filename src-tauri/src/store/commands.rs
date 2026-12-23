//! Tauri commands exposing the conversation index to the WebView.
//!
//! Role: one command per method of the `conversations` and `folders` ports
//! (`ui/src/data/{conversations,folders}.ts`); the TS adapter `adapters/shell/*` is a thin
//! `invoke` wrapper over them. All commands are `async` so SQLite work runs off the main thread,
//! and all return `Result<_, StoreError>` which the UI receives as `{ code, message }`.
//! Argument names are snake_case here; Tauri maps them from the camelCase the JS side sends.

use std::path::{Component, Path, PathBuf};

use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use super::conversations::{self, DeleteOutcome};
use super::{IndexState, Result, branches, folders};
use crate::layout;
use crate::session::is_context_location;

/// Sidebar list (chats with messages, newest first), optionally for one folder.
#[tauri::command]
pub async fn conv_list(
  state: State<'_, IndexState>,
  folder_id: Option<String>,
) -> Result<Vec<Value>> {
  state.with(|c| conversations::list(c, folder_id.as_deref()))
}

/// One conversation summary or `null`.
#[tauri::command]
pub async fn conv_get(state: State<'_, IndexState>, id: String) -> Result<Option<Value>> {
  state.with(|c| conversations::get(c, &id))
}

/// Manual rename.
#[tauri::command]
pub async fn conv_rename(state: State<'_, IndexState>, id: String, title: String) -> Result<()> {
  state.with(|c| conversations::rename(c, &id, &title))
}

/// Shallow-merges per-chat settings.
#[tauri::command]
pub async fn conv_update_metadata(
  state: State<'_, IndexState>,
  id: String,
  metadata: Value,
) -> Result<()> {
  state.with(|c| conversations::update_metadata(c, &id, &metadata))
}

/// Changes the agent profile of a chat.
#[tauri::command]
pub async fn conv_set_profile(
  state: State<'_, IndexState>,
  id: String,
  profile_slug: String,
) -> Result<()> {
  state.with(|c| conversations::set_profile(c, &id, &profile_slug))
}

/// Deletes a chat with its branches and, because the user asked for a definitive deletion, the
/// pi session files and chat folders (`sessions/<dir>/`) they leave unused. Returns the deleted ids.
#[tauri::command]
pub async fn conv_delete(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
) -> Result<Vec<String>> {
  let outcome = state.with(|c| conversations::delete(c, &id))?;
  // The database is already consistent; a disk failure here only leaves garbage, so it is logged, not raised.
  if let Ok(data_dir) = app.path().app_data_dir() {
    remove_artifacts(&data_dir, &outcome);
  }
  // Closing tabs talks to the browser: not on this thread, and nobody waits for it.
  let ids = outcome.ids.clone();
  std::thread::spawn(move || {
    let browser = app.state::<crate::browser::commands::BrowserState>();
    for id in ids {
      browser.forget(&crate::browser::session::Session::new(id));
    }
  });
  Ok(outcome.ids)
}

/// Transcript with branch navigator data.
#[tauri::command]
pub async fn conv_history(state: State<'_, IndexState>, id: String) -> Result<Vec<Value>> {
  state.with(|c| conversations::history(c, &id))
}

/// Inserts or updates one message.
#[tauri::command]
pub async fn conv_upsert_message(
  state: State<'_, IndexState>,
  id: String,
  message: Value,
) -> Result<()> {
  state.with(|c| conversations::upsert_message(c, &id, &message))
}

/// Removes one message and renumbers the rest.
#[tauri::command]
pub async fn conv_delete_message(
  state: State<'_, IndexState>,
  id: String,
  message_id: String,
) -> Result<()> {
  state.with(|c| conversations::delete_message(c, &id, &message_id))
}

/// Replaces the display timeline of a message.
#[tauri::command]
pub async fn conv_patch_timeline(
  state: State<'_, IndexState>,
  id: String,
  message_id: String,
  timeline: Value,
) -> Result<()> {
  state.with(|c| conversations::patch_timeline(c, &id, &message_id, &timeline))
}

/// Forks a chat at an edited message.
#[tauri::command]
pub async fn conv_fork(
  state: State<'_, IndexState>,
  id: String,
  source_message_id: String,
  new_content: String,
) -> Result<Value> {
  state.with(|c| branches::fork(c, &id, &source_message_id, &new_content))
}

/// Lists folders.
#[tauri::command]
pub async fn folder_list(state: State<'_, IndexState>) -> Result<Vec<Value>> {
  state.with(folders::list)
}

/// Creates a folder.
#[tauri::command]
pub async fn folder_create(state: State<'_, IndexState>, name: String) -> Result<Value> {
  state.with(|c| folders::create(c, &name))
}

/// Renames and/or repositions a folder.
#[tauri::command]
pub async fn folder_update(
  state: State<'_, IndexState>,
  folder_id: String,
  name: Option<String>,
  position: Option<i64>,
) -> Result<Value> {
  state.with(|c| folders::update(c, &folder_id, name.as_deref(), position))
}

/// Deletes a folder (its chats go back to "Recent").
#[tauri::command]
pub async fn folder_delete(state: State<'_, IndexState>, folder_id: String) -> Result<()> {
  state.with(|c| folders::delete(c, &folder_id))
}

/// Moves a chat into a folder or, with `null`, back to "Recent".
#[tauri::command]
pub async fn folder_move(
  state: State<'_, IndexState>,
  conversation_id: String,
  folder_id: Option<String>,
) -> Result<()> {
  state.with(|c| folders::move_conversation(c, &conversation_id, folder_id.as_deref()))
}

/// Removes from disk what a deleted chat leaves unused, only inside `<data>/sessions/`.
///
/// Two steps, both best effort (the index is already consistent, so a failure only leaves garbage
/// that the startup cleanup may collect later):
/// 1. each pi session file of the deleted chats goes away. This is what deleting a BRANCH
///    removes: its own `.pi/<branch>.jsonl`, while the folder stays because its root still uses it.
/// 2. each orphan chat folder `sessions/<dir>/` (uploads, workspace and `.pi/`) is removed whole:
///    the last chat that used it is gone.
///
/// The ids and paths come from the index, so they are treated as untrusted: a corrupted row must
/// never make this delete something else. Session paths must be `.jsonl` files in a chat's `.pi/`
/// (or the `_pi/` staging folder) AFTER resolving symlinks in their parent folder; folder names go
/// through `layout::session_root` (safe id, never the reserved `_pi`) and a symlink in
/// place of a folder is unlinked, never followed.
pub(crate) fn remove_artifacts(data_dir: &Path, outcome: &DeleteOutcome) {
  let sessions_root = layout::sessions_root(data_dir);
  // Nothing was ever written (no chat ran a turn): nothing to remove, and nothing to compare against.
  let Ok(real_root) = sessions_root.canonicalize() else { return };

  for session in &outcome.pi_sessions {
    let path = PathBuf::from(session);
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { continue };
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
      log::warn!("refusing to remove pi session with `..` in its path: {}", path.display());
      continue;
    }
    // Canonicalize the parent folder (not the file): a symlinked `.pi/` or chat folder that leads
    // out of `sessions/` resolves to its target and fails the location check below, while a
    // symlink AS the file is only unlinked by `remove_file`, never followed.
    let Ok(real_parent) = parent.canonicalize() else { continue };
    let real = real_parent.join(name);
    if !is_context_location(&real_root, &real) {
      log::warn!(
        "refusing to remove pi session outside the chat context folders: {}",
        path.display()
      );
      continue;
    }
    if let Err(err) = std::fs::remove_file(&real)
      && err.kind() != std::io::ErrorKind::NotFound
    {
      log::warn!("cannot remove pi session {}: {err}", real.display());
    }
  }

  for dir in &outcome.orphan_dirs {
    // Rejects unsafe ids and the reserved folder in one place (the staging folder is never a chat's).
    let Ok(path) = layout::session_root(data_dir, dir) else {
      log::warn!("refusing to remove chat folder with invalid name {dir:?}");
      continue;
    };
    let result = match std::fs::symlink_metadata(&path) {
      Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
      Err(err) => Err(err),
      // A link in place of the folder: drop the link, never follow it to its target.
      Ok(meta) if meta.file_type().is_symlink() => std::fs::remove_file(&path),
      Ok(_) => match layout::resolve_inside(&real_root, &path) {
        // Exactly one level below `sessions/`: the chat folder itself, not an ancestor or elsewhere.
        Ok(real) if real.parent() == Some(real_root.as_path()) => std::fs::remove_dir_all(&real),
        _ => {
          log::warn!("refusing to remove chat folder outside sessions/: {}", path.display());
          continue;
        }
      },
    };
    if let Err(err) = result {
      log::warn!("cannot remove chat folder {}: {err}", path.display());
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Fresh data folder for one test (removed by the test at the end).
  fn data_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aion-cleanup-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  /// Creates `sessions/<dir>/{uploads/u/a.txt, workspace/out.txt, .pi/<chat>.jsonl for each chat>` and returns the context files.
  fn seed_chat_folder(data: &Path, dir: &str, chats: &[&str]) -> Vec<PathBuf> {
    std::fs::create_dir_all(layout::uploads_dir(data, dir).unwrap().join("u")).unwrap();
    std::fs::write(layout::uploads_dir(data, dir).unwrap().join("u/a.txt"), "a").unwrap();
    std::fs::create_dir_all(layout::workspace_dir(data, dir).unwrap()).unwrap();
    std::fs::write(layout::workspace_dir(data, dir).unwrap().join("out.txt"), "o").unwrap();
    std::fs::create_dir_all(layout::context_dir(data, dir).unwrap()).unwrap();
    chats
      .iter()
      .map(|c| {
        let f = layout::context_file(data, dir, c).unwrap();
        std::fs::write(&f, "{}\n").unwrap();
        f
      })
      .collect()
  }

  /// Outcome as `conversations::delete` would report it.
  fn outcome(sessions: &[&Path], dirs: &[&str]) -> DeleteOutcome {
    DeleteOutcome {
      ids: vec![],
      pi_sessions: sessions.iter().map(|p| p.display().to_string()).collect(),
      orphan_dirs: dirs.iter().map(|d| d.to_string()).collect(),
    }
  }

  /// Scenario: deleting a BRANCH removes only its own `.jsonl`; the root's folder, uploads, workspace and context stay.
  #[test]
  fn deleting_a_branch_removes_only_its_context_file() {
    let data = data_dir("branch");
    let files = seed_chat_folder(&data, "root", &["root", "b1"]);
    remove_artifacts(&data, &outcome(&[files[1].as_path()], &[]));
    assert!(!files[1].exists());
    assert!(files[0].exists());
    assert!(layout::uploads_dir(&data, "root").unwrap().join("u/a.txt").exists());
    assert!(layout::workspace_dir(&data, "root").unwrap().join("out.txt").exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: when the last chat of a folder is deleted the WHOLE folder (uploads, workspace, `.pi/`) goes away, siblings stay.
  #[test]
  fn deleting_the_last_chat_removes_the_whole_folder() {
    let data = data_dir("last");
    let files = seed_chat_folder(&data, "root", &["root", "b1"]);
    seed_chat_folder(&data, "other", &["other"]);
    remove_artifacts(&data, &outcome(&[files[0].as_path(), files[1].as_path()], &["root"]));
    assert!(!layout::session_root(&data, "root").unwrap().exists());
    assert!(
      layout::context_file(&data, "other", "other").unwrap().exists(),
      "another chat's folder is untouched"
    );
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a folder still used by a surviving chat is not in `orphan_dirs`, so nothing but the deleted branch's file is removed (end to end through the index).
  #[test]
  fn a_folder_still_used_by_a_branch_survives_the_root_deletion_of_another_chat() {
    use crate::store::{branches::fork, conversations::upsert_message, open_in_memory};
    let data = data_dir("e2e");
    let conn = open_in_memory().unwrap();
    for (id, role) in [("m1", "user"), ("m2", "assistant"), ("m3", "user")] {
      upsert_message(&conn, "a", &serde_json::json!({ "id": id, "role": role, "content": id }))
        .unwrap();
    }
    let branch =
      fork(&conn, "a", "m3", "x").unwrap()["conversation_id"].as_str().unwrap().to_string();
    let files = seed_chat_folder(&data, "a", &["a", &branch]);
    // Deleting the branch: only its file; deleting the root afterwards: the folder.
    let out = conversations::delete(&conn, &branch).unwrap();
    assert!(out.orphan_dirs.is_empty());
    let out = DeleteOutcome { pi_sessions: vec![files[1].display().to_string()], ..out };
    remove_artifacts(&data, &out);
    assert!(!files[1].exists() && files[0].exists());
    let out = conversations::delete(&conn, "a").unwrap();
    assert_eq!(out.orphan_dirs, ["a"]);
    remove_artifacts(&data, &out);
    assert!(!layout::session_root(&data, "a").unwrap().exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: paths outside `sessions/`, outside a `.pi/` folder, non-`.jsonl` files and `..` paths are left alone.
  #[test]
  fn session_paths_outside_the_context_folders_are_left_alone() {
    let data = data_dir("outside");
    let files = seed_chat_folder(&data, "a", &["a"]);
    let outside = std::env::temp_dir().join(format!("aion-outside-{}.jsonl", std::process::id()));
    std::fs::write(&outside, "x").unwrap();
    let upload = layout::uploads_dir(&data, "a").unwrap().join("u/a.txt");
    let workspace = layout::workspace_dir(&data, "a").unwrap().join("out.txt");
    let dotdot = data.join("sessions/a/.pi/../workspace/out.txt");
    let not_jsonl = layout::context_dir(&data, "a").unwrap().join("note.txt");
    std::fs::write(&not_jsonl, "n").unwrap();
    remove_artifacts(&data, &outcome(&[&outside, &upload, &workspace, &dotdot, &not_jsonl], &[]));
    for kept in [&outside, &upload, &workspace, &not_jsonl, &files[0]] {
      assert!(kept.exists(), "{} must be left alone", kept.display());
    }
    let _ = std::fs::remove_file(&outside);
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: reserved (`_pi`) and unsafe folder names are refused; the staging folder survives.
  #[test]
  fn reserved_and_unsafe_folder_names_are_refused() {
    let data = data_dir("reserved");
    std::fs::create_dir_all(data.join("sessions/_pi")).unwrap();
    std::fs::write(data.join("sessions/_pi/keep.txt"), "k").unwrap();
    let victim = data.join("victim");
    std::fs::create_dir_all(&victim).unwrap();
    remove_artifacts(&data, &outcome(&[], &["_pi", "_PI", "../victim", "a/b", ""]));
    assert!(data.join("sessions/_pi/keep.txt").exists());
    assert!(victim.exists());
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: symlinks never lead the cleanup outside `sessions/`: a chat folder that is a link is unlinked (target kept),
  /// and a `.pi/` that is a link to an outside folder protects the files behind it.
  #[cfg(unix)]
  #[test]
  fn symlinks_are_never_followed_out_of_sessions() {
    use std::os::unix::fs::symlink;
    let data = data_dir("symlink");
    let target = data.join("outside-target");
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join("precious.txt"), "p").unwrap();
    std::fs::write(target.join("a.jsonl"), "{}").unwrap();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    symlink(&target, data.join("sessions/linked")).unwrap();
    std::fs::create_dir_all(data.join("sessions/b")).unwrap();
    symlink(&target, data.join("sessions/b/.pi")).unwrap();
    let via_link = data.join("sessions/b/.pi/a.jsonl");
    remove_artifacts(&data, &outcome(&[&via_link], &["linked"]));
    assert!(
      target.join("precious.txt").exists() && target.join("a.jsonl").exists(),
      "the link target is untouched"
    );
    assert!(
      std::fs::symlink_metadata(data.join("sessions/linked")).is_err(),
      "the link itself is removed"
    );
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a data folder that never had a chat (no `sessions/`) is a no-op, not an error.
  #[test]
  fn nothing_to_remove_when_sessions_does_not_exist() {
    let data = data_dir("empty");
    remove_artifacts(&data, &outcome(&[Path::new("/nowhere/a.jsonl")], &["a"]));
    let _ = std::fs::remove_dir_all(&data);
  }
}
