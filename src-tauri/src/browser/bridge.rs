//! Bridge between pi and the agent browser: the endpoint the `aion-browser` pi extension
//! (`pi/extensions/aion-browser/`) calls to run the browser tools of the model.
//!
//! `docs/piano-browser-integrato.md` ("Architettura", activity 1.6): the shell owns the browser, pi
//! only sees tools. The extension registers the tools with `pi.registerTool` and forwards each call
//! here; the shell runs it on the agent tab (the one the Browser panel streams, see
//! [`super::commands::BrowserState::ensure_tab`]) and answers. LLM calls stay in pi: this endpoint
//! never talks to a model, it only drives the browser.
//!
//! Transport: a **Windows named pipe** (`\\.\pipe\aion-browser-<random>`) or, on macOS and Linux, a
//! **Unix socket** in the app data folder. No TCP port. The path and a random token reach pi as the
//! environment variables [`ENV_ENDPOINT`] and [`ENV_TOKEN`] (see `pi.rs`), never through a file.
//!
//! Protocol: one JSON object per line in each direction, one request at a time per connection.
//! ```text
//! -> {"id":1,"token":"...","method":"navigate","params":{"url":"aion-asa.com"}}
//! <- {"id":1,"ok":true,"result":{"url":"https://aion-asa.com/","title":"AION"}}
//! <- {"id":2,"ok":false,"error":"navigation failed: ..."}
//! ```
//!
//! Security:
//! - the pipe refuses remote clients and is created with `FILE_FLAG_FIRST_PIPE_INSTANCE`, so no
//!   other process can squat the name first; the Unix socket is readable by the user only;
//! - every request carries the token, compared in constant time: another local process that finds
//!   the endpoint cannot drive the browser without it;
//! - methods that act on pages (`click`, `type`, `select`, `press`, `scroll`, `wait`) pass the safety
//!   rules of [`super::policy`] first. A refused action fails with the reason. An action that needs
//!   the user's confirmation is not run: the answer is `{needsConfirmation, summary, confirmToken}`;
//!   the extension shows the confirmation card and, only if the user allows it, repeats the same
//!   call with the one-time `confirmToken`. The token is bound to that exact call and page, expires
//!   after [`CONFIRM_TTL`] and works once ([`Guard`]). The model never sees it: the extension builds
//!   the call parameters itself and keeps the token out of the tool result. The bridge token itself
//!   is hidden from the commands the model runs (`client.ts`), so nothing reaches this endpoint
//!   without passing through the extension;
//! - every action is written to a local log (`browser-actions.jsonl` in the app data folder): time,
//!   site, action, element label and decision. Never what was typed or chosen.
//!
//! - the user can drive instead of the agent (`control.rs`): the agent hands over with `handoff`
//!   (sign-in, CAPTCHA, 2FA) or the user takes control from the panel. Meanwhile every other method
//!   answers `{userInControl: true}` without acting; the extension polls `control_status` until the
//!   agent may go on (the shell sees the sign-in finished, or the user gives control back) and
//!   then retries. `handoff_end` closes a handoff whose tool call was stopped.
//!
//! The UI is told when the agent uses the browser ([`AGENT_EVENT`]), so the panel can show it, and
//! which element it is about to act on ([`HIGHLIGHT_EVENT`]), so the panel can outline it.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::BrowserError;
use super::cdp::{CdpClient, CdpError};
use super::commands::BrowserState;
use super::control::{self, HandoffKind, PageSample};
use super::policy::{self, Action, Decision};
use super::screen;
use super::tab::{Rect, Settled, Tab};

/// Tauri event with the box of the element the agent is about to click, type into or choose from
/// (`{x, y, width, height, action, label}`, viewport CSS pixels), drawn as an outline by the panel.
pub const HIGHLIGHT_EVENT: &str = "browser://highlight";

/// Pause between showing the outline and acting, so the user sees where the agent clicks before
/// the page reacts (a click often navigates at once).
const HIGHLIGHT_LEAD: Duration = Duration::from_millis(350);

/// Longest handoff reason shown in the panel.
const MAX_REASON_CHARS: usize = 300;

/// Environment variable with the endpoint path, read by the extension.
pub const ENV_ENDPOINT: &str = "AION_BROWSER_IPC";
/// Environment variable with the request token, read by the extension.
pub const ENV_TOKEN: &str = "AION_BROWSER_TOKEN";

/// Tauri event sent to the UI around every agent action: [`AgentActivity`].
pub const AGENT_EVENT: &str = "browser://agent";

/// A request line longer than this is refused (the requests are a few hundred bytes; this only
/// protects the shell from a broken or hostile client).
const MAX_REQUEST_BYTES: usize = 64 * 1024;

/// Default and bounds of the text returned by one `read` call, in characters. The default keeps a
/// result well under pi's 50 KB tool output limit (`extensions.md`, "Output Truncation"); longer
/// pages are read in pieces with `offset`.
const READ_DEFAULT_CHARS: usize = 20_000;
const READ_MAX_CHARS: usize = 40_000;

/// How long a confirmation stays valid: the card waits for the user, but an old "yes" must not
/// authorize an action on a page that has changed meanwhile.
const CONFIRM_TTL: Duration = Duration::from_secs(300);

/// Longest text the agent may type in one call (a message or a form field, not a document).
const MAX_TYPE_CHARS: usize = 10_000;

/// Name of the action log in the app data folder.
const ACTION_LOG: &str = "browser-actions.jsonl";

/// Managed Tauri state: where the bridge listens and the token pi must send.
pub struct BridgeState {
  pub endpoint: String,
  pub token: String,
}

impl BridgeState {
  /// Environment variables that give pi access to the bridge (added to pi's command in `pi.rs`).
  pub fn pi_env(&self) -> Vec<(String, String)> {
    vec![(ENV_ENDPOINT.into(), self.endpoint.clone()), (ENV_TOKEN.into(), self.token.clone())]
  }
}

/// Payload of [`AGENT_EVENT`]: the agent started (`active`) or finished an action on the browser.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentActivity {
  pub active: bool,
  /// The bridge method: `navigate`, `read`, `snapshot`, `tabs`, `click`, `type`, `select`, `press`,
  /// `scroll` or `wait`.
  pub action: String,
  /// What the action is about (the address for `navigate`, the key for `press`), shown by the panel.
  pub detail: String,
}

/// Starts the bridge: creates the endpoint and a thread that serves it for the app lifetime.
/// Called from `lib.rs` before pi starts, so pi gets the endpoint in its environment.
pub fn start(app: &AppHandle) -> std::io::Result<BridgeState> {
  let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
  let data_dir = app.path().app_data_dir().map_err(std::io::Error::other)?;
  let (listener, endpoint) = sys::Listener::bind(&data_dir)?;
  let app = app.clone();
  let expected = token.clone();
  std::thread::Builder::new().name("browser-bridge".into()).spawn(move || {
    let mut listener = listener;
    loop {
      match listener.accept() {
        Ok(conn) => {
          let app = app.clone();
          let token = expected.clone();
          // One thread per connection: a slow navigation must not block other tool calls.
          let _ = std::thread::Builder::new()
            .name("browser-bridge-conn".into())
            .spawn(move || serve(conn, &token, |method, params| dispatch(&app, method, params)));
        }
        Err(e) => {
          log::error!("browser bridge stopped: {e}");
          return;
        }
      }
    }
  })?;
  log::info!("browser bridge listening on {endpoint}");
  Ok(BridgeState { endpoint, token })
}

/// Serves one connection: reads request lines, checks the token, runs `handle`, writes answers.
/// Generic over the stream and the handler so it is unit-tested without pipes or a browser.
fn serve<S: Read + Write>(
  stream: S,
  token: &str,
  handle: impl Fn(&str, &Value) -> Result<Value, String>,
) {
  let mut reader = BufReader::new(stream);
  let mut line = String::new();
  loop {
    line.clear();
    // `take` bounds the line length; a line that hits the bound has no trailing newline.
    match reader.by_ref().take(MAX_REQUEST_BYTES as u64).read_line(&mut line) {
      Ok(0) => return,
      Ok(_) if !line.ends_with('\n') && line.len() >= MAX_REQUEST_BYTES => {
        let _ = write_line(reader.get_mut(), &json!({ "ok": false, "error": "request too large" }));
        return;
      }
      Ok(_) => {}
      Err(_) => return,
    }
    if line.trim().is_empty() {
      continue;
    }
    let answer = match serde_json::from_str::<Value>(&line) {
      Err(e) => json!({ "ok": false, "error": format!("bad request: {e}") }),
      Ok(request) => {
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let given = request.get("token").and_then(Value::as_str).unwrap_or_default();
        if !token_matches(given, token) {
          // Wrong token: answer once and drop the connection.
          let _ = write_line(
            reader.get_mut(),
            &json!({ "id": id, "ok": false, "error": "unauthorized" }),
          );
          return;
        }
        let method = request.get("method").and_then(Value::as_str).unwrap_or_default();
        let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
        match handle(method, &params) {
          Ok(result) => json!({ "id": id, "ok": true, "result": result }),
          Err(error) => json!({ "id": id, "ok": false, "error": error }),
        }
      }
    };
    if write_line(reader.get_mut(), &answer).is_err() {
      return;
    }
  }
}

fn write_line(stream: &mut impl Write, value: &Value) -> std::io::Result<()> {
  let mut bytes = serde_json::to_vec(value).map_err(std::io::Error::other)?;
  bytes.push(b'\n');
  stream.write_all(&bytes)?;
  stream.flush()
}

/// Constant-time token comparison (no early exit on the first different byte).
fn token_matches(given: &str, expected: &str) -> bool {
  let (a, b) = (given.as_bytes(), expected.as_bytes());
  if a.len() != b.len() {
    return false;
  }
  a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Runs one tool method on the agent tab and tells the UI around it.
fn dispatch(app: &AppHandle, method: &str, params: &Value) -> Result<Value, String> {
  // The handoff and its waiting: not page activity, and allowed while the user drives.
  if matches!(method, "handoff" | "control_status" | "handoff_end") {
    return control_method(app, method, params).map_err(|e| model_error(&e));
  }
  let detail = match method {
    "navigate" => params["url"].as_str().unwrap_or_default().to_string(),
    "press" => params["key"].as_str().unwrap_or_default().to_string(),
    "read" | "snapshot" | "tabs" | "click" | "type" | "select" | "scroll" | "wait" => String::new(),
    other => return Err(format!("unknown method {other}")),
  };
  // While the user drives, the agent does not act: the extension waits and retries.
  if let Some(view) = control::with(None, |c| (!c.agent_drives()).then(|| c.view())) {
    return Ok(control::user_in_control_answer(&view));
  }
  let activity =
    |active: bool| AgentActivity { active, action: method.into(), detail: detail.clone() };
  let _ = app.emit(AGENT_EVENT, activity(true));
  let result = run(app, method, params);
  let _ = app.emit(AGENT_EVENT, activity(false));
  result.map_err(|e| model_error(&e))
}

/// Error text for the model: short and actionable.
fn model_error(e: &BrowserError) -> String {
  match e {
    BrowserError::Cdp(CdpError::Closed) => {
      "the browser was closed; call the tool again to reopen it".into()
    }
    other => other.to_string(),
  }
}

/// Body of [`dispatch`]: makes sure the browser and the agent tab exist, then runs the method.
fn run(app: &AppHandle, method: &str, params: &Value) -> Result<Value, BrowserError> {
  let data_dir = app
    .path()
    .app_data_dir()
    .map_err(|e| BrowserError::Protocol(format!("app data folder: {e}")))?;
  let state = app.state::<BrowserState>();
  let agent = state.ensure_tab(&data_dir)?;
  let guard = GUARD.get_or_init(|| Guard::new(Some(data_dir.join(ACTION_LOG))));
  let show = |target: Value| {
    let _ = app.emit(HIGHLIGHT_EVENT, target);
  };
  run_on(&agent.tab, &agent.client, method, params, guard, &show)
}

/// The handoff methods (see the module docs and `control.rs`).
fn control_method(app: &AppHandle, method: &str, params: &Value) -> Result<Value, BrowserError> {
  let handoff = params["handoff"].as_u64();
  match method {
    "handoff" => {
      let reason: String = params["reason"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .chars()
        .take(MAX_REASON_CHARS)
        .collect();
      if reason.is_empty() {
        return Err(BrowserError::Action("say what the user should do (reason)".into()));
      }
      let kind: HandoffKind =
        serde_json::from_value(params["kind"].clone()).unwrap_or(HandoffKind::Login);
      let tab = agent_tab(app)?;
      let page = page_info(&tab);
      let first = tab.sample().unwrap_or_else(|| PageSample {
        url: page["url"].as_str().unwrap_or_default().into(),
        ..Default::default()
      });
      let id = control::with(Some(app), |c| c.start_handoff(&reason, kind, &first));
      if let Some(guard) = GUARD.get() {
        guard.record(&policy::host_of(&first.url), "handoff", &reason, "handed_over");
      }
      let mut answer = page;
      answer["handoff"] = json!(id);
      Ok(answer)
    }
    "control_status" => {
      // Read the page only for the handoff being waited for (the shell may end it by itself).
      let watching = handoff.is_some_and(|id| control::with(None, |c| c.watches(id)));
      let sample = if watching { agent_tab(app)?.sample() } else { None };
      let status = control::with(Some(app), |c| c.status(handoff, sample.as_ref()));
      let mut answer = control::status_answer(&status);
      if answer["done"] == true {
        let tab = agent_tab(app)?;
        let page = page_info(&tab);
        answer["url"] = page["url"].clone();
        answer["title"] = page["title"].clone();
      }
      Ok(answer)
    }
    _ => {
      if let Some(id) = handoff {
        control::with(Some(app), |c| c.end_handoff(id));
      }
      Ok(json!({}))
    }
  }
}

/// The agent's tab, launching the browser if needed.
fn agent_tab(app: &AppHandle) -> Result<std::sync::Arc<Tab>, BrowserError> {
  let data_dir = app
    .path()
    .app_data_dir()
    .map_err(|e| BrowserError::Protocol(format!("app data folder: {e}")))?;
  Ok(app.state::<BrowserState>().ensure_tab(&data_dir)?.tab.clone())
}

/// The app's [`Guard`], created on the first tool call (it needs the app data folder).
static GUARD: OnceLock<Guard> = OnceLock::new();

/// Pending confirmations and the action log, shared by all bridge connections.
pub(crate) struct Guard {
  pending: Mutex<HashMap<String, Pending>>,
  /// Where actions are logged; `None` in tests.
  log: Option<PathBuf>,
}

/// An action waiting for the user's answer: what exactly was asked, where, and until when.
struct Pending {
  method: String,
  /// The call parameters without `confirmToken`.
  params: Value,
  url: String,
  expires: Instant,
}

impl Guard {
  pub(crate) fn new(log: Option<PathBuf>) -> Guard {
    Guard { pending: Mutex::new(HashMap::new()), log }
  }

  /// Records an action that needs confirmation and returns its one-time token.
  fn issue(&self, method: &str, params: &Value, url: &str) -> String {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    // Forget the cards nobody answered.
    pending.retain(|_, p| p.expires > now);
    pending.insert(
      token.clone(),
      Pending {
        method: method.into(),
        params: params.clone(),
        url: url.into(),
        expires: now + CONFIRM_TTL,
      },
    );
    token
  }

  /// Uses a confirmation token: true only if it was issued for this very call on this page and has
  /// not expired. A token works once, whatever the outcome.
  fn redeem(&self, token: &str, method: &str, params: &Value, url: &str) -> bool {
    let entry = self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(token);
    entry.is_some_and(|p| {
      p.method == method && p.params == *params && p.url == url && p.expires > Instant::now()
    })
  }

  /// Appends one line to the action log. Best effort: a log failure never blocks the agent.
  fn record(&self, host: &str, method: &str, element: &str, decision: &str) {
    let Some(path) = &self.log else { return };
    let line = json!({
      "time": SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
      "site": host,
      "action": method,
      "element": element,
      "decision": decision,
    });
    let written = std::fs::OpenOptions::new()
      .create(true)
      .append(true)
      .open(path)
      .and_then(|mut f| writeln!(f, "{line}"));
    if let Err(e) = written {
      log::warn!("browser action log: {e}");
    }
  }
}

/// The browser work of each method, on `tab`. Separate from [`run`] (which needs the Tauri app)
/// so it is tested on a real browser without the app.
fn run_on(
  tab: &Tab,
  client: &CdpClient,
  method: &str,
  params: &Value,
  guard: &Guard,
  show: &dyn Fn(Value),
) -> Result<Value, BrowserError> {
  match method {
    "click" | "type" | "select" | "press" | "scroll" | "wait" => {
      act(tab, method, params, guard, show)
    }
    "navigate" => {
      let address = params["url"].as_str().unwrap_or_default().trim();
      if address.is_empty() {
        return Err(BrowserError::Navigation("empty address".into()));
      }
      let url = screen::normalize_address(address);
      // A page that keeps loading (ads, trackers) is still usable: report it instead of failing.
      let still_loading = match tab.navigate(&url) {
        Ok(()) => false,
        Err(BrowserError::Cdp(CdpError::Timeout { .. })) => true,
        Err(e) => return Err(e),
      };
      let mut page = page_info(tab);
      page["stillLoading"] = json!(still_loading);
      Ok(page)
    }
    "read" => {
      let offset = params["offset"].as_u64().unwrap_or(0) as usize;
      let max_chars = (params["maxChars"].as_u64().unwrap_or(READ_DEFAULT_CHARS as u64) as usize)
        .clamp(1_000, READ_MAX_CHARS);
      let text = tab.evaluate(READ_PAGE_JS)?.as_str().unwrap_or_default().to_string();
      let mut page = page_info(tab);
      let piece = slice_chars(&text, offset, max_chars);
      page["text"] = json!(piece.text);
      page["offset"] = json!(offset);
      page["totalChars"] = json!(piece.total);
      page["nextOffset"] = json!(piece.next);
      Ok(page)
    }
    "snapshot" => {
      let snapshot = tab.snapshot()?;
      let mut page = page_info(tab);
      page["snapshot"] = json!(snapshot.text);
      Ok(page)
    }
    "tabs" => {
      let targets = client.call("Target.getTargets", json!({}), None)?;
      let tabs: Vec<Value> = targets["targetInfos"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter(|t| t["type"] == "page")
        .map(|t| {
          json!({
            "url": t["url"],
            "title": t["title"],
            "current": t["targetId"] == tab.target_id(),
          })
        })
        .collect();
      Ok(json!({ "tabs": tabs }))
    }
    other => Err(BrowserError::Protocol(format!("unknown method {other}"))),
  }
}

/// The page actions: check the safety rules (and the user's confirmation when they ask for it), do
/// the action, wait for the page to settle, and describe the outcome.
///
/// `show` receives the box of the target element just before the action ([`HIGHLIGHT_EVENT`]).
fn act(
  tab: &Tab,
  method: &str,
  params: &Value,
  guard: &Guard,
  show: &dyn Fn(Value),
) -> Result<Value, BrowserError> {
  let reference = params["ref"].as_str().unwrap_or_default();
  let text = params["text"].as_str().unwrap_or_default();
  let submit = params["submit"].as_bool().unwrap_or(false);
  let key = params["key"].as_str().unwrap_or_default();
  let action = match method {
    "click" => Action::Click,
    "type" => Action::Type { submit },
    "select" => Action::Select,
    "press" => Action::Press { key },
    "scroll" => Action::Scroll,
    _ => Action::Wait,
  };
  if matches!(action, Action::Click | Action::Type { .. } | Action::Select) && reference.is_empty()
  {
    return Err(BrowserError::Action("missing element reference (ref)".into()));
  }
  if method == "type" && text.chars().count() > MAX_TYPE_CHARS {
    return Err(BrowserError::Action(format!("text too long (max {MAX_TYPE_CHARS} characters)")));
  }

  // 1. What the action targets, and where.
  let page = page_info(tab);
  let url = page["url"].as_str().unwrap_or_default().to_string();
  let host = policy::host_of(&url);
  let target = match action {
    Action::Click | Action::Type { .. } | Action::Select => Some(tab.element_info(reference)?),
    Action::Press { .. } => tab.focused_info()?,
    Action::Scroll | Action::Wait => None,
  };
  let element = match (&action, &target) {
    (Action::Press { key }, _) => (*key).to_string(),
    (_, Some(el)) => policy::describe(el),
    _ => String::new(),
  };

  // 2. The safety rules, and the user's confirmation when they ask for it.
  match policy::decide(&action, target.as_ref(), &host) {
    Decision::Refuse(why) => {
      guard.record(&host, method, &element, "refused");
      return Err(BrowserError::Policy(why));
    }
    Decision::Confirm(why) => {
      // The token is not part of the call it confirms.
      let mut call = params.clone();
      let token = call.as_object_mut().and_then(|o| o.remove("confirmToken"));
      let confirmed = token
        .as_ref()
        .and_then(Value::as_str)
        .is_some_and(|t| guard.redeem(t, method, &call, &url));
      if !confirmed {
        guard.record(&host, method, &element, "confirmation_requested");
        let site = if host.is_empty() { String::new() } else { format!(" su {host}") };
        let mut answer = page.clone();
        answer["needsConfirmation"] = json!(true);
        answer["summary"] = json!(format!("{why}{site}"));
        answer["confirmToken"] = json!(guard.issue(method, &call, &url));
        return Ok(answer);
      }
      guard.record(&host, method, &element, "confirmed");
    }
    Decision::Allow => guard.record(&host, method, &element, "allowed"),
  }

  // 3. Show the user what the agent is about to act on, then act.
  if matches!(action, Action::Click | Action::Type { .. } | Action::Select)
    && let Ok(Rect { x, y, width, height }) = tab.box_of(reference)
  {
    show(
      json!({ "x": x, "y": y, "width": width, "height": height, "action": method, "label": element }),
    );
    std::thread::sleep(HIGHLIGHT_LEAD);
  }

  // 4. The action itself; page events are watched from before it, to see what it caused.
  let events = tab.subscribe();
  let done = match action {
    Action::Click => {
      tab.click(reference)?;
      format!("Clicked {element}")
    }
    Action::Type { submit } => {
      tab.type_text(reference, text)?;
      if submit {
        tab.press("Enter")?;
        format!("Typed into {element} and pressed Enter")
      } else {
        format!("Typed into {element}")
      }
    }
    Action::Select => {
      let chosen = tab.select_option(reference, params["option"].as_str().unwrap_or_default())?;
      format!("Selected \"{chosen}\" in {element}")
    }
    Action::Press { key } => {
      tab.press(key)?;
      format!("Pressed {key}")
    }
    Action::Scroll => {
      let down = params["direction"].as_str() != Some("up");
      tab.scroll(down)?;
      format!("Scrolled {}", if down { "down" } else { "up" })
    }
    Action::Wait => {
      let seconds = params["seconds"].as_f64().unwrap_or(2.0).clamp(0.5, 15.0);
      let timeout = Duration::from_secs_f64(seconds);
      match params["text"].as_str().filter(|t| !t.trim().is_empty()) {
        Some(wanted) if tab.wait_for_text(wanted, timeout)? => format!("\"{wanted}\" appeared"),
        Some(wanted) => format!("\"{wanted}\" did not appear within {seconds} s"),
        None => {
          std::thread::sleep(timeout);
          format!("Waited {seconds} s")
        }
      }
    }
  };

  // 5. What happened: new page, dialog, still loading.
  let Settled { navigated, dialog, still_loading } = tab.settle(&events, &url);
  let mut answer = if dialog.is_some() { page } else { page_info(tab) };
  answer["done"] = json!(done);
  answer["pageChanged"] = json!(navigated);
  answer["stillLoading"] = json!(still_loading);
  if let Some(message) = dialog {
    answer["dialog"] = json!(message);
  }
  Ok(answer)
}

/// URL and title of the tab, for every answer (the model always knows where it is).
fn page_info(tab: &Tab) -> Value {
  let page = tab.evaluate("[location.href, document.title]").unwrap_or_default();
  json!({ "url": page[0], "title": page[1] })
}

/// One piece of a long text: the characters `[offset, offset + max)`, the total length and where
/// the next piece starts (`None` at the end). Counted in characters, not bytes, so a piece never
/// splits a UTF-8 sequence.
struct Piece {
  text: String,
  total: usize,
  next: Option<usize>,
}

fn slice_chars(text: &str, offset: usize, max: usize) -> Piece {
  let total = text.chars().count();
  let piece: String = text.chars().skip(offset).take(max).collect();
  let end = offset.saturating_add(max);
  Piece { text: piece, total, next: (end < total).then_some(end) }
}

/// Page text as light Markdown, run in the page by `read`: headings (`#`), list items (`- `),
/// links as `[text](absolute url)` so the model can open them (search results), paragraphs on
/// their own lines. Hidden elements, scripts, styles and forms' internals are skipped. Iframes are
/// not entered (cross-origin frames are not reachable from the page anyway).
const READ_PAGE_JS: &str = r#"(() => {
  const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','SVG','CANVAS','IFRAME','OBJECT','SELECT','OPTION','HEAD']);
  const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TR|UL|BR)$/;
  const out = [];
  const push = (s) => out.push(s);
  const visible = (el) => !el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) { push(node.nodeValue.replace(/\s+/g, ' ')); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node;
    if (SKIP.has(el.tagName) || !visible(el)) return;
    const tag = el.tagName;
    if (tag === 'A' && el.href && !el.href.startsWith('javascript:')) {
      const text = el.innerText.replace(/\s+/g, ' ').trim();
      if (text) push(`[${text}](${el.href})`);
      return;
    }
    if (tag === 'IMG') { const alt = (el.alt || '').trim(); if (alt) push(`[image: ${alt}]`); return; }
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const label = el.getAttribute('aria-label') || el.placeholder || el.name || '';
      if (el.type !== 'hidden') push(` [field: ${label}] `);
      return;
    }
    const block = BLOCK.test(tag);
    if (block) push('\n');
    const h = /^H([1-6])$/.exec(tag);
    if (h) push('#'.repeat(Number(h[1])) + ' ');
    if (tag === 'LI') push('- ');
    for (const child of el.childNodes) walk(child);
    if (tag === 'TD' || tag === 'TH') push(' | ');
    if (block) push('\n');
  };
  if (document.body) walk(document.body);
  return out.join('')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
})()"#;

/// Endpoint of the bridge, per operating system. `Listener::bind` creates it, `accept` waits for the
/// next client and returns a blocking byte stream.
#[cfg(windows)]
mod sys {
  use std::fs::File;
  use std::os::windows::io::FromRawHandle;
  use std::path::Path;

  use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_PIPE_CONNECTED, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
  };
  use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
  };
  use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
  };

  /// In/out buffer size suggested to the system for each pipe instance.
  const BUFFER_BYTES: u32 = 64 * 1024;

  /// Named pipe server. One pipe instance is always waiting (`pending`), so a client finds the
  /// pipe ready; a new instance is created as soon as the previous one gets a client.
  pub struct Listener {
    name: Vec<u16>,
    pending: Handle,
  }

  /// A pipe handle that can move to the accept thread.
  struct Handle(HANDLE);
  // SAFETY: a pipe handle is a kernel object usable from any thread.
  unsafe impl Send for Handle {}

  impl Listener {
    /// Creates `\\.\pipe\aion-browser-<random>`. The random part makes the name unguessable and
    /// `FILE_FLAG_FIRST_PIPE_INSTANCE` fails if a process already created it.
    pub fn bind(_data_dir: &Path) -> std::io::Result<(Self, String)> {
      let path = format!(r"\\.\pipe\aion-browser-{}", uuid::Uuid::new_v4().simple());
      let name: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
      let pending = create(&name, true)?;
      Ok((Self { name, pending }, path))
    }

    /// Waits for the next client and returns its stream.
    pub fn accept(&mut self) -> std::io::Result<File> {
      // SAFETY: `pending` is a valid pipe handle owned by this listener; no OVERLAPPED (blocking).
      let ok = unsafe { ConnectNamedPipe(self.pending.0, std::ptr::null_mut()) };
      // A client that connected between creation and this call is reported as an "error".
      if ok == 0 && unsafe { GetLastError() } != ERROR_PIPE_CONNECTED {
        let e = std::io::Error::last_os_error();
        // SAFETY: closing our own handle once; replaced right after.
        unsafe { CloseHandle(self.pending.0) };
        self.pending = create(&self.name, false)?;
        return Err(e);
      }
      let next = create(&self.name, false)?;
      let connected = std::mem::replace(&mut self.pending, next);
      // SAFETY: the handle is valid and ownership moves to the File (closed on drop).
      Ok(unsafe { File::from_raw_handle(connected.0 as _) })
    }
  }

  /// Creates one instance of the pipe: duplex byte stream, local clients only.
  fn create(name: &[u16], first: bool) -> std::io::Result<Handle> {
    let open_mode = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
    // SAFETY: `name` is NUL-terminated UTF-16. Default security: full access for the owner, SYSTEM
    // and administrators, read-only for others; a read-only client cannot send a request, and a
    // request without the token is refused anyway.
    let handle = unsafe {
      CreateNamedPipeW(
        name.as_ptr(),
        open_mode,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_UNLIMITED_INSTANCES,
        BUFFER_BYTES,
        BUFFER_BYTES,
        0,
        std::ptr::null(),
      )
    };
    if handle == INVALID_HANDLE_VALUE {
      return Err(std::io::Error::last_os_error());
    }
    Ok(Handle(handle))
  }
}

#[cfg(unix)]
mod sys {
  use std::os::unix::fs::PermissionsExt;
  use std::os::unix::net::{UnixListener, UnixStream};
  use std::path::Path;

  /// Unix socket server in the app data folder, readable by the user only.
  pub struct Listener(UnixListener);

  impl Listener {
    pub fn bind(data_dir: &Path) -> std::io::Result<(Self, String)> {
      std::fs::create_dir_all(data_dir)?;
      let path = data_dir.join("browser-bridge.sock");
      // A socket left by a crashed run would make `bind` fail.
      let _ = std::fs::remove_file(&path);
      let listener = UnixListener::bind(&path)?;
      std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
      Ok((Self(listener), path.to_string_lossy().into_owned()))
    }

    pub fn accept(&mut self) -> std::io::Result<UnixStream> {
      self.0.accept().map(|(stream, _)| stream)
    }
  }
}

/// Folder of the `aion-browser` extension loaded into pi with `--extension` (see `pi.rs`), or
/// `None` when it is not available (release builds do not ship extensions yet).
pub fn extension_dir() -> Option<PathBuf> {
  if let Some(path) = std::env::var_os("AION_BROWSER_EXTENSION") {
    return Some(PathBuf::from(path));
  }
  if cfg!(debug_assertions) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../pi/extensions/aion-browser");
    return path.join("index.ts").is_file().then_some(path);
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Cursor;

  /// In-memory stream: reads the given requests, collects what the server writes.
  struct Duplex {
    input: Cursor<Vec<u8>>,
    output: Vec<u8>,
  }
  impl Read for Duplex {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
      self.input.read(buf)
    }
  }
  impl Write for Duplex {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
      self.output.extend_from_slice(buf);
      Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
      Ok(())
    }
  }

  /// Runs `serve` over the request lines and returns the answers.
  fn exchange(requests: &str) -> Vec<Value> {
    let mut stream = Duplex { input: Cursor::new(requests.as_bytes().to_vec()), output: vec![] };
    serve(&mut stream, "secret", |method, params| match method {
      "echo" => Ok(params.clone()),
      _ => Err(format!("unknown method {method}")),
    });
    String::from_utf8(stream.output)
      .unwrap()
      .lines()
      .map(|l| serde_json::from_str(l).unwrap())
      .collect()
  }

  /// A valid request gets its result with the same id; errors of the handler come back as
  /// `ok: false`, and the connection keeps serving.
  #[test]
  fn answers_requests_in_order() {
    let answers = exchange(concat!(
      r#"{"id":1,"token":"secret","method":"echo","params":{"a":1}}"#,
      "\n",
      r#"{"id":2,"token":"secret","method":"nope"}"#,
      "\n",
    ));
    assert_eq!(answers[0], json!({ "id": 1, "ok": true, "result": { "a": 1 } }));
    assert_eq!(answers[1], json!({ "id": 2, "ok": false, "error": "unknown method nope" }));
  }

  /// A wrong or missing token is refused and the connection is closed: the next request on the
  /// same connection is never served.
  #[test]
  fn refuses_wrong_token() {
    let answers = exchange(concat!(
      r#"{"id":1,"token":"guess","method":"echo"}"#,
      "\n",
      r#"{"id":2,"token":"secret","method":"echo"}"#,
      "\n",
    ));
    assert_eq!(answers, vec![json!({ "id": 1, "ok": false, "error": "unauthorized" })]);
  }

  /// Garbage is answered with an error instead of killing the connection.
  #[test]
  fn reports_bad_json() {
    let answers = exchange("not json\n");
    assert_eq!(answers[0]["ok"], false);
  }

  /// Long text is served in pieces counted in characters (accents included), with the offset of
  /// the next piece until the end.
  #[test]
  fn slices_text_by_characters() {
    let piece = slice_chars("àèìòù-abc", 2, 4);
    assert_eq!(piece.text, "ìòù-");
    assert_eq!((piece.total, piece.next), (9, Some(6)));
    let last = slice_chars("àèìòù-abc", 6, 4);
    assert_eq!((last.text.as_str(), last.next), ("abc", None));
  }

  #[test]
  fn token_comparison() {
    assert!(token_matches("abc", "abc"));
    assert!(!token_matches("abd", "abc"));
    assert!(!token_matches("ab", "abc"));
  }

  /// The real endpoint of this OS: a client connects, sends a request with the token and gets the
  /// answer; a second client is served too (a new pipe instance is ready after each accept).
  #[test]
  fn real_endpoint_round_trip() {
    // Keep the folder name short: the Unix socket lives inside it and `sockaddr_un.sun_path` is
    // only 104 bytes on macOS, whose `temp_dir()` (`/var/folders/..`) is already ~50 bytes long.
    let id = uuid::Uuid::new_v4().simple().to_string();
    let dir = std::env::temp_dir().join(format!("aion-br-{}", &id[..8]));
    let (mut listener, endpoint) = sys::Listener::bind(&dir).unwrap();
    std::thread::spawn(move || {
      for _ in 0..2 {
        let conn = listener.accept().unwrap();
        std::thread::spawn(move || serve(conn, "t", |_, p| Ok(p.clone())));
      }
    });
    for i in 0..2 {
      let mut client = connect(&endpoint);
      writeln!(client, r#"{{"id":{i},"token":"t","method":"x","params":{{"n":{i}}}}}"#).unwrap();
      let mut line = String::new();
      BufReader::new(client).read_line(&mut line).unwrap();
      let answer: Value = serde_json::from_str(&line).unwrap();
      assert_eq!(answer["result"]["n"], i);
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Real browser (ignored by default: opens an off-screen browser): the methods the agent uses
  /// on a local test site. `navigate` opens a page; `read` gives Markdown with absolute link URLs,
  /// skips hidden text and scripts, and pages long text with `nextOffset`; `snapshot` and `tabs`
  /// describe the same tab. Run with
  /// `cargo test --lib browser::bridge::tests::real_ -- --ignored --nocapture`.
  #[test]
  #[ignore]
  fn real_agent_methods_probe() {
    use crate::browser::{Browser, launcher};
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    let long = "parola ".repeat(5_000);
    let expected_chars = long.trim_end().len();
    std::thread::spawn(move || {
      for mut conn in server.incoming().flatten() {
        let mut req = [0u8; 2048];
        let n = conn.read(&mut req).unwrap_or(0);
        let body = if String::from_utf8_lossy(&req[..n]).starts_with("GET /long") {
          format!("<!doctype html><title>Lunga</title><p>{long}</p>")
        } else {
          "<!doctype html><title>Risultati</title><h1>Risultati</h1>\
           <ul><li><a href=/primo>Primo risultato</a></li><li><a href=/long>Pagina lunga</a></li></ul>\
           <p style=display:none>nascosto</p><script>var x = 'non testo'</script>\
           <form><input aria-label=Cerca><button>Vai</button></form>"
            .to_string()
        };
        let _ = write!(
          conn,
          "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
          body.len()
        );
      }
    });

    let install = launcher::find_browser().expect("no browser installed");
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let browser =
      Browser::launch(&install, profile.clone(), launcher::WindowMode::Offscreen).unwrap();
    let tab = browser.open_tab("about:blank").unwrap();
    let client = browser.client().clone();
    let guard = Guard::new(None);
    let call = |method: &str, params: Value| {
      run_on(&tab, &client, method, &params, &guard, &|_| {}).unwrap()
    };

    let opened = call("navigate", json!({ "url": format!("{base}/") }));
    assert_eq!(opened["title"], "Risultati");
    assert_eq!(opened["stillLoading"], false);

    let read = call("read", json!({}));
    let text = read["text"].as_str().unwrap();
    println!("--- read ---\n{text}\n---");
    assert!(text.contains("# Risultati"), "heading as Markdown");
    assert!(
      text.contains(&format!("- [Primo risultato]({base}/primo)")),
      "links with absolute URL"
    );
    assert!(
      !text.contains("nascosto") && !text.contains("non testo"),
      "hidden text and scripts skipped"
    );
    assert!(text.contains("[field: Cerca]"));
    assert_eq!(read["nextOffset"], Value::Null);

    let snapshot = call("snapshot", json!({}));
    println!("--- snapshot ---\n{}\n---", snapshot["snapshot"].as_str().unwrap());
    assert!(snapshot["snapshot"].as_str().unwrap().contains("link \"Primo risultato\""));

    call("navigate", json!({ "url": format!("{base}/long") }));
    let first = call("read", json!({ "maxChars": 1000 }));
    assert_eq!(first["nextOffset"], 1000);
    assert_eq!(first["totalChars"].as_u64().unwrap() as usize, expected_chars);
    let second = call("read", json!({ "offset": 1000, "maxChars": 1000 }));
    assert_eq!(second["offset"], 1000);
    assert_eq!(second["nextOffset"], 2000);

    let tabs = call("tabs", json!({}));
    println!("tabs: {}", tabs["tabs"]);
    let current: Vec<&Value> =
      tabs["tabs"].as_array().unwrap().iter().filter(|t| t["current"] == true).collect();
    assert_eq!(current.len(), 1);
    assert_eq!(current[0]["title"], "Lunga");

    browser.close();
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// Real browser (ignored by default: opens an off-screen browser): the page actions on a local
  /// test shop, with the safety rules. Covers: typing and choosing an option run directly; a
  /// password field is refused; "Elimina" and the POST order form wait for a confirmation token,
  /// which works once and only for that call; a search (GET form) and a plain link run directly and
  /// report the new page; Enter in a plain field asks; an `alert()` is reported, not hung on; a
  /// reference from the previous page is refused as stale. Run with
  /// `cargo test --lib browser::bridge::tests::real_agent_actions_probe -- --ignored --nocapture`.
  #[test]
  #[ignore]
  fn real_agent_actions_probe() {
    use crate::browser::{Browser, launcher};
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    std::thread::spawn(move || {
      for mut conn in server.incoming().flatten() {
        let mut req = [0u8; 4096];
        let n = conn.read(&mut req).unwrap_or(0);
        let head = String::from_utf8_lossy(&req[..n]).to_string();
        let body = if head.starts_with("GET /cart") {
          "<!doctype html><title>Carrello</title><h1>Carrello</h1>".to_string()
        } else if head.starts_with("GET /search") {
          let q = head.split("q=").nth(1).and_then(|r| r.split([' ', '&']).next()).unwrap_or("");
          format!("<!doctype html><title>Risultati: {q}</title><h1>Risultati</h1>")
        } else if head.starts_with("GET /login") {
          "<!doctype html><title>Accedi</title><form action=/account method=post>\
           <input name=u autocomplete=username><input name=p type=password><button>Entra</button></form>"
            .to_string()
        } else if head.starts_with("GET /otp") {
          "<!doctype html><title>Verifica</title><input autocomplete=one-time-code>".to_string()
        } else if head.starts_with("GET /account") {
          "<!doctype html><title>Il tuo account</title><h1>Ciao</h1><input type=password hidden>"
            .to_string()
        } else if head.starts_with("POST /done") {
          "<!doctype html><title>Ordine inviato</title><h1>Grazie</h1>".to_string()
        } else {
          "<!doctype html><html lang=it><title>Negozio</title><h1>Negozio</h1>\
           <form action=/search method=get role=search><input name=q aria-label='Cerca prodotti'><button>Cerca</button></form>\
           <a href=/cart>Vai al carrello</a>\
           <label>Paese <select id=paese><option>Italia</option><option>Francia</option></select></label>\
           <label>Nome <input id=nome></label>\
           <label>Password <input id=pw type=password></label>\
           <button onclick=\"document.title='eliminato'\">Elimina</button>\
           <button onclick=\"alert('ciao')\">Avvisa</button>\
           <form action=/done method=post><input type=hidden name=x value=1><button>Invia ordine</button></form>\
           <div role=dialog><div class=row><div onclick=\"document.title='giorno 17'\">17</div>\
           <div onclick=\"document.title='giorno 18'\">18</div></div>\
           <div onclick=\"document.title='bozza eliminata'\"><span>Elimina bozza</span></div></div>\
           <div style=height:3000px></div><p>fondo</p>"
            .to_string()
        };
        let _ = write!(
          conn,
          "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
          body.len()
        );
      }
    });

    let install = launcher::find_browser().expect("no browser installed");
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let browser =
      Browser::launch(&install, profile.clone(), launcher::WindowMode::Offscreen).unwrap();
    let tab = browser.open_tab("about:blank").unwrap();
    let client = browser.client().clone();
    let guard = Guard::new(None);
    let shown = Mutex::new(Vec::<Value>::new());
    let show = |target: Value| shown.lock().unwrap().push(target);
    let call = |method: &str, params: Value| run_on(&tab, &client, method, &params, &guard, &show);
    let ok = |method: &str, params: Value| {
      let answer = call(method, params).unwrap();
      println!("{method}: {answer}");
      answer
    };
    // Reference of the snapshot line naming `name`: an element line first, a plain text line only
    // when nothing else matches (labels also appear as text; calendar days only as text).
    let reference = |name: &str| -> String {
      let snapshot = ok("snapshot", json!({}))["snapshot"].as_str().unwrap().to_string();
      let matching =
        || snapshot.lines().filter(|l| l.contains(&format!("\"{name}\"")) && l.contains("[ref="));
      let line = matching()
        .find(|l| !l.trim_start().starts_with("- text "))
        .or_else(|| matching().next())
        .unwrap_or_else(|| panic!("{name} not in snapshot:\n{snapshot}"));
      line.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string()
    };
    let home = || ok("navigate", json!({ "url": format!("{base}/") }));
    let title = || tab.evaluate("document.title").unwrap();

    home();
    // Filling a form runs directly.
    let nome = reference("Nome");
    let typed = ok("type", json!({ "ref": nome, "text": "Mario Rossì" }));
    assert_eq!(typed["needsConfirmation"], Value::Null);
    assert_eq!(tab.evaluate("document.getElementById('nome').value").unwrap(), "Mario Rossì");
    let paese = reference("Paese");
    ok("select", json!({ "ref": paese, "option": "francia" }));
    assert_eq!(tab.evaluate("document.getElementById('paese').value").unwrap(), "Francia");
    let missing = call("select", json!({ "ref": paese, "option": "Spagna" })).unwrap_err();
    assert!(missing.to_string().contains("Italia | Francia"), "{missing}");

    // A calendar made of plain divs: the day is a text line with a reference, and clicking it
    // clicks its div (trenitalia.it). A dangerous label on plain text still asks first.
    let day = reference("18");
    let picked = ok("click", json!({ "ref": day }));
    assert_eq!(picked["title"], "giorno 18");
    let bozza = reference("Elimina bozza");
    assert_eq!(ok("click", json!({ "ref": bozza }))["needsConfirmation"], true);
    assert_eq!(title(), "giorno 18", "nothing happens before the confirmation");
    home();

    // The label text of a field leads to the field (as a click on a label does).
    let nome_label = snap_text_ref(&tab, &client, &guard, "Nome");
    ok("type", json!({ "ref": nome_label, "text": "Luigi" }));
    assert_eq!(tab.evaluate("document.getElementById('nome').value").unwrap(), "Luigi");

    // Passwords are never typed.
    let pw = reference("Password");
    let refused = call("type", json!({ "ref": pw, "text": "x" })).unwrap_err();
    assert!(matches!(refused, BrowserError::Policy(_)), "{refused}");

    // Deleting waits for the user's confirmation; the token works once and only for this call.
    let elimina = reference("Elimina");
    let asked = ok("click", json!({ "ref": elimina }));
    assert_eq!(asked["needsConfirmation"], true);
    assert!(asked["summary"].as_str().unwrap().contains("«Elimina»"));
    assert_eq!(title(), "Negozio", "nothing happens before the confirmation");
    let token = asked["confirmToken"].as_str().unwrap().to_string();
    let wrong = ok("click", json!({ "ref": nome, "confirmToken": token }));
    assert_eq!(wrong["needsConfirmation"], Value::Null, "Nome needs no confirmation at all");
    let asked = ok("click", json!({ "ref": elimina }));
    let token = asked["confirmToken"].as_str().unwrap().to_string();
    let done = ok("click", json!({ "ref": elimina, "confirmToken": token }));
    assert_eq!(done["done"], "Clicked «Elimina»");
    // The panel was shown the button's box before the click (an outline on the agent screen).
    let outline = shown.lock().unwrap().last().cloned().unwrap();
    assert_eq!(
      (outline["action"].clone(), outline["label"].clone()),
      (json!("click"), json!("«Elimina»"))
    );
    assert!(
      outline["width"].as_f64().unwrap() > 10.0 && outline["height"].as_f64().unwrap() > 5.0,
      "{outline}"
    );
    assert_eq!(title(), "eliminato");
    let again = ok("click", json!({ "ref": elimina, "confirmToken": token }));
    assert_eq!(again["needsConfirmation"], true, "a token works once");

    // Enter in a plain field may send something: it asks.
    tab.evaluate("document.getElementById('nome').focus(), 1").unwrap();
    assert_eq!(ok("press", json!({ "key": "Enter" }))["needsConfirmation"], true);
    // Tab and scrolling run directly.
    ok("press", json!({ "key": "Tab" }));
    ok("scroll", json!({ "direction": "down" }));
    assert!(tab.evaluate("scrollY").unwrap().as_f64().unwrap() > 100.0);

    // An alert opened by a click is reported (the user answers it in the panel).
    let avvisa = reference("Avvisa");
    let alerted = ok("click", json!({ "ref": avvisa }));
    assert_eq!(alerted["dialog"], "ciao");
    tab.handle_dialog(true, None).unwrap();

    // A search (GET form) runs directly and lands on the results page.
    let cerca = reference("Cerca prodotti");
    let searched = ok("type", json!({ "ref": cerca, "text": "scarpe", "submit": true }));
    assert_eq!(searched["needsConfirmation"], Value::Null);
    assert_eq!(searched["pageChanged"], true);
    assert_eq!(searched["title"], "Risultati: scarpe");
    // A reference of the previous page is stale.
    let stale = call("click", json!({ "ref": cerca })).unwrap_err();
    assert!(matches!(stale, BrowserError::UnknownRef(_)), "{stale}");

    // A plain link runs directly.
    home();
    let link = reference("Vai al carrello");
    let moved = ok("click", json!({ "ref": link }));
    assert_eq!(
      (moved["pageChanged"].clone(), moved["title"].clone()),
      (json!(true), json!("Carrello"))
    );

    // The POST order form asks, then goes through once allowed.
    home();
    let invia = reference("Invia ordine");
    let asked = ok("click", json!({ "ref": invia }));
    assert_eq!(asked["needsConfirmation"], true);
    let token = asked["confirmToken"].as_str().unwrap().to_string();
    let sent = ok("click", json!({ "ref": invia, "confirmToken": token }));
    assert_eq!(sent["title"], "Ordine inviato");

    // Waiting for text.
    let waited = ok("wait", json!({ "text": "grazie", "seconds": 2 }));
    assert_eq!(waited["done"], "\"grazie\" appeared");

    // What the handoff watches: a sign-in form, a 2FA field, then the account page (a hidden
    // password field does not count).
    for (path, password, otp) in
      [("/login", true, false), ("/otp", false, true), ("/account", false, false)]
    {
      home();
      ok("navigate", json!({ "url": format!("{base}{path}") }));
      let sample = tab.sample().expect("page sample");
      assert_eq!(
        (sample.password, sample.otp, sample.loading),
        (password, otp, false),
        "{path}: {sample:?}"
      );
    }
    let mut control = crate::browser::control::Control::default();
    ok("navigate", json!({ "url": format!("{base}/login") }));
    let id = control.start_handoff("Accedi", HandoffKind::Login, &tab.sample().unwrap());
    ok("navigate", json!({ "url": format!("{base}/account") }));
    let ended = (0..5).map(|_| control.status(Some(id), tab.sample().as_ref())).last().unwrap();
    assert_eq!(
      ended,
      crate::browser::control::Status::Done(crate::browser::control::Outcome::Detected)
    );

    browser.close();
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// Reference of the plain text line `name` in a fresh snapshot (probe helper).
  fn snap_text_ref(tab: &Tab, client: &CdpClient, guard: &Guard, name: &str) -> String {
    let answer = run_on(tab, client, "snapshot", &json!({}), guard, &|_| {}).unwrap();
    let snapshot = answer["snapshot"].as_str().unwrap();
    let line = snapshot
      .lines()
      .find(|l| l.trim_start().starts_with(&format!("- text \"{name}\" [ref=")))
      .unwrap_or_else(|| panic!("text {name} not in snapshot:\n{snapshot}"));
    line.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string()
  }

  #[cfg(windows)]
  fn connect(endpoint: &str) -> std::fs::File {
    std::fs::OpenOptions::new().read(true).write(true).open(endpoint).unwrap()
  }

  #[cfg(unix)]
  fn connect(endpoint: &str) -> std::os::unix::net::UnixStream {
    std::os::unix::net::UnixStream::connect(endpoint).unwrap()
  }
}
