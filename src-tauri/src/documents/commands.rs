//! Tauri commands behind the card of an applied document (`ui/src/chat/components/AppliedDocuments.tsx`).
//!
//! - `documents_restore_backup` ("Ripristina originale"): `apply_file` copied the user's original
//!   into the chat's `.backups/` before replacing it (`documents/apply.rs`); this puts that copy
//!   back, with the same atomic replacement and the same "open in another program" detection.
//! - `documents_save_copy` (the card itself, "Scarica"): saves a copy of a document `apply_file`
//!   wrote where the user picks. Only documents recorded in `applied_documents` can be saved, so
//!   the WebView cannot use it to copy an arbitrary file of the computer.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use super::apply::{self, ApplyError};
use crate::layout;
use crate::store::{IndexState, Result, StoreError};

/// What a restore did, for the button.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
  /// The user's file that got its original content back.
  pub path: String,
  pub restored_at: String,
}

/// Puts the original saved in backup `backup_id` back in place.
///
/// The backup must belong to the chat `conversation_id` or to a chat sharing its folder (a branch
/// shows its parent's messages, cards included). Errors: `not_found` (no such backup for this chat),
/// `backup_missing` (its copy is gone), `file_locked` (the file is open, e.g. in Word: close it and
/// retry), `restore_failed`.
#[tauri::command]
pub async fn documents_restore_backup(
  app: AppHandle,
  conversation_id: String,
  backup_id: String,
) -> Result<Restored> {
  let data = app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  // Off the async runtime: the replacement may wait a little for a file OneDrive holds.
  tauri::async_runtime::spawn_blocking(move || {
    let index = app.state::<IndexState>();
    restore(&data, &index, &conversation_id, &backup_id)
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?
}

/// Asks where to save a copy of the applied document `document_id` and copies it there.
///
/// Returns the path chosen, or `None` when the user closed the dialog. Errors: `not_found` (no such
/// document for this chat), `file_missing` (moved or deleted since), `save_failed`.
#[tauri::command]
pub async fn documents_save_copy(
  app: AppHandle,
  conversation_id: String,
  document_id: String,
) -> Result<Option<String>> {
  let source = {
    let index = app.state::<IndexState>();
    applied_path(&index, &conversation_id, &document_id)?
  };
  let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
  let handle = app.clone();
  // The dialog blocks its thread until the user answers; modal over AION.
  let picked = tauri::async_runtime::spawn_blocking(move || {
    let mut dialog = handle.dialog().file().set_file_name(name);
    if let Some(window) = handle.get_webview_window("main") {
      dialog = dialog.set_parent(&window);
    }
    dialog.blocking_save_file()
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?;
  let Some(picked) = picked else { return Ok(None) };
  let target = picked.into_path().map_err(|e| StoreError::new("invalid_input", e.to_string()))?;
  // Saving over the document itself: nothing to copy.
  if target != source {
    std::fs::copy(&source, &target).map_err(|e| StoreError::new("save_failed", e.to_string()))?;
  }
  Ok(Some(target.display().to_string()))
}

/// The file of the applied document `document_id`, if it belongs to `conversation_id` (or to a
/// chat sharing its folder, as for restores) and still exists.
pub fn applied_path(
  index: &IndexState,
  conversation_id: &str,
  document_id: &str,
) -> Result<PathBuf> {
  let not_found = || StoreError::new("not_found", "no such document in this chat");
  let doc = index.with(|c| super::get_applied(c, document_id))?.ok_or_else(not_found)?;
  if doc.conversation_id != conversation_id
    && session_dir_of(index, conversation_id)?.as_deref() != Some(doc.session_dir.as_str())
  {
    return Err(not_found());
  }
  let path = PathBuf::from(&doc.path);
  if !path.is_file() {
    return Err(StoreError::new("file_missing", "the document was moved or deleted"));
  }
  Ok(path)
}

/// Folder below `sessions/` of a stored chat.
fn session_dir_of(index: &IndexState, conversation_id: &str) -> Result<Option<String>> {
  index.with(|c| {
    Ok(rusqlite::OptionalExtension::optional(c.query_row(
      "SELECT session_dir FROM conversations WHERE id = ?1",
      [conversation_id],
      |r| r.get(0),
    ))?)
  })
}

/// The logic of [`documents_restore_backup`], testable without Tauri.
pub fn restore(
  data: &Path,
  index: &IndexState,
  conversation_id: &str,
  backup_id: &str,
) -> Result<Restored> {
  let not_found = || StoreError::new("not_found", "no such backup in this chat");
  let backup = index.with(|c| super::get(c, backup_id))?.ok_or_else(not_found)?;
  let own_dir = session_dir_of(index, conversation_id)?;
  if backup.conversation_id != conversation_id
    && own_dir.as_deref() != Some(backup.session_dir.as_str())
  {
    return Err(not_found());
  }
  let copy = layout::backups_dir(data, &backup.session_dir)?.join(&backup.backup_file);
  if !copy.is_file() {
    return Err(StoreError::new("backup_missing", "the saved copy of the original is gone"));
  }
  let original = PathBuf::from(&backup.original_path);
  if apply::owner_file_open(&original) {
    return Err(StoreError::new("file_locked", "the file is open in Office"));
  }
  apply::replace_atomically(&copy, &original, None).map_err(|e| match e {
    ApplyError::Locked(m) => StoreError::new("file_locked", m),
    other => StoreError::new("restore_failed", other.message()),
  })?;
  let restored_at = index.with(|c| super::mark_restored(c, backup_id))?;
  Ok(Restored { path: backup.original_path, restored_at })
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::documents::{Backup, apply::write_docx};
  use crate::plugins::manifest::tests::Tmp;

  /// Scenario: the original saved by `apply_file` is put back over the agent's version; another chat
  /// cannot restore it, and a missing copy is reported.
  #[test]
  fn restore_puts_the_original_back_for_its_chat_only() {
    let d = Tmp::new("restore");
    let index = IndexState::open(&d.0.join("index.db"));
    let user = d.0.join("Desktop");
    std::fs::create_dir_all(&user).unwrap();
    let original = user.join("Offerta.docx");
    write_docx(&original, "agent version");
    let backups = layout::backups_dir(&d.0, "c1").unwrap();
    std::fs::create_dir_all(&backups).unwrap();
    write_docx(&backups.join("b1.docx"), "original");
    let row = Backup {
      id: "b1".into(),
      conversation_id: "c1".into(),
      session_dir: "c1".into(),
      original_path: original.display().to_string(),
      backup_file: "b1.docx".into(),
      size: 1,
      summary: String::new(),
      created_at: String::new(),
      restored_at: None,
    };
    index.with(|c| super::super::insert(c, &row)).unwrap();

    assert_eq!(restore(&d.0, &index, "other", "b1").unwrap_err().code, "not_found");
    let done = restore(&d.0, &index, "c1", "b1").unwrap();
    assert_eq!(done.path, original.display().to_string());
    let after = std::fs::read(&original).unwrap();
    assert_eq!(after, std::fs::read(backups.join("b1.docx")).unwrap());
    std::fs::remove_file(backups.join("b1.docx")).unwrap();
    assert_eq!(restore(&d.0, &index, "c1", "b1").unwrap_err().code, "backup_missing");
  }

  /// Scenario: only a document recorded for this chat can be downloaded, and only while it exists.
  #[test]
  fn only_recorded_documents_can_be_saved() {
    let d = Tmp::new("save-copy");
    let index = IndexState::open(&d.0.join("index.db"));
    let file = d.0.join("Nuovo.docx");
    write_docx(&file, "x");
    let row = crate::documents::AppliedDocument {
      id: "d1".into(),
      conversation_id: "c1".into(),
      session_dir: "c1".into(),
      path: file.display().to_string(),
      mode: "created".into(),
      summary: String::new(),
    };
    index.with(|c| super::super::insert_applied(c, &row)).unwrap();
    assert_eq!(applied_path(&index, "c1", "d1").unwrap(), file);
    assert_eq!(applied_path(&index, "other", "d1").unwrap_err().code, "not_found");
    assert_eq!(applied_path(&index, "c1", "nope").unwrap_err().code, "not_found");
    std::fs::remove_file(&file).unwrap();
    assert_eq!(applied_path(&index, "c1", "d1").unwrap_err().code, "file_missing");
  }
}
