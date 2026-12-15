//! Tauri commands exposing the conversation index to the WebView.
//!
//! Role: one command per method of the `conversations` and `folders` ports
//! (`ui/src/data/{conversations,folders}.ts`); the TS adapter `adapters/shell/*` is a thin
//! `invoke` wrapper over them. All commands are `async` so SQLite work runs off the main thread,
//! and all return `Result<_, StoreError>` which the UI receives as `{ code, message }`.
//! Argument names are snake_case here; Tauri maps them from the camelCase the JS side sends.

use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use super::conversations::{self, DeleteOutcome};
use super::{IndexState, Result, branches, folders, is_safe_id};

/// Sidebar list (chats with messages, newest first), optionally for one folder.
#[tauri::command]
pub async fn conv_list(state: State<'_, IndexState>, folder_id: Option<String>) -> Result<Vec<Value>> {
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
pub async fn conv_update_metadata(state: State<'_, IndexState>, id: String, metadata: Value) -> Result<()> {
  state.with(|c| conversations::update_metadata(c, &id, &metadata))
}

/// Changes the agent profile of a chat.
#[tauri::command]
pub async fn conv_set_profile(state: State<'_, IndexState>, id: String, profile_slug: String) -> Result<()> {
  state.with(|c| conversations::set_profile(c, &id, &profile_slug))
}

/// Deletes a chat with its branches and, because the user asked for a definitive deletion, the
/// pi session files and working folders they leave unused. Returns the deleted ids.
#[tauri::command]
pub async fn conv_delete(app: AppHandle, state: State<'_, IndexState>, id: String) -> Result<Vec<String>> {
  let outcome = state.with(|c| conversations::delete(c, &id))?;
  // The database is already consistent; a disk failure here only leaves garbage, so it is logged, not raised.
  if let Ok(data_dir) = app.path().app_data_dir() {
    remove_artifacts(&data_dir, &outcome);
  }
  Ok(outcome.ids)
}

/// Transcript with branch navigator data.
#[tauri::command]
pub async fn conv_history(state: State<'_, IndexState>, id: String) -> Result<Vec<Value>> {
  state.with(|c| conversations::history(c, &id))
}

/// Inserts or updates one message.
#[tauri::command]
pub async fn conv_upsert_message(state: State<'_, IndexState>, id: String, message: Value) -> Result<()> {
  state.with(|c| conversations::upsert_message(c, &id, &message))
}

/// Removes one message and renumbers the rest.
#[tauri::command]
pub async fn conv_delete_message(state: State<'_, IndexState>, id: String, message_id: String) -> Result<()> {
  state.with(|c| conversations::delete_message(c, &id, &message_id))
}

/// Replaces the display timeline of a message.
#[tauri::command]
pub async fn conv_patch_timeline(state: State<'_, IndexState>, id: String, message_id: String, timeline: Value) -> Result<()> {
  state.with(|c| conversations::patch_timeline(c, &id, &message_id, &timeline))
}

/// Forks a chat at an edited message.
#[tauri::command]
pub async fn conv_fork(state: State<'_, IndexState>, id: String, source_message_id: String, new_content: String) -> Result<Value> {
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
pub async fn folder_update(state: State<'_, IndexState>, folder_id: String, name: Option<String>, position: Option<i64>) -> Result<Value> {
  state.with(|c| folders::update(c, &folder_id, name.as_deref(), position))
}

/// Deletes a folder (its chats go back to "Recent").
#[tauri::command]
pub async fn folder_delete(state: State<'_, IndexState>, folder_id: String) -> Result<()> {
  state.with(|c| folders::delete(c, &folder_id))
}

/// Moves a chat into a folder or, with `null`, back to "Recent".
#[tauri::command]
pub async fn folder_move(state: State<'_, IndexState>, conversation_id: String, folder_id: Option<String>) -> Result<()> {
  state.with(|c| folders::move_conversation(c, &conversation_id, folder_id.as_deref()))
}

/// Removes the pi sessions and working folders of a deleted chat, only inside the app data
/// folder: session paths must live under `sessions/` and folder names must be safe ids, so a
/// corrupted row can never make this delete something else.
fn remove_artifacts(data_dir: &Path, outcome: &DeleteOutcome) {
  let sessions_root = data_dir.join("sessions");
  for session in &outcome.pi_sessions {
    let path = PathBuf::from(session);
    if path.starts_with(&sessions_root) && !path.components().any(|c| c.as_os_str() == "..") {
      if let Err(err) = std::fs::remove_file(&path) && err.kind() != std::io::ErrorKind::NotFound {
        log::warn!("cannot remove pi session {}: {err}", path.display());
      }
    }
  }
  for dir in &outcome.orphan_dirs {
    if !is_safe_id(dir) {
      continue;
    }
    let path = data_dir.join("files").join(dir);
    if let Err(err) = std::fs::remove_dir_all(&path) && err.kind() != std::io::ErrorKind::NotFound {
      log::warn!("cannot remove working folder {}: {err}", path.display());
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: cleanup removes the chat's session file and working folder, and refuses paths outside the data dir.
  #[test]
  fn remove_artifacts_stays_inside_the_data_dir() {
    let data = std::env::temp_dir().join(format!("aion-cleanup-test-{}", std::process::id()));
    let outside = std::env::temp_dir().join(format!("aion-outside-{}.jsonl", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::create_dir_all(data.join("files/a")).unwrap();
    std::fs::write(data.join("sessions/a.jsonl"), "x").unwrap();
    std::fs::write(&outside, "x").unwrap();
    let outcome = DeleteOutcome {
      ids: vec!["a".into()],
      pi_sessions: vec![data.join("sessions/a.jsonl").display().to_string(), outside.display().to_string()],
      orphan_dirs: vec!["a".into(), "../escape".into()],
    };
    remove_artifacts(&data, &outcome);
    assert!(!data.join("sessions/a.jsonl").exists());
    assert!(!data.join("files/a").exists());
    assert!(outside.exists(), "a session path outside sessions/ must be left alone");
    let _ = std::fs::remove_file(&outside);
    let _ = std::fs::remove_dir_all(&data);
  }
}
