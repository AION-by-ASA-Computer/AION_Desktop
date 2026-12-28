//! App lifecycle: tray icon, close-to-tray, launch at login.
//!
//! Role: scheduled automations (see `automations/scheduler.rs`) only fire while the app process is
//! alive, and so does an answer in progress. Without this module closing the window quits the app: the
//! schedule silently stops and the agent is cut off half way.
//! Used by `lib.rs` (setup, window events, run events) and by the UI: the `autostart_*` commands,
//! [`turns_running`] and [`shell_texts_set`] (`ui/src/shell/background-work.ts`), the
//! `automation_start_notice_*` switch. `pi.rs` asks [`user_away`] before the agent asks a question.
//!
//! Behaviour:
//! - With at least one enabled automation, or while work is in progress ([`work_in_progress`]: a turn
//!   from its sending to its saving, or an automation run), closing the main window *hides* it and the
//!   app stays in the tray (menu: Open AION, Quit). The first time this happens during work a
//!   notification explains it, because a window that disappears looks like an app that quit.
//!   Otherwise closing quits. An app hidden because of an answer does not quit when the answer ends:
//!   the notification that announces it must still be able to open the chat (`notifications.rs`).
//! - "Quit" in the tray menu asks first when work is in progress: it would be cut off.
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
use crate::notifications::{self, Notice, NoticeKind};
use crate::pi::PiState;
use crate::store::{IndexState, StoreError};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Listener, Manager, State, Window, WindowEvent, Wry};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Command-line flag the login entry passes: start with the window hidden.
pub const BACKGROUND_FLAG: &str = "--background";
/// Label of the main window (see `tauri.conf.json`).
pub const MAIN_WINDOW: &str = "main";
/// File with the user's shell preferences, inside the app data folder.
const SETTINGS_FILE: &str = "shell-settings.json";
/// Last [`ShellTexts`] received, inside the app data folder: at login an automation can start, and
/// notify, before the UI has loaded.
const TEXTS_FILE: &str = "shell-texts.json";

/// What closing the main window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
  /// Hide the window and keep the app (the scheduler, the agent) running in the tray.
  HideToTray,
  /// Let the window close; with it the app quits.
  Quit,
}

/// Decides what a close request does: hide only while automations are enabled or something would be
/// cut off (`working`, see [`work_in_progress`]), and the user has not asked to quit (a quit in
/// progress must never be turned into a hide).
pub fn close_decision(enabled_automations: i64, working: bool, quitting: bool) -> CloseAction {
  if (enabled_automations > 0 || working) && !quitting {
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
  /// The "AION goes on in the background" notification was shown: once is enough to learn it.
  #[serde(default)]
  background_notice_shown: bool,
  /// Whether the start of an automation is announced; absent = yes.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  automation_start_notice: Option<bool>,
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

/// Writes a JSON file through a temp file + rename so a crash never leaves half a file.
fn write_json(path: &Path, value: &impl Serialize) -> std::io::Result<()> {
  let tmp = path.with_extension("json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
  std::fs::rename(&tmp, path)
}

/// Changes the preferences, keeping the ones `change` does not touch. One change at a time: the
/// callers run on different threads and would otherwise undo each other's choice.
fn update_settings(data: &Path, change: impl FnOnce(&mut ShellSettings)) -> std::io::Result<()> {
  static WRITING: Mutex<()> = Mutex::new(());
  let _one_at_a_time = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
  let mut settings = load_settings(data);
  change(&mut settings);
  write_json(&settings_path(data), &settings)
}

/// Texts shown by the shell itself, in the language of the UI. The dictionaries live in the UI, which
/// sends them at startup and at every language change; until then the ones of the last time are used
/// ([`TEXTS_FILE`]), or English. A missing text is English too, so an old file stays readable.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShellTexts {
  /// Tray menu entries.
  open: String,
  quit: String,
  /// Body of the notification shown the first time the window closes during work.
  background: String,
  /// Confirmation of "Quit" during work: title, question and the two buttons.
  quit_title: String,
  quit_body: String,
  quit_confirm: String,
  quit_cancel: String,
  /// Notifications of the automations.
  pub automation: AutomationTexts,
}

impl Default for ShellTexts {
  fn default() -> Self {
    Self {
      open: "Open AION".into(),
      quit: "Quit".into(),
      background: "AION keeps working in the background and lets you know when it is done.".into(),
      quit_title: "Quit AION?".into(),
      quit_body: "Work is still in progress. If you quit now, it is interrupted.".into(),
      quit_confirm: "Quit anyway".into(),
      quit_cancel: "Keep working".into(),
      automation: AutomationTexts::default(),
    }
  }
}

/// Texts of the notifications of an automation (`automations/notify.rs`). In the titles `{{name}}`
/// stands for the name of the automation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutomationTexts {
  pub started_title: String,
  pub started_body: String,
  pub done_title: String,
  pub done_body: String,
  pub failed_title: String,
  pub failed_body: String,
  pub confirm_title: String,
  pub confirm_body: String,
  pub skipped_title: String,
  /// Reasons of a skipped run.
  pub still_running: String,
  pub unavailable: String,
  /// Button that opens the chat of the run.
  pub open_chat: String,
}

impl Default for AutomationTexts {
  fn default() -> Self {
    Self {
      started_title: "{{name}}: started".into(),
      started_body: "The automation is running. You will be told when it ends.".into(),
      done_title: "{{name}}: finished".into(),
      done_body: "The automation completed.".into(),
      failed_title: "{{name}}: failed".into(),
      failed_body: "The automation stopped because of an error.".into(),
      confirm_title: "{{name}}: needs your confirmation".into(),
      confirm_body: "An action was refused because it needs your approval.".into(),
      skipped_title: "{{name}}: skipped".into(),
      still_running: "The previous run is still in progress.".into(),
      unavailable: "Its agent or project is no longer available: the automation is paused.".into(),
      open_chat: "Open chat".into(),
    }
  }
}

/// Managed state of the module. Registered on the `Builder`, so it exists before the UI can call.
#[derive(Default)]
pub struct Lifecycle {
  /// Set once the user chose Quit, so the close handler lets the app go.
  quitting: AtomicBool,
  /// Turns the UI is running, as last reported by [`turns_running`].
  ui_turns: AtomicUsize,
  /// The quit confirmation is on screen: a second click on Quit must not open another one.
  asking_quit: AtomicBool,
  /// The window is hidden in the tray. Kept here instead of asking the window, which on macOS also
  /// says "not visible" when it is only minimized.
  in_tray: AtomicBool,
  texts: Mutex<ShellTexts>,
  /// Tray entries (open, quit), kept to rename them when the language changes.
  tray_items: Mutex<Option<(MenuItem<Wry>, MenuItem<Wry>)>>,
}

impl Lifecycle {
  pub fn texts(&self) -> ShellTexts {
    self.texts.lock().unwrap_or_else(PoisonError::into_inner).clone()
  }
}

/// How many turns the UI is running, side threads included. Called by the UI at every change.
///
/// Needed because pi alone does not tell the whole story: it is not "busy" yet while the UI opens the
/// session and chooses the model, and no longer busy while the UI saves the answer. Closing the app
/// in either moment would lose the answer.
/// Not `async` on purpose: such commands run in order on the main thread, so "0" can never overtake
/// the "1" sent before it.
#[tauri::command]
pub fn turns_running(state: State<'_, Lifecycle>, count: usize) {
  state.ui_turns.store(count, Ordering::SeqCst);
}

/// Receives the texts in the language of the UI, renames the tray entries and remembers the texts
/// for the next start.
#[tauri::command]
pub fn shell_texts_set(app: AppHandle, state: State<'_, Lifecycle>, texts: ShellTexts) {
  if let Ok(data) = app.path().app_data_dir()
    && let Err(err) = write_json(&data.join(TEXTS_FILE), &texts)
  {
    log::warn!("cannot remember the texts of the shell: {err}");
  }
  if let Some((open, quit)) = &*state.tray_items.lock().unwrap_or_else(PoisonError::into_inner) {
    let _ = open.set_text(&texts.open);
    let _ = quit.set_text(&texts.quit);
  }
  *state.texts.lock().unwrap_or_else(PoisonError::into_inner) = texts;
}

/// True while the app is hidden in the tray: the user would not see a question of the agent. A window
/// that is minimized or behind others does not count, a notification is enough to bring them back.
pub fn user_away(app: &AppHandle) -> bool {
  app.state::<Lifecycle>().in_tray.load(Ordering::SeqCst)
}

/// Whether the start of an automation is announced with a notification (the user's choice, on by
/// default). Read by `automations/notify.rs` and by the notification settings.
#[tauri::command]
pub fn automation_start_notice_get(app: AppHandle) -> bool {
  let settings = app.path().app_data_dir().map(|data| load_settings(&data)).unwrap_or_default();
  settings.automation_start_notice.unwrap_or(true)
}

/// Saves the choice read by [`automation_start_notice_get`]. It lives in the shell and not in the UI
/// because runs start without the UI.
#[tauri::command]
pub async fn automation_start_notice_set(app: AppHandle, enabled: bool) -> Result<(), StoreError> {
  let data = crate::files::data_dir(&app)?;
  Ok(update_settings(&data, |s| s.automation_start_notice = Some(enabled))?)
}

/// True when quitting now would cut something off: a turn (from its sending to its saving, waiting
/// for the user included) or an automation run, also one started by hand on a paused automation.
fn work_in_progress(app: &AppHandle) -> bool {
  app.state::<Lifecycle>().ui_turns.load(Ordering::SeqCst) > 0
    // pi can still be at work when the UI is not, e.g. after the page was reloaded.
    || app.try_state::<PiState>().is_some_and(|pi| pi.any_busy())
    || runner::running_count() > 0
}

/// Shows and focuses the main window (tray click, second launch, Dock reopen).
pub fn show_main_window(app: &AppHandle) {
  app.state::<Lifecycle>().in_tray.store(false, Ordering::SeqCst);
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
  let working = work_in_progress(app);
  if close_decision(enabled_count(app), working, quitting) == CloseAction::HideToTray {
    api.prevent_close();
    let _ = window.hide();
    app.state::<Lifecycle>().in_tray.store(true, Ordering::SeqCst);
    // Drop the Dock icon while only the tray remains (see the module docs).
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    if working {
      explain_background_once(app);
    }
  }
}

/// Tells the user, the first time only, that the app went on in the background. Works on its own
/// thread: it writes a file and calls the system, while the window must disappear at once.
fn explain_background_once(app: &AppHandle) {
  let app = app.clone();
  std::thread::spawn(move || {
    let Ok(data) = app.path().app_data_dir() else { return };
    if load_settings(&data).background_notice_shown {
      return;
    }
    // Remembered before showing it: repeating it at every close would be worse than missing it.
    if let Err(err) = update_settings(&data, |s| s.background_notice_shown = true) {
      log::warn!("cannot remember the background notice: {err}");
    }
    let texts = app.state::<Lifecycle>().texts();
    let (body, action) = (texts.background.as_str(), Some(texts.open.as_str()));
    let notice = Notice { title: "AION", body, action, chat: None, tag: None };
    notifications::show(&app, NoticeKind::Info, &notice);
  });
}

/// "Quit" of the tray menu: quits at once, or asks first when work in progress would be cut off.
fn request_quit(app: &AppHandle) {
  let state = app.state::<Lifecycle>();
  if !work_in_progress(app) {
    return quit(app);
  }
  if state.asking_quit.swap(true, Ordering::SeqCst) {
    return;
  }
  let texts = state.texts();
  let handle = app.clone();
  // Not blocking: this runs on the main thread, which the dialog itself needs.
  app
    .dialog()
    .message(texts.quit_body)
    .title(texts.quit_title)
    .kind(MessageDialogKind::Warning)
    // Closing the dialog counts as the second button, the one that loses nothing.
    .buttons(MessageDialogButtons::OkCancelCustom(texts.quit_confirm, texts.quit_cancel))
    .show(move |confirmed| {
      handle.state::<Lifecycle>().asking_quit.store(false, Ordering::SeqCst);
      if confirmed {
        quit(&handle);
      }
    });
}

/// Ends the app. Goes through `RunEvent::Exit` -> `stop_background_processes`.
fn quit(app: &AppHandle) {
  app.state::<Lifecycle>().quitting.store(true, Ordering::SeqCst);
  app.exit(0);
}

/// Builds the tray icon and its menu. A failure is logged and the app works without a tray: in
/// that case hiding the window would strand it, so [`setup`] marks the app as quitting-on-close.
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
  let state = app.state::<Lifecycle>();
  let texts = state.texts();
  let open = MenuItemBuilder::with_id("open", texts.open).build(app)?;
  let quit = MenuItemBuilder::with_id("quit", texts.quit).build(app)?;
  let menu = MenuBuilder::new(app).items(&[&open, &quit]).build()?;
  let mut tray = TrayIconBuilder::with_id("main")
    .tooltip("AION")
    .menu(&menu)
    // Left click opens the window; the menu is for right click (Windows/Linux convention).
    .show_menu_on_left_click(false)
    .on_menu_event(|app, event| match event.id().as_ref() {
      "open" => show_main_window(app),
      "quit" => request_quit(app),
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
  *state.tray_items.lock().unwrap_or_else(PoisonError::into_inner) = Some((open, quit));
  Ok(())
}

/// Registers the lifecycle pieces at startup: tray, background start and the login entry.
/// Requires `IndexState` and [`Lifecycle`] to be managed. Called by `lib.rs::setup` after the index is open.
pub fn setup(app: &AppHandle) {
  // The language of the last time, until the UI sends the texts again.
  let saved = app.path().app_data_dir().ok().and_then(|data| {
    let text = std::fs::read_to_string(data.join(TEXTS_FILE)).ok()?;
    serde_json::from_str(&text).ok()
  });
  if let Some(texts) = saved {
    *app.state::<Lifecycle>().texts.lock().unwrap_or_else(PoisonError::into_inner) = texts;
  }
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
      app.state::<Lifecycle>().in_tray.store(true, Ordering::SeqCst);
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
  update_settings(&data, |s| s.autostart = Some(enabled))?;
  let launcher = app.autolaunch();
  let result = if enabled { launcher.enable() } else { launcher.disable() };
  result.map_err(|e| StoreError::new("internal", format!("cannot update the login entry: {e}")))?;
  Ok(AutostartStatus { enabled, user_override: true })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: close hides with enabled automations or work in progress, never during a quit.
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

  /// Scenario: changing one preference keeps the others; no file means defaults; a corrupt file too.
  #[test]
  fn settings_roundtrip() {
    let dir = std::env::temp_dir().join(format!("aion-lifecycle-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(load_settings(&dir), ShellSettings::default());
    update_settings(&dir, |s| s.autostart = Some(false)).unwrap();
    update_settings(&dir, |s| s.background_notice_shown = true).unwrap();
    update_settings(&dir, |s| s.automation_start_notice = Some(false)).unwrap();
    let all = ShellSettings {
      autostart: Some(false),
      background_notice_shown: true,
      automation_start_notice: Some(false),
    };
    assert_eq!(load_settings(&dir), all);
    // A file written before the background notice existed keeps the user's choice.
    std::fs::write(settings_path(&dir), r#"{"autostart":true}"#).unwrap();
    let old = ShellSettings { autostart: Some(true), ..Default::default() };
    assert_eq!(load_settings(&dir), old);
    std::fs::write(settings_path(&dir), "not json").unwrap();
    assert_eq!(load_settings(&dir), ShellSettings::default());
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Scenario: the shell reads the texts with the names used by `background-work.ts`.
  #[test]
  fn texts_from_the_ui() {
    let texts: ShellTexts = serde_json::from_value(serde_json::json!({
      "open": "a", "quit": "b", "background": "c", "quitTitle": "d", "quitBody": "e",
      "quitConfirm": "f", "quitCancel": "g", "automation": { "startedTitle": "h" },
    }))
    .unwrap();
    assert_eq!((texts.quit_title.as_str(), texts.quit_cancel.as_str()), ("d", "g"));
    assert_eq!(texts.automation.started_title, "h");
    // A text this version added and the saved file does not have yet.
    assert_eq!(texts.automation.open_chat, "Open chat");
  }
}
