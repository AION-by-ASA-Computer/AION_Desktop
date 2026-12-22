//! Approval requests of a connected service, shown to the user as a card above the chat.
//!
//! Role: Google's MCP server stops sensitive calls (sending to someone outside the company, moving
//! to trash, reading protected mail…) and asks the user to choose among options it writes itself.
//! [`ask`] shows them and waits; the answer goes back to Google, which enforces it. The model never
//! takes part: it cannot see the card, answer it, or reach this module.
//!
//! One card at a time ([`TURN`]): parallel calls queue. A Stop of the chat that asked ends the wait
//! ([`cancel_calls`], called by `pi.rs`), and so does an unanswered card after [`WAIT`]; both count as
//! a refusal.
//!
//! UI side: `ui/src/chat/ConnectorApproval.tsx`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::lane::Caller;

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
/// Bumped by every Stop, one counter per pi: a wait that sees its own caller's counter change ends.
/// Separate counters because a side thread and its parent chat answer at the same time, and stopping
/// one must not refuse the approval the other is waiting for (same rule as `browser/mcp.rs`).
static CANCEL: [AtomicU64; Caller::COUNT] = [const { AtomicU64::new(0) }; Caller::COUNT];

/// The Stop counter of a caller. A call reads it when it starts and passes it to [`ask`], so a Stop
/// that came before its question (while Google was answering, or in the queue) still counts.
#[derive(Clone, Copy)]
pub struct Epoch {
  caller: Caller,
  value: u64,
}

impl Epoch {
  pub fn now(caller: Caller) -> Self {
    Self { caller, value: CANCEL[caller.index()].load(Ordering::SeqCst) }
  }

  /// True when the caller was stopped after this epoch was taken.
  fn stopped(self) -> bool {
    CANCEL[self.caller.index()].load(Ordering::SeqCst) != self.value
  }
}

fn waiting() -> MutexGuard<'static, Option<Waiting>> {
  WAITING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Refuses the approvals `caller` is waiting for, on screen or queued. Called when its chat is
/// stopped (`pi.rs`, on `abort`).
pub fn cancel_calls(caller: Caller) {
  CANCEL[caller.index()].fetch_add(1, Ordering::SeqCst);
}

/// Shows `question` and waits for the user: the chosen value, or `None` when they closed the card,
/// did not answer in time, or stopped the chat.
pub fn ask(app: &AppHandle, question: Question, epoch: Epoch) -> Option<String> {
  ask_with(question, epoch, &|card| {
    let _ = app.emit(EVENT, card);
  })
}

/// [`ask`] with the event emitter as a parameter, for the tests.
fn ask_with(question: Question, epoch: Epoch, emit: &dyn Fn(Option<&Card>)) -> Option<String> {
  let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
  let Question { service, tool, title, message, choices } = question;
  let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
  let card = Card { id, service, tool, title, message, choices };
  let (tx, rx) = mpsc::channel();
  *waiting() = Some(Waiting { card: card.clone(), answer: tx });
  emit(Some(&card));
  let deadline = Instant::now() + WAIT;
  let outcome = loop {
    if epoch.stopped() || Instant::now() >= deadline {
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
  use crate::lane::Lane;

  const CHAT: Caller = Caller::Lane(Lane::MAIN);
  const SIDE: Caller = Caller::Lane(Lane::SIDE_1);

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
    let now = Epoch::now(CHAT);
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
    cancel_calls(CHAT);
    assert_eq!(thread.join().unwrap(), None);
    let before = Epoch::now(CHAT);
    cancel_calls(CHAT);
    assert_eq!(ask_with(question(), before, &|_| {}), None);
  }

  /// Scenario: stopping a side thread leaves the card of the main chat waiting for its answer.
  #[test]
  fn a_stop_of_another_chat_changes_nothing() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let (thread, id) = shown();
    cancel_calls(SIDE);
    // Longer than one poll of the wait, so a wrong refusal would have happened by now.
    std::thread::sleep(Duration::from_millis(500));
    connector_approval_answer(id, Some("ALLOW_ONCE".into()));
    assert_eq!(thread.join().unwrap().as_deref(), Some("ALLOW_ONCE"));
  }
}
