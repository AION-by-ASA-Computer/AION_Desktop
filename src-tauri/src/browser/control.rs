//! Who drives the agent browser: the agent, or the user (plan 1.8 "passaggio di controllo" and 2.4
//! "controllo condiviso", docs/piano-browser-integrato.md).
//!
//! Three modes, shown by the Browser panel (`browser://control` events, [`ControlView`]):
//! - **agent** (normal): the agent's tools run; the user can still use the screen;
//! - **handoff**: the agent asked the user to do something it must not or cannot do itself (sign
//!   in, solve a CAPTCHA, enter a 2FA code) with the `handoff` browser tool, and waits. The shell
//!   watches the page and gives control back by itself when the task is visibly done (for a login:
//!   no password / one-time-code field and no sign-in address any more, stable for a few seconds;
//!   [`is_done`]); the user can also press "Ho finito" or "Annulla" in the panel;
//! - **user**: the user pressed "Prendo io il controllo". Every agent tool call answers "user in
//!   control" instead of acting, and the extension waits (the same wait as a handoff) until the
//!   user presses "Restituisci ad AION"; then the waiting call runs.
//!
//! The waiting itself happens in the pi extension, which polls `control_status` about once a
//! second: a bridge call never blocks for minutes, and the user's Stop in the chat (an aborted tool
//! call) ends the wait at once (`handoff_end`).
//!
//! Each chat has its own state ([`CONTROLS`], by [`Session`]): several agents work at the same time on
//! tabs of their own, so taking the browser in one chat, or a sign-in it waits for, never stops another.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::commands::{BrowserState, session_of};
use super::session::Session;

/// Tauri event telling the UI the mode of a chat ([`SessionControl`]).
pub const CONTROL_EVENT: &str = "browser://control";

/// Consecutive identical "done" samples needed before a handoff ends by itself. With one sample a
/// second this is ~3 s: a sign-in moves through pages without password fields (redirects, "stay
/// signed in?"), and ending in the middle would send the agent back to a half-finished login.
const STABLE_SAMPLES: u32 = 3;

/// What the user is asked to do in a handoff; decides how the shell recognises that it is done.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum HandoffKind {
  /// Sign in (also 2FA): done when the page shows no sign-in form any more.
  Login,
  /// Solve a CAPTCHA: done when the CAPTCHA is gone.
  Captcha,
  /// Anything else: only the user can say it is done ("Ho finito").
  #[default]
  Other,
}

/// The mode as the UI sees it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum ControlView {
  Agent,
  #[serde(rename_all = "camelCase")]
  Handoff {
    reason: String,
    kind: HandoffKind,
  },
  User,
}

/// Payload of [`CONTROL_EVENT`], and one line of `browser_control_get`: who drives in a chat.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionControl {
  pub session: Session,
  pub control: ControlView,
}

/// What the page shows, sampled while the user is in control ([`crate::browser::tab::Tab::sample`]).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PageSample {
  pub url: String,
  /// The document is still loading.
  pub loading: bool,
  /// A visible password field.
  pub password: bool,
  /// A visible one-time-code (2FA) field.
  pub otp: bool,
  /// A visible CAPTCHA (reCAPTCHA, hCaptcha, Cloudflare Turnstile).
  pub captcha: bool,
}

/// How a handoff ended, as told to the agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
  /// The shell saw the task done.
  Detected,
  /// The user pressed "Ho finito" / "Restituisci ad AION".
  User,
  /// The user pressed "Annulla".
  Cancelled,
}

impl Outcome {
  fn as_str(self) -> &'static str {
    match self {
      Outcome::Detected => "detected",
      Outcome::User => "user",
      Outcome::Cancelled => "cancelled",
    }
  }
}

/// A running handoff.
#[derive(Debug)]
struct Handoff {
  id: u64,
  reason: String,
  kind: HandoffKind,
  /// The page showed what the user had to deal with (sign-in form, CAPTCHA) at some point: a handoff
  /// on a page that never shows it cannot be judged done by the shell (only by the user).
  seen_task: bool,
  /// Last sample, and how many identical "done" samples in a row.
  last: Option<PageSample>,
  stable: u32,
}

#[derive(Debug)]
enum Mode {
  Agent,
  Handoff(Handoff),
  User,
}

/// The control state machine (pure: the Tauri side is in the functions below).
#[derive(Debug)]
pub struct Control {
  mode: Mode,
  next_id: u64,
  /// How the last handoff ended, kept until the extension asks (`id`, outcome).
  ended: Option<(u64, Outcome)>,
}

/// Answer of [`Control::status`] to the extension's poll.
#[derive(Debug, Clone, PartialEq)]
pub enum Status {
  /// Keep waiting.
  Waiting,
  /// The agent may go on; for a handoff, how it ended.
  Done(Outcome),
}

impl Default for Control {
  fn default() -> Self {
    Control { mode: Mode::Agent, next_id: 1, ended: None }
  }
}

impl Control {
  /// The mode for the UI.
  pub fn view(&self) -> ControlView {
    match &self.mode {
      Mode::Agent => ControlView::Agent,
      Mode::Handoff(h) => ControlView::Handoff { reason: h.reason.clone(), kind: h.kind },
      Mode::User => ControlView::User,
    }
  }

  /// True when agent tools may act (no handoff, user not in control).
  pub fn agent_drives(&self) -> bool {
    matches!(self.mode, Mode::Agent)
  }

  /// The agent hands control to the user. Replaces a "user in control" state (the user already
  /// drives; now the panel also says what the agent needs). Returns the handoff id.
  pub fn start_handoff(&mut self, reason: &str, kind: HandoffKind, first: &PageSample) -> u64 {
    let id = self.next_id;
    self.next_id += 1;
    self.mode = Mode::Handoff(Handoff {
      id,
      reason: reason.to_string(),
      kind,
      seen_task: shows_task(kind, first),
      last: None,
      stable: 0,
    });
    id
  }

  /// True while handoff `id` runs (its page is worth sampling).
  pub fn watches(&self, id: u64) -> bool {
    matches!(&self.mode, Mode::Handoff(h) if h.id == id)
  }

  /// The user takes control ("Prendo io il controllo"). Ignored during a handoff (the user already
  /// has it).
  pub fn take(&mut self) {
    if matches!(self.mode, Mode::Agent) {
      self.mode = Mode::User;
    }
  }

  /// The user gives control back ("Ho finito", "Restituisci ad AION") or cancels the handoff.
  pub fn release(&mut self, cancelled: bool) {
    if let Mode::Handoff(h) = &self.mode {
      let outcome = if cancelled { Outcome::Cancelled } else { Outcome::User };
      self.ended = Some((h.id, outcome));
    }
    self.mode = Mode::Agent;
  }

  /// The agent stopped waiting for handoff `id` (the user pressed Stop in the chat).
  pub fn end_handoff(&mut self, id: u64) {
    if matches!(&self.mode, Mode::Handoff(h) if h.id == id) {
      self.mode = Mode::Agent;
    }
  }

  /// Whether the waiting agent may go on. `handoff` is the id it waits for (none when it waits
  /// because the user took control); `sample` is the current page, used to recognise a finished
  /// handoff (pass `None` when it could not be read: the page is busy).
  pub fn status(&mut self, handoff: Option<u64>, sample: Option<&PageSample>) -> Status {
    match &mut self.mode {
      Mode::Agent => {
        let outcome = match (handoff, self.ended) {
          (Some(id), Some((ended, outcome))) if ended == id => outcome,
          _ => Outcome::User,
        };
        Status::Done(outcome)
      }
      Mode::User => Status::Waiting,
      Mode::Handoff(h) => {
        if handoff != Some(h.id) {
          return Status::Waiting;
        }
        let Some(sample) = sample else {
          h.stable = 0;
          return Status::Waiting;
        };
        h.seen_task |= shows_task(h.kind, sample);
        let done = h.seen_task && is_done(h.kind, sample);
        h.stable = if done && h.last.as_ref() == Some(sample) {
          h.stable + 1
        } else if done {
          1
        } else {
          0
        };
        h.last = Some(sample.clone());
        if h.stable >= STABLE_SAMPLES {
          self.ended = Some((h.id, Outcome::Detected));
          self.mode = Mode::Agent;
          return Status::Done(Outcome::Detected);
        }
        Status::Waiting
      }
    }
  }
}

/// The page shows what the user was asked to deal with.
fn shows_task(kind: HandoffKind, page: &PageSample) -> bool {
  match kind {
    HandoffKind::Login => page.password || page.otp || looks_like_sign_in(&page.url),
    HandoffKind::Captcha => page.captcha,
    HandoffKind::Other => false,
  }
}

/// The page no longer shows the task (for `Other`, never: only the user can tell).
pub fn is_done(kind: HandoffKind, page: &PageSample) -> bool {
  match kind {
    HandoffKind::Login => {
      !page.loading
        && !page.password
        && !page.otp
        && !page.captcha
        && !looks_like_sign_in(&page.url)
    }
    HandoffKind::Captcha => !page.loading && !page.captcha,
    HandoffKind::Other => false,
  }
}

/// Address of a sign-in page: a sign-in host (`login.`, `accounts.`, `auth.`, ...) or path
/// (`/login`, `/signin`, `/oauth`, ...). Used both ways: such a page means a login is under way, and
/// a login is not finished while the user is still on one (e.g. "stay signed in?" steps).
pub fn looks_like_sign_in(url: &str) -> bool {
  let rest = url.split_once("://").map_or(url, |(_, r)| r);
  let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
  let host = host.rsplit('@').next().unwrap_or(host).to_ascii_lowercase();
  const HOSTS: &[&str] =
    &["login", "signin", "accounts", "account", "auth", "sso", "idp", "identity", "id"];
  if host.split('.').next().is_some_and(|first| HOSTS.contains(&first)) {
    return true;
  }
  let path = path.split(['?', '#']).next().unwrap_or_default().to_ascii_lowercase();
  const SEGMENTS: &[&str] = &[
    "login",
    "log-in",
    "logon",
    "signin",
    "sign-in",
    "sign_in",
    "auth",
    "oauth",
    "oauth2",
    "sso",
    "saml",
    "authorize",
    "accedi",
    "accesso",
    "2fa",
    "mfa",
    "verify",
    "challenge",
  ];
  // Whole segments only (`login.php` counts, `come-fare-il-login` does not).
  path.split(['/', '.']).any(|s| SEGMENTS.contains(&s))
}

/// The state of every chat that used the browser (module docs).
static CONTROLS: Mutex<Option<HashMap<Session, Control>>> = Mutex::new(None);

fn controls() -> MutexGuard<'static, Option<HashMap<Session, Control>>> {
  CONTROLS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Runs `f` on the state of a chat, then tells the UI the mode if it changed.
pub fn with<R>(app: Option<&AppHandle>, session: &Session, f: impl FnOnce(&mut Control) -> R) -> R {
  let mut all = controls();
  let control = all.get_or_insert_default().entry(session.clone()).or_default();
  let before = control.view();
  let result = f(control);
  let after = control.view();
  drop(all);
  if before != after
    && let Some(app) = app
  {
    let _ = app.emit(CONTROL_EVENT, SessionControl { session: session.clone(), control: after });
  }
  result
}

/// The chats whose browser the user holds (a handoff or "Prendo io il controllo").
fn held_sessions() -> Vec<SessionControl> {
  let all = controls();
  let held = all.iter().flatten().filter(|(_, c)| !c.agent_drives());
  held.map(|(s, c)| SessionControl { session: s.clone(), control: c.view() }).collect()
}

/// The user holds the browser in this chat.
pub fn held(session: &Session) -> bool {
  held_sessions().iter().any(|h| h.session == *session)
}

/// The user holds the browser in another chat.
pub fn held_elsewhere(session: &Session) -> bool {
  held_sessions().iter().any(|h| h.session != *session)
}

/// Drops the state of a deleted chat.
pub fn forget(session: &Session) {
  if let Some(all) = controls().as_mut() {
    all.remove(session);
  }
}

/// Bridge answer for an agent call made while the user drives: the extension waits, then retries.
pub fn user_in_control_answer(view: &ControlView) -> Value {
  let reason = match view {
    ControlView::Handoff { reason, .. } => reason.clone(),
    _ => String::new(),
  };
  json!({ "userInControl": true, "reason": reason })
}

/// Status answer for the extension's poll.
pub fn status_answer(status: &Status) -> Value {
  match status {
    Status::Waiting => json!({ "done": false }),
    Status::Done(outcome) => json!({ "done": true, "outcome": outcome.as_str() }),
  }
}

/// The chats the user drives now, for a UI that mounts while a handoff is running. In every other chat
/// the agent drives.
#[tauri::command]
pub fn browser_control_get() -> Vec<SessionControl> {
  held_sessions()
}

/// "Prendo io il controllo", in one chat.
#[tauri::command]
pub async fn browser_control_take(app: AppHandle, conversation_id: String) {
  let session = session_of(&app, &conversation_id);
  with(Some(&app), &session, Control::take);
}

/// "Ho finito" / "Restituisci ad AION" (`cancelled` false) or "Annulla" (true). The agent goes on from
/// the tab the user left on screen.
#[tauri::command]
pub async fn browser_control_release(app: AppHandle, conversation_id: String, cancelled: bool) {
  let session = session_of(&app, &conversation_id);
  // Before the agent may act again, or its waiting call could run on the previous tab.
  app.state::<BrowserState>().tabs.with(&session, |g| g.give_back());
  with(Some(&app), &session, |c| c.release(cancelled));
}

#[cfg(test)]
mod tests {
  use super::*;

  fn page(url: &str) -> PageSample {
    PageSample { url: url.into(), ..Default::default() }
  }

  /// Feeds the same sample until the state answers or `max` polls pass; returns the polls used.
  fn poll(control: &mut Control, id: u64, sample: &PageSample, max: u32) -> Option<(u32, Status)> {
    for n in 1..=max {
      match control.status(Some(id), Some(sample)) {
        Status::Waiting => {}
        done => return Some((n, done)),
      }
    }
    None
  }

  /// A login handoff ends by itself once the site is back without sign-in form, and only after the
  /// page stays that way for a few samples.
  #[test]
  fn login_handoff_ends_when_the_sign_in_is_over() {
    let mut control = Control::default();
    let form = PageSample { password: true, ..page("https://shop.it/login") };
    let id = control.start_handoff("Accedi al tuo account", HandoffKind::Login, &form);
    assert!(!control.agent_drives());
    assert_eq!(poll(&mut control, id, &form, 10), None, "still on the form");
    let otp = PageSample { otp: true, ..page("https://shop.it/verify") };
    assert_eq!(poll(&mut control, id, &otp, 10), None, "2FA step");
    let home = page("https://shop.it/account");
    assert_eq!(
      poll(&mut control, id, &home, 10),
      Some((STABLE_SAMPLES, Status::Done(Outcome::Detected)))
    );
    assert!(control.agent_drives());
  }

  /// A sign-in that moves through pages without password fields (identity provider redirects,
  /// "stay signed in?") is not over while the address is still a sign-in page.
  #[test]
  fn sign_in_pages_without_password_do_not_end_the_handoff() {
    let mut control = Control::default();
    let id = control.start_handoff("Accedi", HandoffKind::Login, &page("https://example.com/"));
    assert_eq!(
      poll(&mut control, id, &page("https://login.microsoftonline.com/common/kmsi"), 10),
      None
    );
    assert!(poll(&mut control, id, &page("https://example.com/dashboard"), 10).is_some());
  }

  /// When the page never showed a sign-in (the agent asked on an ordinary page), the shell cannot
  /// tell that the user finished: only the user's button ends it.
  #[test]
  fn handoff_without_visible_task_waits_for_the_user() {
    let mut control = Control::default();
    let home = page("https://example.com/");
    let id = control.start_handoff("Accedi", HandoffKind::Login, &home);
    assert_eq!(poll(&mut control, id, &home, 10), None);
    control.release(false);
    assert_eq!(control.status(Some(id), None), Status::Done(Outcome::User));
  }

  /// CAPTCHA handoffs end when the CAPTCHA disappears; "other" handoffs never end by themselves.
  #[test]
  fn captcha_and_other_handoffs() {
    let mut control = Control::default();
    let captcha = PageSample { captcha: true, ..page("https://example.com/") };
    let id = control.start_handoff("Risolvi il CAPTCHA", HandoffKind::Captcha, &captcha);
    assert!(poll(&mut control, id, &page("https://example.com/"), 10).is_some());
    let id = control.start_handoff("Scegli il file", HandoffKind::Other, &captcha);
    assert_eq!(poll(&mut control, id, &page("https://example.com/next"), 10), None);
  }

  /// "Annulla" is reported to the agent as cancelled; a page still loading or unreadable never
  /// counts as done.
  #[test]
  fn cancel_and_unreadable_pages() {
    let mut control = Control::default();
    let id = control.start_handoff("Accedi", HandoffKind::Login, &page("https://a.it/login"));
    let loading = PageSample { loading: true, ..page("https://a.it/") };
    assert_eq!(poll(&mut control, id, &loading, 10), None);
    assert_eq!(control.status(Some(id), None), Status::Waiting);
    control.release(true);
    assert_eq!(control.status(Some(id), None), Status::Done(Outcome::Cancelled));
  }

  /// "Prendo io il controllo" stops the agent until the user gives control back; a handoff asked
  /// meanwhile turns the user's control into a handoff; Stop in the chat ends only its own handoff.
  #[test]
  fn user_control_and_stop() {
    let mut control = Control::default();
    control.take();
    assert!(!control.agent_drives());
    assert_eq!(control.status(None, None), Status::Waiting);
    control.release(false);
    assert_eq!(control.status(None, None), Status::Done(Outcome::User));

    control.take();
    let id = control.start_handoff("Accedi", HandoffKind::Login, &page("https://a.it/login"));
    assert!(matches!(control.view(), ControlView::Handoff { .. }));
    control.end_handoff(id + 1);
    assert!(!control.agent_drives(), "another id: ignored");
    control.end_handoff(id);
    assert!(control.agent_drives());
  }

  /// Scenario: the user takes the browser in one chat while another chat works: only the first one
  /// waits, and deleting it leaves nothing behind.
  #[test]
  fn each_chat_has_its_own_control() {
    let (a, b) = (Session::new("control-a"), Session::new("control-b"));
    with(None, &a, Control::take);
    assert!(held(&a) && !held(&b));
    assert!(held_elsewhere(&b));
    assert!(with(None, &b, |c| c.agent_drives()));
    with(None, &b, |c| c.release(false));
    assert!(held(&a), "giving back in one chat does not release the other");
    forget(&a);
    assert!(!held(&a));
  }

  /// Sign-in addresses: hosts and path segments, not ordinary pages that merely contain the words.
  #[test]
  fn sign_in_addresses() {
    for url in [
      "https://accounts.google.com/v3/signin/identifier",
      "https://login.microsoftonline.com/common/oauth2/authorize",
      "https://www.amazon.it/ap/signin?openid=x",
      "https://shop.it/it/accedi",
      "https://portal.example.com/auth/realms/x",
      "https://example.com/user/login.php",
    ] {
      assert!(looks_like_sign_in(url), "{url}");
    }
    for url in [
      "https://www.google.com/search?q=login",
      "https://blog.it/come-fare-il-login-veloce",
      "https://example.com/",
    ] {
      assert!(!looks_like_sign_in(url), "{url}");
    }
  }
}
