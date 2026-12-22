//! Approval requests of a connected service, shown to the user as a card above the chat.
//!
//! Role: Google's MCP server stops sensitive calls (sending to someone outside the company, moving
//! to trash, reading protected mail…) and asks the user to choose among options it writes itself.
//! [`ask`] shows them and waits; the answer goes back to Google, which enforces it. The model never
//! takes part: it cannot see the card, answer it, or reach this module.
//!
//! One card at a time ([`TURN`]): parallel calls queue. A Stop of the chat ends the wait
//! ([`cancel_all`], called by `pi.rs`), and so does an unanswered card after [`WAIT`]; both count as
//! a refusal.
//!
//! UI side: `ui/src/chat/ConnectorApproval.tsx`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// Tauri event with the waiting [`Card`], or `null` when there is none any more.
pub const EVENT: &str = "connector://approval";

/// How long a card waits. Shorter than the `timeout` of the server in `.mcp.json` (15 minutes), so
/// pi does not give up first.
const WAIT: Duration = Duration::from_secs(10 * 60);

/// One choice offered by the service.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Choice {
  /// Value sent back.
  pub value: String,
  /// Label written by the service, in the user's language.
  pub label: String,
}

/// What the service asks, before it becomes a card.
#[derive(Debug, Clone, PartialEq)]
pub struct Question {
  /// Name of the service ("Gmail").
  pub service: String,
  /// Tool being called.
  pub tool: String,
  /// The question ("Allow AION Desktop to send this message?").
  pub title: String,
  /// Preview of the action, in Markdown. It can quote a message, so it is untrusted text.
  pub message: String,
  pub choices: Vec<Choice>,
}

/// Payload of [`EVENT`].
#[derive(Debug, Clone, Serialize)]
pub struct Card {
  pub id: u64,
  pub service: String,
  pub tool: String,
  pub title: String,
  pub message: String,
  pub choices: Vec<Choice>,
}

struct Waiting {
  card: Card,
  answer: Sender<Option<String>>,
}

/// The card on screen and where its answer goes.
static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);
/// Queue of the calls that want to ask.
static TURN: Mutex<()> = Mutex::new(());
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
/// Bumped by every Stop: a wait that sees it change ends.
static CANCEL: AtomicU64 = AtomicU64::new(0);

fn waiting() -> MutexGuard<'static, Option<Waiting>> {
  WAITING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Ends the pending card and the queued ones. Called when the chat is stopped.
pub fn cancel_all() {
  CANCEL.fetch_add(1, Ordering::SeqCst);
}

/// The current Stop count. A call reads it when it starts and passes it to [`ask`], so a Stop that
/// came before its question (while Google was answering, or in the queue) still counts.
pub fn epoch() -> u64 {
  CANCEL.load(Ordering::SeqCst)
}

/// Shows `question` and waits for the user: the chosen value, or `None` when they closed the card,
/// did not answer in time, or stopped the chat.
pub fn ask(app: &AppHandle, question: Question, epoch: u64) -> Option<String> {
  ask_with(question, epoch, &|card| {
    let _ = app.emit(EVENT, card);
  })
}

/// [`ask`] with the event emitter as a parameter, for the tests.
fn ask_with(question: Question, epoch: u64, emit: &dyn Fn(Option<&Card>)) -> Option<String> {
  let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
  let Question { service, tool, title, message, choices } = question;
  let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
  let card = Card { id, service, tool, title, message, choices };
  let (tx, rx) = mpsc::channel();
  *waiting() = Some(Waiting { card: card.clone(), answer: tx });
  emit(Some(&card));
  let deadline = Instant::now() + WAIT;
  let outcome = loop {
    if CANCEL.load(Ordering::SeqCst) != epoch || Instant::now() >= deadline {
      break None;
    }
    match rx.recv_timeout(Duration::from_millis(200)) {
      Ok(answer) => break answer,
      Err(RecvTimeoutError::Timeout) => {}
      Err(RecvTimeoutError::Disconnected) => break None,
    }
  };
  *waiting() = None;
  emit(None);
  outcome
}

/// Tauri command: the card waiting for the user, for a UI that mounts after the event.
#[tauri::command]
pub fn connector_approval_get() -> Option<Card> {
  waiting().as_ref().map(|w| w.card.clone())
}

/// Tauri command: the user's answer to card `id`; `value` is `None` when they closed it. An old id
/// or a value the service did not offer is ignored.
#[tauri::command]
pub fn connector_approval_answer(id: u64, value: Option<String>) {
  if let Some(w) = waiting().as_ref()
    && w.card.id == id
    && value.as_ref().is_none_or(|v| w.card.choices.iter().any(|c| c.value == *v))
  {
    let _ = w.answer.send(value);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The cards are app-wide state: these tests must not overlap.
  static ONE: Mutex<()> = Mutex::new(());

  fn question() -> Question {
    let choice = |v: &str| Choice { value: v.into(), label: v.to_lowercase() };
    Question {
      service: "Gmail".into(),
      tool: "send_message".into(),
      title: "Allow?".into(),
      message: "**To:** dana".into(),
      choices: vec![choice("ALLOW_ONCE"), choice("DENY_ONCE")],
    }
  }

  /// Runs `ask_with` on a thread and returns it once the card is on screen, with the card's id.
  fn shown() -> (std::thread::JoinHandle<Option<String>>, u64) {
    let now = epoch();
    let thread = std::thread::spawn(move || ask_with(question(), now, &|_| {}));
    loop {
      if let Some(card) = connector_approval_get() {
        return (thread, card.id);
      }
      std::thread::sleep(Duration::from_millis(5));
    }
  }

  /// Scenario: the user picks an option; an answer to another card or with an invented value does
  /// not count, and afterwards no card is left.
  #[test]
  fn the_users_choice_is_returned() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let (thread, id) = shown();
    connector_approval_answer(id + 1, Some("ALLOW_ONCE".into()));
    connector_approval_answer(id, Some("ALLOW_EVERYTHING".into()));
    connector_approval_answer(id, Some("DENY_ONCE".into()));
    assert_eq!(thread.join().unwrap().as_deref(), Some("DENY_ONCE"));
    assert!(connector_approval_get().is_none());
  }

  /// Scenario: a Stop closes the card as a refusal, also when it came before the card was shown.
  #[test]
  fn a_stop_is_a_refusal() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let (thread, _) = shown();
    cancel_all();
    assert_eq!(thread.join().unwrap(), None);
    let before = epoch();
    cancel_all();
    assert_eq!(ask_with(question(), before, &|_| {}), None);
  }
}
