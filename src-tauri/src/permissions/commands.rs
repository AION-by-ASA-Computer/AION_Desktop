//! Tauri commands of the permission menu and of the attached folders in the composer.
//!
//! Role: the only way the WebView changes what the agent may do in a chat. Paths never come from
//! the WebView: [`permissions_attach_folder`] opens the system's folder picker here and saves what
//! the user chose. Every change is announced with [`CHANGED_EVENT`]; each command returns the new state.
//! UI side: `ui/src/data/adapters/shell/permissions.ts`.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use super::gate::{CHANGED_EVENT, chat_places};
use super::{ChatPermissions, GrantKind, Mode, paths, store};
use crate::store::{IndexState, Result, StoreError, sessions};

/// What the composer shows: mode and grants of the chat. The rule of a single plugin is not part of it:
/// it belongs to the plugin (`plugins::plugin_permission_set`).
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

/// The grant for a picked folder. Errors: `protected_path` when it is a place that always asks
/// (enabling it would promise something the rules do not keep) and `folder_too_wide` for the home
/// or the root of a disk, which in Auto would open almost the whole computer.
fn folder_grant(places: &paths::Places, picked: &Path) -> Result<GrantKind> {
  let target = paths::canonical(picked);
  if paths::risk(places, &target, true).is_some() {
    return Err(StoreError::new("protected_path", "this place always asks"));
  }
  if !target.path.is_dir() {
    return Err(StoreError::new("invalid_input", "not a folder"));
  }
  if super::too_wide(places, &target.path) {
    return Err(StoreError::new("folder_too_wide", "this folder is too wide to be attached"));
  }
  let path = target.path.to_str().ok_or_else(|| StoreError::new("invalid_input", "not Unicode"))?;
  Ok(GrantKind::Folder { path: path.to_string() })
}

/// Opens the system folder picker and attaches the folder to the chat: the agent may read it, and
/// write in it according to the mode (see [`GrantKind::Folder`]). `None` when the user closes the
/// picker. Errors: `protected_path`, `folder_too_wide`.
///
/// The path is never sent by the WebView: it is chosen here, in the system dialog.
#[tauri::command]
pub async fn permissions_attach_folder(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
) -> Result<Option<View>> {
  let handle = app.clone();
  // The dialog blocks its thread until the user answers.
  let picked =
    tauri::async_runtime::spawn_blocking(move || handle.dialog().file().blocking_pick_folder())
      .await
      .map_err(|e| StoreError::new("internal", e.to_string()))?;
  let Some(picked) = picked else { return Ok(None) };
  let picked = picked.into_path().map_err(|e| StoreError::new("invalid_input", e.to_string()))?;

  let home = app.path().home_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  let row = state.with(|c| sessions::get_row(c, &conversation_id))?;
  // A chat without messages yet will get a folder named after itself.
  let session_dir = row.map_or_else(|| conversation_id.clone(), |r| r.session_dir);
  // In a project chat the project folder is the workspace: attaching it (or a folder inside it)
  // would add nothing, and the "too wide" check must see the same places the gate will use.
  let project_root =
    state.with(|c| crate::projects::store::root_of_conversation(c, &conversation_id))?;
  let places =
    chat_places(&data_dir(&app)?, &home, &session_dir, project_root.as_deref(), Vec::new())?;
  let kind = folder_grant(&places, &picked)?;
  state.with(|c| store::add_grant(c, &conversation_id, kind))?;
  changed(&app, &state, &conversation_id).map(Some)
}

/// Detaches an attached folder (the × on its chip) together with the answers given on cards about
/// what is inside it.
#[tauri::command]
pub async fn permissions_detach_folder(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
  grant_id: String,
) -> Result<View> {
  state.with(|c| store::detach_folder(c, &conversation_id, &grant_id))?;
  changed(&app, &state, &conversation_id)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  /// Scenario: the picker can attach the user's folders, not files, not the places that always
  /// ask and not folders so wide that Auto would open the whole computer.
  #[test]
  fn picked_folders_become_grants() {
    let d = Tmp::new("perm-pick");
    let p = paths::tests::fixture(&d);
    write(&d.0, "home/Projects/site/.env", "");
    // One component at a time: `join("Projects/site")` would keep a `/` on Windows, while
    // `folder_grant` returns the path with native separators.
    let site = p.home.join("Projects").join("site");
    let path = site.to_str().unwrap().to_string();
    assert_eq!(folder_grant(&p, &site).unwrap(), GrantKind::Folder { path });
    assert_eq!(folder_grant(&p, &site.join("index.html")).unwrap_err().code, "invalid_input");
    for bad in [p.home.join(".ssh"), p.data.clone()] {
      assert_eq!(folder_grant(&p, &bad).unwrap_err().code, "protected_path", "{}", bad.display());
    }
    for wide in [p.home.clone(), p.home.parent().unwrap().to_path_buf(), "/".into()] {
      assert_eq!(
        folder_grant(&p, &wide).unwrap_err().code,
        "folder_too_wide",
        "{}",
        wide.display()
      );
    }
  }
}
