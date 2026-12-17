//! Tauri commands of the permission menu in the composer.
//!
//! Role: the only way the WebView changes what the agent may do in a chat. Paths never come from
//! the WebView: [`permissions_add_path`] opens the system's file picker here and saves what the user
//! chose. Every change is announced with [`CHANGED_EVENT`]; each command returns the new state.
//! UI side: `ui/src/data/adapters/shell/permissions.ts`.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use super::gate::{CHANGED_EVENT, chat_places};
use super::{Access, ChatPermissions, GrantKind, Mode, paths, store};
use crate::store::{IndexState, Result, StoreError, sessions};

/// What the menu shows: mode and grants of the chat. MCP servers are not part of it: the ones in the
/// agent's profile always run without asking.
#[derive(Serialize)]
pub struct View {
  #[serde(flatten)]
  permissions: ChatPermissions,
}

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf> {
  app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))
}

/// Current state of the menu for `chat`. A chat not stored yet has the defaults.
fn view(index: &IndexState, chat: &str) -> Result<View> {
  Ok(View { permissions: index.with(|c| store::load(c, chat))? })
}

/// Tells every listener that `chat` changed, then returns its new state.
fn changed(app: &AppHandle, index: &IndexState, chat: &str) -> Result<View> {
  let _ = app.emit(CHANGED_EVENT, chat);
  view(index, chat)
}

/// Mode and grants of a chat.
#[tauri::command]
pub async fn permissions_get(
  state: State<'_, IndexState>,
  conversation_id: String,
) -> Result<View> {
  view(&state, &conversation_id)
}

/// Changes the mode. It also counts for a turn in progress, from its next tool call.
#[tauri::command]
pub async fn permissions_set_mode(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
  mode: Mode,
) -> Result<View> {
  state.with(|c| store::set_mode(c, &conversation_id, mode))?;
  changed(&app, &state, &conversation_id)
}

/// The grant for a picked path, or `protected_path` when it is a place that always asks: enabling
/// it would promise something the rules do not keep.
fn path_grant(
  places: &paths::Places,
  picked: &Path,
  directory: bool,
  access: Access,
) -> Result<GrantKind> {
  let target = paths::canonical(picked);
  if paths::risk(places, &target, access == Access::Write).is_some() {
    return Err(StoreError::new("protected_path", "this place always asks"));
  }
  if target.path.is_dir() != directory {
    return Err(StoreError::new("invalid_input", "not the kind of item requested"));
  }
  let path = target.path.to_str().ok_or_else(|| StoreError::new("invalid_input", "not Unicode"))?;
  Ok(GrantKind::Path { path: path.to_string(), directory, access })
}

/// Opens the system picker for a file or a folder and enables it in the chat. `None` when the user
/// closes the picker. Errors: `protected_path`.
#[tauri::command]
pub async fn permissions_add_path(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
  directory: bool,
  access: Access,
) -> Result<Option<View>> {
  let handle = app.clone();
  // The dialog blocks its thread until the user answers.
  let picked = tauri::async_runtime::spawn_blocking(move || {
    let dialog = handle.dialog().file();
    if directory { dialog.blocking_pick_folder() } else { dialog.blocking_pick_file() }
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?;
  let Some(picked) = picked else { return Ok(None) };
  let picked = picked.into_path().map_err(|e| StoreError::new("invalid_input", e.to_string()))?;

  let home = app.path().home_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  let row = state.with(|c| sessions::get_row(c, &conversation_id))?;
  // A chat without messages yet will get a folder named after itself.
  let session_dir = row.map_or_else(|| conversation_id.clone(), |r| r.session_dir);
  let places = chat_places(&data_dir(&app)?, &home, &session_dir, Vec::new())?;
  let kind = path_grant(&places, &picked, directory, access)?;
  state.with(|c| store::add_grant(c, &conversation_id, kind))?;
  changed(&app, &state, &conversation_id).map(Some)
}

/// Removes one grant.
#[tauri::command]
pub async fn permissions_revoke(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
  grant_id: String,
) -> Result<View> {
  state.with(|c| store::revoke(c, &conversation_id, &grant_id))?;
  changed(&app, &state, &conversation_id)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  /// Scenario: the picker can enable the user's folders and files, with the access chosen, and not
  /// the places that always ask.
  #[test]
  fn picked_paths_become_grants() {
    let d = Tmp::new("perm-pick");
    let p = paths::tests::fixture(&d);
    write(&d.0, "home/Projects/site/.env", "");
    let site = p.home.join("Projects/site");
    let path = site.to_str().unwrap().to_string();
    assert_eq!(
      path_grant(&p, &site, true, Access::Write).unwrap(),
      GrantKind::Path { path, directory: true, access: Access::Write }
    );
    assert!(path_grant(&p, &site.join("index.html"), false, Access::Read).is_ok());
    assert!(path_grant(&p, &site.join("index.html"), true, Access::Read).is_err());
    for bad in [p.home.join(".ssh"), p.data.clone(), site.join(".env")] {
      let err = path_grant(&p, &bad, bad.is_dir(), Access::Read).unwrap_err();
      assert_eq!(err.code, "protected_path", "{}", bad.display());
    }
  }
}
