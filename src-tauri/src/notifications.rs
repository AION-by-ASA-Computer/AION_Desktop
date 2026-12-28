//! System notifications (Windows toast, macOS Notification Center, Linux desktop notifications).
//!
//! Role: tells the user that the agent finished or waits for them while they are doing something
//! else. Two callers: the UI through the [`notify_show`] command, which decides *when* a chat
//! deserves a notification (`ui/src/shell/notifications/`), and `automations/notify.rs` at the end of
//! a run. This module owns what only the shell can do: know whether the window has the focus, show
//! the notification, make the taskbar / Dock icon ask for attention, and react to a click.
//!
//! Look: AION's name and logo, the title of the chat, the reason and a button. Windows is drawn by
//! [`toast`], the others by the notification plugin, within what each system allows.
//!
//! A click brings the window back and publishes [`OPEN_EVENT`] with the chat to open. On Linux the
//! desktop may ignore clicks, and every system can hide notifications: hence the taskbar request as a
//! second signal.
//! Privacy: callers put the chat title and a reason in the text, never the content of a chat, because
//! a notification can show on the lock screen.

#[cfg(windows)]
mod toast;

use crate::lifecycle;
use serde::Deserialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, UserAttentionType};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

/// Event for the UI when a notification is clicked; the payload is the id of the chat to open.
pub const OPEN_EVENT: &str = "notification://open";
/// Key of the chat id in the notification's extra data, read back on click.
const CHAT_KEY: &str = "conversationId";
/// Id of the button of a notification.
const OPEN_ACTION: &str = "open";
/// The app's logo and the file it is written to, in the app data folder.
const LOGO_PNG: &[u8] = include_bytes!("../icons/icon.png");
const LOGO_FILE: &str = "notification-logo.png";
/// Longest title and body, in characters (longer texts are cut by the systems in different ways).
const TITLE_MAX_CHARS: usize = 80;
const BODY_MAX_CHARS: usize = 200;

/// Why the user is being told something.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeKind {
  /// The agent finished; nothing is waiting.
  Done,
  /// The agent waits for the user and may go on alone after a while.
  Attention,
  /// "Send a test notification" in Settings.
  Test,
  /// Something worth knowing about the app itself (`lifecycle.rs`); nothing to do about it.
  Info,
}

/// Cuts `text` to `max` characters, adding an ellipsis when something was removed.
pub fn clip(text: &str, max: usize) -> String {
  let text = text.trim();
  if text.chars().count() <= max {
    return text.to_string();
  }
  let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
  out.push('…');
  out
}

/// How the taskbar / Dock icon asks for attention, if at all: until the window is opened when the
/// agent is waiting, briefly when it just finished. A test must not leave the icon flashing.
fn attention_for(kind: NoticeKind) -> Option<UserAttentionType> {
  match kind {
    NoticeKind::Done => Some(UserAttentionType::Informational),
    NoticeKind::Attention => Some(UserAttentionType::Critical),
    NoticeKind::Test | NoticeKind::Info => None,
  }
}

/// True when the user is looking at the app: the main window is on screen and has the focus.
pub fn window_focused(app: &AppHandle) -> bool {
  app.get_webview_window(lifecycle::MAIN_WINDOW).and_then(|w| w.is_focused().ok()).unwrap_or(false)
}

/// What a notification says and what it opens.
#[derive(Debug, Clone, Copy)]
pub struct Notice<'a> {
  /// Title of the chat, or the name of the app.
  pub title: &'a str,
  /// Why the user is being told.
  pub body: &'a str,
  /// Label of the button, in the user's language; it does the same as clicking the notification.
  pub action: Option<&'a str>,
  /// Chat to open on click; without it a click only brings the window back.
  pub chat: Option<&'a str>,
  /// A new notification with the same tag takes the place of the old one (Windows only). Without it
  /// the chat is the tag.
  #[cfg_attr(not(windows), allow(dead_code))]
  pub tag: Option<&'a str>,
}

/// AION's logo as a file, because the systems load the picture of a notification from disk.
/// `None` when it could not be written: notifications then have no picture.
struct Logo(Option<PathBuf>);

/// Identity of the notifications on Windows. A development build has its own, so that it never
/// changes the name and icon registered by the installed app.
#[cfg(windows)]
fn windows_app_id(app: &AppHandle) -> String {
  let id = &app.config().identifier;
  if cfg!(debug_assertions) { format!("{id}.dev") } else { id.clone() }
}

/// What a click does: the window comes back and the UI opens the chat. Called from threads of the
/// system or of the plugin, while windows are shown from the main one.
fn opened(app: &AppHandle, chat: Option<String>) {
  let handle = app.clone();
  let _ = app.run_on_main_thread(move || {
    lifecycle::show_main_window(&handle);
    if let Some(chat) = chat {
      let _ = handle.emit(OPEN_EVENT, chat);
    }
  });
}

/// Prepares the logo, the identity and the clicks. Called once by `lib.rs::setup`, before any
/// notification is shown: the plugin reports nothing for the ones shown earlier.
pub fn setup(app: &AppHandle) {
  let logo = app.path().app_data_dir().ok().map(|dir| dir.join(LOGO_FILE)).filter(|path| {
    // Rewritten at every start, so an update of the app also updates the logo.
    std::fs::write(path, LOGO_PNG)
      .inspect_err(|err| log::warn!("notifications will have no logo: {err}"))
      .is_ok()
  });
  #[cfg(windows)]
  {
    let name = app.config().product_name.as_deref().unwrap_or("AION");
    if let Err(err) = toast::register(&windows_app_id(app), name, logo.as_deref()) {
      log::warn!("cannot register the identity of the notifications: {err}");
    }
  }
  app.manage(Logo(logo));

  let handle = app.clone();
  let result = app.notification().on_action(move |action| {
    // `tap` is the click on the notification itself, the other one our button.
    if !matches!(action.action_id(), "tap" | OPEN_ACTION) {
      return;
    }
    let chat = action
      .notification()
      .and_then(|n| n.extra().get(CHAT_KEY))
      .and_then(|id| id.as_str())
      .map(str::to_owned);
    opened(&handle, chat);
  });
  if let Err(err) = result {
    log::warn!("clicks on notifications will not be handled: {err}");
  }
}

/// Shows a notification through the plugin: macOS, Linux, and Windows if its own way fails.
///
/// macOS always shows the icon of the app and ignores the logo given here.
fn show_with_plugin(app: &AppHandle, notice: &Notice) {
  let plugin = app.notification();
  let mut builder = plugin.builder().title(notice.title).body(notice.body);
  if let Some(chat) = notice.chat {
    builder = builder.extra(CHAT_KEY, chat);
  }
  if let Some(logo) = app.try_state::<Logo>().and_then(|logo| logo.0.clone()) {
    builder = builder.icon(logo.display().to_string());
  }
  if let Some(label) = notice.action {
    // The plugin wants the buttons registered under a name first: one per label.
    let button = Action::builder(OPEN_ACTION, label).build();
    let _ =
      plugin.register_action_types(vec![ActionType::builder(label).actions(vec![button]).build()]);
    builder = builder.action_type_id(label);
  }
  if let Err(err) = builder.show() {
    log::warn!("cannot show a notification: {err}");
  }
}

/// Shows a notification. Never fails: a problem is only logged, because the thing being announced
/// already happened.
pub fn show(app: &AppHandle, kind: NoticeKind, notice: &Notice) {
  let (title, body) = (clip(notice.title, TITLE_MAX_CHARS), clip(notice.body, BODY_MAX_CHARS));
  let notice = Notice { title: &title, body: &body, ..*notice };
  #[cfg(windows)]
  {
    let logo = app
      .try_state::<Logo>()
      .and_then(|logo| logo.0.as_ref().and_then(|path| tauri::Url::from_file_path(path).ok()));
    let (handle, chat) = (app.clone(), notice.chat.map(str::to_owned));
    let click = move || opened(&handle, chat.clone());
    let logo = logo.as_ref().map(|url| url.as_str());
    if let Err(err) = toast::show(&windows_app_id(app), &notice, logo, click) {
      log::warn!("notification without AION's style: {err}");
      show_with_plugin(app, &notice);
    }
  }
  #[cfg(not(windows))]
  show_with_plugin(app, &notice);

  if let (Some(attention), Some(window)) =
    (attention_for(kind), app.get_webview_window(lifecycle::MAIN_WINDOW))
  {
    let _ = window.request_user_attention(Some(attention));
  }
}

/// Shows a notification for the UI and tells whether it was sent.
///
/// `even_if_focused` is set by the UI when the user is in the app but not looking at the chat that
/// needs them; otherwise nothing is sent while the window has the focus, the chat says it already.
/// `action` is the label of the button.
#[tauri::command]
pub async fn notify_show(
  app: AppHandle,
  kind: NoticeKind,
  title: String,
  body: String,
  action: String,
  conversation_id: Option<String>,
  even_if_focused: bool,
) -> bool {
  if !even_if_focused && window_focused(&app) {
    return false;
  }
  let chat = conversation_id.as_deref();
  show(&app, kind, &Notice { title: &title, body: &body, action: Some(&action), chat, tag: None });
  true
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: short texts are untouched, long ones are cut on a character boundary.
  #[test]
  fn clip_counts_characters() {
    assert_eq!(clip("  Report ", 80), "Report");
    let cut = clip(&"è".repeat(500), 80);
    assert_eq!(cut.chars().count(), 80);
    assert!(cut.ends_with('…'));
  }

  /// Scenario: only a waiting agent keeps the icon asking; a test never does.
  #[test]
  fn attention_by_kind() {
    assert!(matches!(attention_for(NoticeKind::Attention), Some(UserAttentionType::Critical)));
    assert!(matches!(attention_for(NoticeKind::Done), Some(UserAttentionType::Informational)));
    assert!(attention_for(NoticeKind::Test).is_none());
  }

  /// Scenario: the kinds arrive from the UI with these names (`ui/src/shell/notifications/`).
  #[test]
  fn kinds_from_the_ui() {
    for (name, kind) in
      [("done", NoticeKind::Done), ("attention", NoticeKind::Attention), ("test", NoticeKind::Test)]
    {
      assert_eq!(serde_json::from_value::<NoticeKind>(name.into()).unwrap(), kind);
    }
  }
}
