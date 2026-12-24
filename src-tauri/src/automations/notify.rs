//! Native notification at the end of an automation run.
//!
//! Role: the user is usually not looking at AION when a scheduled run ends (the app lives in the
//! tray, see `lifecycle.rs`), so the outcome is shown as an OS notification. The decision of
//! *whether* and *what* to show is a pure function ([`notice_for`]) so it can be unit tested;
//! [`notify_run`] only gathers the inputs and hands the result to `notifications.rs`, which shows it.
//! Called by `runner::execute_as` once a run has been recorded.
//!
//! A click opens the chat of the run, when the run got as far as having one.

use super::store::{self, RunRow};
use crate::notifications::{self, NoticeKind, clip};
use crate::store::IndexState;
use tauri::{AppHandle, Manager};

/// Longest automation name shown in a notification title (keeps it on one line on every OS).
const NAME_MAX_CHARS: usize = 60;
/// Longest error text shown in the body.
const BODY_MAX_CHARS: usize = 160;

/// Title and body of a notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
  pub title: String,
  pub body: String,
}

/// Decides whether a finished run deserves a notification and what it says.
///
/// - `status`: final run status (`success`, `error`, `needs_confirmation`, `skipped`); anything
///   else (notably `running`) yields `None`.
/// - `trigger`/`window_focused`: a run the user started by hand while looking at the app already
///   shows its result in the UI, so no notification is sent (anti-spam). Scheduled and catch-up
///   runs always notify.
/// - `message`: the run's `error_message` (reason for error/skipped/needs_confirmation).
pub fn notice_for(
  status: &str,
  name: &str,
  trigger: &str,
  window_focused: bool,
  message: Option<&str>,
) -> Option<Notice> {
  if trigger == "manual" && window_focused {
    return None;
  }
  let name = clip(name, NAME_MAX_CHARS);
  let detail =
    |fallback: &str| message.map(|m| clip(m, BODY_MAX_CHARS)).unwrap_or_else(|| fallback.into());
  let (title, body) = match status {
    "success" => (format!("{name} finished"), "The automation completed.".to_string()),
    "error" => (format!("{name} failed"), detail("The automation ended with an error.")),
    "needs_confirmation" => {
      (format!("{name} needs your confirmation"), detail("The agent needs your approval to go on."))
    }
    "skipped" => (format!("{name} was skipped"), detail("The run was skipped.")),
    _ => return None,
  };
  Some(Notice { title, body })
}

/// Shows the notification for a finished run. Never fails the run: any problem is only logged.
/// Looks up the automation's name and checks whether the main window has the focus.
pub fn notify_run(app: &AppHandle, run: &RunRow) {
  let name = app
    .state::<IndexState>()
    .with(|c| store::get(c, &run.automation_id))
    .ok()
    .flatten()
    .map(|a| a.name)
    .unwrap_or_else(|| "Automation".to_string());
  let focused = notifications::window_focused(app);
  let Some(notice) =
    notice_for(&run.status, &name, &run.trigger, focused, run.error_message.as_deref())
  else {
    return;
  };
  // A refused action needs the user, but the run is over: nothing is waiting for an answer.
  let chat = run.conversation_id.as_deref();
  let (title, body) = (notice.title.as_str(), notice.body.as_str());
  // English like the rest of this text: the shell does not know the language of the UI.
  let action = chat.map(|_| "Open chat");
  notifications::show(app, NoticeKind::Done, &notifications::Notice { title, body, action, chat });
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: every final status maps to its own wording; `running` never notifies.
  #[test]
  fn text_by_status() {
    let n = notice_for("success", "Daily", "scheduler", false, None).unwrap();
    assert_eq!(n.title, "Daily finished");
    let n = notice_for("error", "Daily", "scheduler", false, Some("boom")).unwrap();
    assert_eq!((n.title.as_str(), n.body.as_str()), ("Daily failed", "boom"));
    let n = notice_for("needs_confirmation", "Daily", "catchup", false, None).unwrap();
    assert_eq!(n.title, "Daily needs your confirmation");
    let n = notice_for("skipped", "Daily", "scheduler", false, Some("missed")).unwrap();
    assert_eq!((n.title.as_str(), n.body.as_str()), ("Daily was skipped", "missed"));
    assert!(notice_for("running", "Daily", "scheduler", false, None).is_none());
  }

  /// Scenario: a manual run with the window focused is silent; unfocused manual runs and
  /// scheduled runs notify even when the window is focused.
  #[test]
  fn manual_focused_is_silent() {
    assert!(notice_for("success", "A", "manual", true, None).is_none());
    assert!(notice_for("success", "A", "manual", false, None).is_some());
    assert!(notice_for("success", "A", "scheduler", true, None).is_some());
  }

  /// Scenario: very long names and messages are clipped, on a character boundary.
  #[test]
  fn long_text_is_clipped() {
    let long = "è".repeat(500);
    let n = notice_for("error", &long, "scheduler", false, Some(&long)).unwrap();
    assert!(n.title.chars().count() <= NAME_MAX_CHARS + " failed".len());
    assert_eq!(n.body.chars().count(), BODY_MAX_CHARS);
  }
}
