//! Native notifications at the start and at the end of an automation run.
//!
//! Role: the user is usually not looking at AION when a scheduled run ends (the app lives in the
//! tray, see `lifecycle.rs`), so the start and the outcome are shown as OS notifications. The decision of
//! *whether* and *what* to show is a pure function ([`notice_for`], [`start_notice_for`]) so it can be
//! unit tested; [`notify_run`] and [`notify_start`] only gather the inputs and hand the result to
//! `notifications.rs`, which shows it. Called by `runner::execute_as`.
//!
//! A click opens the chat of the run, when the run got as far as having one.

use super::runner;
use super::store::{self, AutomationRow, RunRow};
use crate::lifecycle::{self, AutomationTexts, Lifecycle};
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
/// - `message`: the run's `error_message`. Shown as it is for an error, translated for a skipped run,
///   where it is one of the codes of `runner.rs`.
pub fn notice_for(
  texts: &AutomationTexts,
  status: &str,
  name: &str,
  trigger: &str,
  window_focused: bool,
  message: Option<&str>,
) -> Option<Notice> {
  if trigger == "manual" && window_focused {
    return None;
  }
  let (title, body) = match status {
    "success" => (&texts.done_title, texts.done_body.clone()),
    "error" => {
      let reason = message.map(|m| clip(m, BODY_MAX_CHARS));
      (&texts.failed_title, reason.unwrap_or_else(|| texts.failed_body.clone()))
    }
    "needs_confirmation" => (&texts.confirm_title, texts.confirm_body.clone()),
    "skipped" if message == Some(runner::ALREADY_RUNNING) => {
      (&texts.skipped_title, texts.still_running.clone())
    }
    "skipped" => (&texts.skipped_title, texts.unavailable.clone()),
    _ => return None,
  };
  Some(Notice { title: with_name(title, name), body })
}

/// Fills the name of the automation in a title.
fn with_name(title: &str, name: &str) -> String {
  title.replace("{{name}}", &clip(name, NAME_MAX_CHARS))
}

/// The notification for a run that begins, or `None` when the user turned it off (`wanted`) or
/// started the run by hand, and so knows already.
pub fn start_notice_for(
  texts: &AutomationTexts,
  name: &str,
  trigger: &str,
  wanted: bool,
) -> Option<Notice> {
  (wanted && trigger != "manual").then(|| Notice {
    title: with_name(&texts.started_title, name),
    body: texts.started_body.clone(),
  })
}

/// Announces that a run begins. Its click only opens the app: the chat stays empty until the end of
/// the run. Tagged with the run, so that the final notification takes its place.
pub fn notify_start(app: &AppHandle, automation: &AutomationRow, trigger: &str, run_id: &str) {
  let texts = app.state::<Lifecycle>().texts().automation;
  let wanted = lifecycle::automation_start_notice_get(app.clone());
  let Some(notice) = start_notice_for(&texts, &automation.name, trigger, wanted) else { return };
  let (title, body) = (notice.title.as_str(), notice.body.as_str());
  let notice = notifications::Notice { title, body, action: None, chat: None, tag: Some(run_id) };
  notifications::show(app, NoticeKind::Info, &notice);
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
  let texts = app.state::<Lifecycle>().texts().automation;
  let message = run.error_message.as_deref();
  let Some(notice) = notice_for(&texts, &run.status, &name, &run.trigger, focused, message) else {
    return;
  };
  // A refused action needs the user, but the run is over: nothing is waiting for an answer.
  let chat = run.conversation_id.as_deref();
  let (title, body) = (notice.title.as_str(), notice.body.as_str());
  let action = chat.map(|_| texts.open_chat.as_str());
  let notice = notifications::Notice { title, body, action, chat, tag: Some(&run.id) };
  notifications::show(app, NoticeKind::Done, &notice);
}

#[cfg(test)]
mod tests {
  use super::*;

  fn texts() -> AutomationTexts {
    AutomationTexts::default()
  }

  /// Scenario: every final status maps to its own wording; `running` never notifies here.
  #[test]
  fn text_by_status() {
    let n = notice_for(&texts(), "success", "Daily", "scheduler", false, None).unwrap();
    assert_eq!(n.title, "Daily: finished");
    let n = notice_for(&texts(), "error", "Daily", "scheduler", false, Some("boom")).unwrap();
    assert_eq!((n.title.as_str(), n.body.as_str()), ("Daily: failed", "boom"));
    let n = notice_for(&texts(), "needs_confirmation", "Daily", "catchup", false, None).unwrap();
    assert_eq!(n.title, "Daily: needs your confirmation");
    assert!(notice_for(&texts(), "running", "Daily", "scheduler", false, None).is_none());
  }

  /// Scenario: the codes stored for a skipped run become a sentence for the user.
  #[test]
  fn skipped_runs_say_why() {
    let body =
      |code| notice_for(&texts(), "skipped", "Daily", "scheduler", false, Some(code)).unwrap().body;
    assert_eq!(body(runner::ALREADY_RUNNING), texts().still_running);
    assert_eq!(body("profile_missing"), texts().unavailable);
    assert_eq!(body("project_access_lost"), texts().unavailable);
  }

  /// Scenario: a manual run with the window focused is silent; unfocused manual runs and
  /// scheduled runs notify even when the window is focused.
  #[test]
  fn manual_focused_is_silent() {
    assert!(notice_for(&texts(), "success", "A", "manual", true, None).is_none());
    assert!(notice_for(&texts(), "success", "A", "manual", false, None).is_some());
    assert!(notice_for(&texts(), "success", "A", "scheduler", true, None).is_some());
  }

  /// Scenario: the start is announced for runs nobody started by hand, unless turned off.
  #[test]
  fn the_start_is_announced() {
    let n = start_notice_for(&texts(), "Daily", "scheduler", true).unwrap();
    assert_eq!(n.title, "Daily: started");
    assert!(start_notice_for(&texts(), "Daily", "catchup", true).is_some());
    assert!(start_notice_for(&texts(), "Daily", "manual", true).is_none());
    assert!(start_notice_for(&texts(), "Daily", "scheduler", false).is_none());
  }

  /// Scenario: very long names and messages are clipped, on a character boundary.
  #[test]
  fn long_text_is_clipped() {
    let long = "è".repeat(500);
    let n = notice_for(&texts(), "error", &long, "scheduler", false, Some(&long)).unwrap();
    assert!(n.title.chars().count() <= NAME_MAX_CHARS + ": failed".len());
    assert_eq!(n.body.chars().count(), BODY_MAX_CHARS);
  }
}
