//! App lifecycle: tray icon, close-to-tray, launch at login.
//!
//! Role: scheduled automations (see `automations/scheduler.rs`) only fire while the app process is
//! alive, and so does an answer in progress. Without this module closing the window quits the app: the
//! schedule silently stops and the agent is cut off half way.
//! Used by `lib.rs` (setup, window events, run events) and by the UI through the `autostart_*`
//! commands.
//!
//! Behaviour:
//! - With at least one enabled automation, or while the agent is answering or waiting for the user,
//!   closing the main window *hides* it and the app stays in the tray (menu: Open AION, Quit).
//!   Otherwise closing quits. An app hidden because of an answer does not quit when the answer ends:
//!   the notification that announces it must still be able to open the chat (`notifications.rs`).
//! - "Quit" (tray menu) and the OS quit paths end in `RunEvent::Exit`, which runs
//!   `stop_background_processes`, exactly as before.
//! - Launch at login is on by default while an automation is enabled and off otherwise, unless the
//!   user chose explicitly (the override is stored in `shell-settings.json`, never a secret).
//!   The login entry passes `--background`, so the app starts with its window hidden.
//!
//! macOS choice: while the window is hidden to the tray the activation policy is switched to
//! `Accessory`, so the Dock icon and the Cmd-Tab entry disappear (the app is then only a menu-bar
//! item, the usual behaviour of background apps) and back to `Regular` when the window is shown
//! again. A Dock click on a visible-less app cannot happen in `Accessory` mode, but `Reopen` is
//! still handled for the moment between hide and policy change.
//! Debug builds never touch the login items: `tauri dev` would register the dev binary.

use crate::automations::{runner, scheduler};
use crate::pi::PiState;
use crate::store::{IndexState, StoreError};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Listener, Manager, Window, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

/// Command-line flag the login entry passes: start with the window hidden.
pub const BACKGROUND_FLAG: &str = "--background";
/// Label of the main window (see `tauri.conf.json`).
pub const MAIN_WINDOW: &str = "main";
/// File with the user's shell preferences, inside the app data folder.
const SETTINGS_FILE: &str = "shell-settings.json";

/// What closing the main window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
  /// Hide the window and keep the app (the scheduler, the agent) running in the tray.
  HideToTray,
  /// Let the window close; with it the app quits.
  Quit,
}

/// Decides what a close request does: hide only while automations are enabled or the agent is in the
/// middle of a turn (`agent_busy`), and the user has not asked to quit (a quit in progress must never
/// be turned into a hide).
pub fn close_decision(enabled_automations: i64, agent_busy: bool, quitting: bool) -> CloseAction {
  if (enabled_automations > 0 || agent_busy) && !quitting {
    CloseAction::HideToTray
  } else {
    CloseAction::Quit
  }
}

/// Whether the app should be registered to start at login: an explicit user choice wins, otherwise
/// it follows the presence of enabled automations.
pub fn autostart_wanted(enabled_automations: i64, user_override: Option<bool>) -> bool {
  user_override.unwrap_or(enabled_automations > 0)
}

/// True when `args` (the process arguments) ask for a background start.
pub fn started_in_background<I, S>(args: I) -> bool
where
  I: IntoIterator<Item = S>,
  S: AsRef<str>,
{
  args.into_iter().any(|a| a.as_ref() == BACKGROUND_FLAG)
}

/// Persisted shell preferences (`shell-settings.json`). Non-secret by design.
#[derive(Debug, Default, Serialize, Deserialize, PartialEq)]
struct ShellSettings {
  /// The user's explicit launch-at-login choice; absent = follow the automations.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  autostart: Option<bool>,
}

fn settings_path(data: &Path) -> PathBuf {
  data.join(SETTINGS_FILE)
}

/// Reads the preferences; a missing or unreadable file means defaults (nothing to lose).
fn load_settings(data: &Path) -> ShellSettings {
  std::fs::read_to_string(settings_path(data))
    .ok()
    .and_then(|text| serde_json::from_str(&text).ok())
    .unwrap_or_default()
}

/// Writes the preferences through a temp file + rename so a crash never leaves half a file.
fn save_settings(data: &Path, settings: &ShellSettings) -> std::io::Result<()> {
  let path = settings_path(data);
  let tmp = path.with_extension("json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
  std::fs::rename(&tmp, &path)
}

/// Managed state: set once the user chose Quit, so the close handler lets the app go.
#[derive(Default)]
pub struct Lifecycle {
  quitting: AtomicBool,
}

/// Shows and focuses the main window (tray click, second launch, Dock reopen).
pub fn show_main_window(app: &AppHandle) {
  #[cfg(target_os = "macos")]
  let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
  if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
  }
}

/// Number of enabled automations (0 when the index is unavailable: closing then quits as before).
fn enabled_count(app: &AppHandle) -> i64 {
  app.state::<IndexState>().with(scheduler::status).map(|s| s.enabled_count).unwrap_or(0)
}

/// Handles `CloseRequested` of the main window: hides it instead of closing when automations or a
/// turn in progress need the app to stay alive. Registered with `Builder::on_window_event`.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
  let WindowEvent::CloseRequested { api, .. } = event else { return };
  if window.label() != MAIN_WINDOW {
    return;
  }
  let app = window.app_handle();
  let quitting = app.state::<Lifecycle>().quitting.load(Ordering::SeqCst);
  // A turn waiting for an answer of the user counts too: pi is busy until the turn ends.
  let agent_busy = app.try_state::<PiState>().is_some_and(|pi| pi.any_busy());
  if close_decision(enabled_count(app), agent_busy, quitting) == CloseAction::HideToTray {
    api.prevent_close();
    let _ = window.hide();
    // Drop the Dock icon while only the tray remains (see the module docs).
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
  }
}

/// Builds the tray icon and its menu. A failure is logged and the app works without a tray: in
/// that case hiding the window would strand it, so [`setup`] marks the app as quitting-on-close.
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
  let open = MenuItemBuilder::with_id("open", "Open AION").build(app)?;
  let quit = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
  let menu = MenuBuilder::new(app).items(&[&open, &quit]).build()?;
  let mut tray = TrayIconBuilder::with_id("main")
    .tooltip("AION")
    .menu(&menu)
    // Left click opens the window; the menu is for right click (Windows/Linux convention).
    .show_menu_on_left_click(false)
    .on_menu_event(|app, event| match event.id().as_ref() {
      "open" => show_main_window(app),
      "quit" => {
        app.state::<Lifecycle>().quitting.store(true, Ordering::SeqCst);
        // Ends in RunEvent::Exit -> stop_background_processes.
        app.exit(0);
      }
      _ => {}
    })
    .on_tray_icon_event(|tray, event| {
      if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
      } = event
      {
        show_main_window(tray.app_handle());
      }
    });
  if let Some(icon) = app.default_window_icon() {
    tray = tray.icon(icon.clone());
  }
  tray.build(app)?;
  Ok(())
}

/// Registers the lifecycle pieces at startup: state, tray, background start and the login entry.
/// Requires `IndexState` to be managed. Called by `lib.rs::setup` after the index is open.
pub fn setup(app: &AppHandle) {
  app.manage(Lifecycle::default());
  if let Err(err) = build_tray(app) {
    // Without a tray nobody could reopen a hidden window: keep the old close-quits behaviour.
    log::error!("tray not available, closing the window will quit: {err}");
    app.state::<Lifecycle>().quitting.store(true, Ordering::SeqCst);
  }
  // Login start: hide the window, but only when there is something to run (a stale login entry
  // must not leave a user with an invisible app and no automations).
  if started_in_background(std::env::args()) && enabled_count(app) > 0 {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
      let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
  }
  // Keep the login entry in step with the automations: every change notifies this event.
  sync_autostart(app);
  let handle = app.clone();
  app.listen(runner::CHANGED_EVENT, move |_| sync_autostart(&handle));
}

/// Registers or removes the login entry so it matches [`autostart_wanted`]. Does nothing in debug
/// builds and when the entry already is as wanted. Errors are logged only.
pub fn sync_autostart(app: &AppHandle) {
  if cfg!(debug_assertions) {
    return;
  }
  let Ok(data) = app.path().app_data_dir() else { return };
  let wanted = autostart_wanted(enabled_count(app), load_settings(&data).autostart);
  let launcher = app.autolaunch();
  match launcher.is_enabled() {
    Ok(current) if current == wanted => {}
    Ok(_) => {
      let result = if wanted { launcher.enable() } else { launcher.disable() };
      if let Err(err) = result {
        log::warn!("cannot update the launch-at-login entry: {err}");
      }
    }
    Err(err) => log::warn!("cannot read the launch-at-login entry: {err}"),
  }
}

/// State of launch at login, for the settings UI.
#[derive(Debug, Serialize)]
pub struct AutostartStatus {
  /// Whether the app is registered to start at login right now.
  pub enabled: bool,
  /// `true` when the user chose explicitly (the automations no longer decide).
  pub user_override: bool,
}

/// Reports whether the app starts at login and whether that is the user's own choice.
#[tauri::command]
pub async fn autostart_status(app: AppHandle) -> Result<AutostartStatus, StoreError> {
  let data = crate::files::data_dir(&app)?;
  let settings = load_settings(&data);
  let enabled = app
    .autolaunch()
    .is_enabled()
    .map_err(|e| StoreError::new("internal", format!("cannot read the login entry: {e}")))?;
  Ok(AutostartStatus { enabled, user_override: settings.autostart.is_some() })
}

/// Sets launch at login by the user's choice and remembers it, so it survives automation changes.
#[tauri::command]
pub async fn autostart_set(app: AppHandle, enabled: bool) -> Result<AutostartStatus, StoreError> {
  let data = crate::files::data_dir(&app)?;
  save_settings(&data, &ShellSettings { autostart: Some(enabled) })?;
  let launcher = app.autolaunch();
  let result = if enabled { launcher.enable() } else { launcher.disable() };
  result.map_err(|e| StoreError::new("internal", format!("cannot update the login entry: {e}")))?;
  Ok(AutostartStatus { enabled, user_override: true })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: close hides with enabled automations or an agent at work, never during a quit.
  #[test]
  fn close_decision_cases() {
    assert_eq!(close_decision(0, false, false), CloseAction::Quit);
    assert_eq!(close_decision(1, false, false), CloseAction::HideToTray);
    assert_eq!(close_decision(0, true, false), CloseAction::HideToTray);
    assert_eq!(close_decision(3, true, true), CloseAction::Quit);
  }

  /// Scenario: autostart follows the automations unless the user overrode it either way.
  #[test]
  fn autostart_default_and_override() {
    assert!(autostart_wanted(2, None));
    assert!(!autostart_wanted(0, None));
    assert!(!autostart_wanted(2, Some(false)));
    assert!(autostart_wanted(0, Some(true)));
  }

  /// Scenario: only the exact `--background` argument requests a hidden start.
  #[test]
  fn background_flag() {
    assert!(started_in_background(["app", "--background"]));
    assert!(!started_in_background(["app", "--background=1", "x"]));
    assert!(!started_in_background(Vec::<String>::new()));
  }

  /// Scenario: the preference round-trips on disk; no file means defaults; a corrupt file too.
  #[test]
  fn settings_roundtrip() {
    let dir = std::env::temp_dir().join(format!("aion-lifecycle-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(load_settings(&dir), ShellSettings::default());
    save_settings(&dir, &ShellSettings { autostart: Some(false) }).unwrap();
    assert_eq!(load_settings(&dir).autostart, Some(false));
    std::fs::write(settings_path(&dir), "not json").unwrap();
    assert_eq!(load_settings(&dir), ShellSettings::default());
    let _ = std::fs::remove_dir_all(&dir);
  }
}
