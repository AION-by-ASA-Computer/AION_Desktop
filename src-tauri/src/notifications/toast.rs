//! Windows notifications with AION's own name, logo and button.
//!
//! Role: Windows counterpart of the notification plugin, used by `notifications.rs::show`. The plugin
//! cannot show a logo or a coloured button, forgets a notification once it leaves the screen and,
//! while developing, signs it as PowerShell. Here the toast is written by us ([`toast_xml`]) and signed
//! with an identity registered for the current user ([`register`]), so it looks the same in
//! development and once installed. The frame, the fonts and the position belong to Windows.
//!
//! Reference: <https://learn.microsoft.com/windows/apps/design/shell/tiles-and-notifications/toast-schema>

use super::Notice;
use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::core::{HSTRING, Result};
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};

/// Notifications whose click is still listened to. Windows reports a click to the object that was
/// shown, so dropping it would lose the click on a notification that waits in the notification centre.
const KEPT: usize = 30;
static SHOWN: Mutex<VecDeque<ToastNotification>> = Mutex::new(VecDeque::new());

/// Escapes a text for XML and drops the control characters XML does not allow: a chat title is free
/// text, and one bad character would make Windows refuse the whole notification.
fn escape(text: &str) -> String {
  let mut out = String::with_capacity(text.len());
  for c in text.chars() {
    match c {
      '&' => out.push_str("&amp;"),
      '<' => out.push_str("&lt;"),
      '>' => out.push_str("&gt;"),
      '"' => out.push_str("&quot;"),
      '\'' => out.push_str("&apos;"),
      c if c.is_control() => out.push(' '),
      c => out.push(c),
    }
  }
  out
}

/// The notification: logo on the left, title, reason and one button.
///
/// `Critical` is the red style of Windows 11, the closest to AION's red; Windows 10 ignores it and
/// shows a normal button. `logo` is a `file:` URL; without it the notification has no picture.
fn toast_xml(notice: &Notice, logo: Option<&str>) -> String {
  let image = logo
    .map(|src| format!(r#"<image placement="appLogoOverride" src="{}"/>"#, escape(src)))
    .unwrap_or_default();
  let actions = notice
    .action
    .map(|label| {
      let label = escape(label);
      format!(
        r#"<actions><action content="{label}" arguments="open" hint-buttonStyle="Critical"/></actions>"#
      )
    })
    .unwrap_or_default();
  format!(
    r#"<toast useButtonStyle="true"><visual><binding template="ToastGeneric">{image}<text hint-maxLines="1">{}</text><text>{}</text></binding></visual>{actions}</toast>"#,
    escape(notice.title),
    escape(notice.body),
  )
}

/// Registers the identity `app_id` for the current user: the name and icon Windows writes on top of the
/// notifications. Without it Windows silently drops the notifications of an app that has no Start menu
/// shortcut, as in development. Safe to repeat: it rewrites the same values.
pub fn register(app_id: &str, name: &str, logo: Option<&Path>) -> std::io::Result<()> {
  let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
  let key = wide(&format!(r"Software\Classes\AppUserModelId\{app_id}"));
  let logo = logo.map(|path| path.display().to_string());
  for (value, data) in [("DisplayName", Some(name)), ("IconUri", logo.as_deref())] {
    let Some(data) = data else { continue };
    let (value, data) = (wide(value), wide(data));
    // SAFETY: the strings are NUL-terminated and outlive the call; the size is in bytes, NUL included.
    let status = unsafe {
      RegSetKeyValueW(
        HKEY_CURRENT_USER,
        key.as_ptr(),
        value.as_ptr(),
        REG_SZ,
        data.as_ptr().cast(),
        (data.len() * 2) as u32,
      )
    };
    if status != 0 {
      return Err(std::io::Error::from_raw_os_error(status as i32));
    }
  }
  Ok(())
}

/// Shows `notice` as `app_id`; `on_click` runs, on a thread of Windows, when the user clicks the
/// notification or its button. A new notification with the same tag, or of the same chat, replaces
/// the previous one, so "asked you a question" does not stay next to "has finished".
pub fn show(
  app_id: &str,
  notice: &Notice,
  logo: Option<&str>,
  on_click: impl Fn() + Send + 'static,
) -> Result<()> {
  let xml = XmlDocument::new()?;
  xml.LoadXml(&HSTRING::from(toast_xml(notice, logo)))?;
  let toast = ToastNotification::CreateToastNotification(&xml)?;
  if let Some(tag) = notice.tag.or(notice.chat) {
    // Tags hold at most 64 characters; the ids used here are UUIDs.
    toast.SetTag(&HSTRING::from(tag.chars().take(64).collect::<String>()))?;
    toast.SetGroup(&HSTRING::from("chat"))?;
  }
  toast.Activated(&TypedEventHandler::new(move |_, _| {
    on_click();
    Ok(())
  }))?;
  toast.Failed(&TypedEventHandler::new(|_, _| {
    log::warn!("Windows refused to show a notification");
    Ok(())
  }))?;
  ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)?;
  let mut shown = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
  shown.push_back(toast);
  if shown.len() > KEPT {
    shown.pop_front();
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn notice<'a>(title: &'a str, action: Option<&'a str>) -> Notice<'a> {
    Notice { title, body: "L'agente ha finito.", action, chat: Some("c1"), tag: None }
  }

  /// Scenario: whatever is in a chat title, Windows can read the notification and shows it verbatim.
  #[test]
  fn any_title_makes_valid_xml() {
    let title = "R&D <b>\"x\"</b> 'y' \u{1} 😀";
    let xml = XmlDocument::new().unwrap();
    let text =
      toast_xml(&notice(title, Some("Apri & rispondi")), Some("file:///C:/a%20b/logo.png"));
    xml.LoadXml(&HSTRING::from(text)).unwrap();
    let shown = xml.GetElementsByTagName(&HSTRING::from("text")).unwrap().Item(0).unwrap();
    assert_eq!(shown.InnerText().unwrap().to_string(), "R&D <b>\"x\"</b> 'y'   😀");
  }

  /// Scenario: logo and button are left out when there are none.
  #[test]
  fn optional_parts() {
    let full = toast_xml(&notice("A", Some("Apri")), Some("file:///logo.png"));
    assert!(full.contains("appLogoOverride") && full.contains(r#"content="Apri""#));
    let bare = toast_xml(&notice("A", None), None);
    assert!(!bare.contains("<image") && !bare.contains("<actions>"));
  }

  /// Shows a real notification on this PC and checks that Windows accepted it. Run by hand:
  /// `cargo test a_real_notification -- --ignored`.
  #[test]
  #[ignore = "shows a real notification and registers a test identity"]
  fn a_real_notification() {
    let id = "com.aion-asa.desktop.test";
    let logo = Path::new(env!("CARGO_MANIFEST_DIR")).join("icons").join("icon.png");
    register(id, "AION Agents Desktop", Some(&logo)).unwrap();
    let url = tauri::Url::from_file_path(&logo).unwrap();
    let notice = Notice {
      title: "Preventivo Rossi",
      body: "L'agente ti ha fatto una domanda.",
      action: Some("Rispondi"),
      chat: Some("real-test"),
      tag: None,
    };
    show(id, &notice, Some(url.as_str()), || {}).unwrap();
    std::thread::sleep(std::time::Duration::from_secs(8));
    let history = ToastNotificationManager::History().unwrap();
    let sent = history.GetHistoryWithId(&HSTRING::from(id)).unwrap();
    assert_eq!(sent.Size().unwrap(), 1, "Windows did not keep the notification");
  }
}
