//! Minimal Chrome DevTools Protocol client over the `--remote-debugging-pipe` transport.
//!
//! Wire format: each message is one JSON object followed by a NUL byte, in both directions (we
//! write to the browser's fd 3, we read its fd 4; see [`super::launcher`]). Commands carry an
//! `id`, the browser answers with the same `id` and either `result` or `error`; messages without
//! `id` are events. Page-level commands go to a "flattened" session: `Target.attachToTarget` with
//! `flatten: true` returns a `sessionId`, which is then added to commands and appears on events.
//!
//! Why our own client and not `chromiumoxide`: that crate speaks CDP over WebSocket only (it needs
//! a `--remote-debugging-port`, which the project rules out), drags in an async runtime choice and
//! ~200k lines of generated protocol types, while the shell needs a dozen methods. This client is
//! transport-agnostic (any `Read`/`Write` pair), blocking and thread-safe: one reader thread
//! dispatches responses to the waiting caller and events to subscribers.
//!
//! Used by [`super::Browser`] and [`super::tab`]. Raw CDP is never exposed to the model.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::stop::{self, STOP_POLL, StopCheck};

/// Default time a command may take before [`CdpError::Timeout`]. Generous because navigation and
/// full accessibility trees of heavy pages can take seconds.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);

/// Errors of a CDP call.
#[derive(Debug, Clone, PartialEq)]
pub enum CdpError {
  /// The browser answered with a protocol error (unknown method, bad params, node gone, ...).
  Protocol { code: i64, message: String },
  /// No answer in time. The late answer, if any, is dropped.
  Timeout { method: String },
  /// The pipe is closed: the browser exited or crashed.
  Closed,
  /// Writing to the pipe failed.
  Io(String),
  /// The user stopped the chat during the wait. The late answer, if any, is dropped.
  Stopped,
}

impl std::fmt::Display for CdpError {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    match self {
      CdpError::Protocol { code, message } => write!(f, "CDP error {code}: {message}"),
      CdpError::Timeout { method } => write!(f, "CDP timeout waiting for {method}"),
      CdpError::Closed => write!(f, "browser connection closed"),
      CdpError::Io(e) => write!(f, "CDP write failed: {e}"),
      CdpError::Stopped => write!(f, "{}", stop::STOPPED),
    }
  }
}

impl std::error::Error for CdpError {}

/// A CDP event (message without `id`).
#[derive(Debug, Clone, PartialEq)]
pub struct CdpEvent {
  pub method: String,
  pub params: Value,
  /// Flattened session the event belongs to; `None` for browser-level events.
  pub session_id: Option<String>,
}

type Reply = Result<Value, CdpError>;

/// State shared between callers and the reader thread.
struct Shared {
  writer: Mutex<Box<dyn Write + Send>>,
  next_id: AtomicU64,
  /// Callers waiting for a response, by command id.
  pending: Mutex<HashMap<u64, Sender<Reply>>>,
  /// Event subscribers; dropped receivers are pruned on the next event.
  subscribers: Mutex<Vec<Sender<CdpEvent>>>,
  /// Set by the reader thread when the pipe closes; later calls fail fast with `Closed`.
  closed: Mutex<bool>,
  /// Parameters of `Emulation.setUserAgentOverride` every page session of this browser gets when
  /// it is attached (`Tab::attach`): set for headless browsers, see `Browser::launch`.
  user_agent: Mutex<Option<Value>>,
  /// True when page sessions must intercept the file chooser (`Tab::attach`): set for browsers
  /// without a visible window, which cannot show Chrome's own picker (see `files.rs`).
  intercept_file_chooser: Mutex<bool>,
}

/// Cloneable handle to one browser connection.
#[derive(Clone)]
pub struct CdpClient {
  shared: Arc<Shared>,
}

impl CdpClient {
  /// Wraps a connected transport and starts the reader thread. `reader` is the browser's output
  /// (fd 4), `writer` its input (fd 3). The thread ends when the browser closes its end.
  pub fn new(reader: impl Read + Send + 'static, writer: impl Write + Send + 'static) -> Self {
    let shared = Arc::new(Shared {
      writer: Mutex::new(Box::new(writer)),
      next_id: AtomicU64::new(1),
      pending: Mutex::new(HashMap::new()),
      subscribers: Mutex::new(Vec::new()),
      closed: Mutex::new(false),
      user_agent: Mutex::new(None),
      intercept_file_chooser: Mutex::new(false),
    });
    let for_thread = shared.clone();
    thread::Builder::new()
      .name("cdp-reader".into())
      .spawn(move || read_loop(reader, &for_thread))
      .expect("failed to spawn the CDP reader thread");
    CdpClient { shared }
  }

  /// Sends `method` with `params` (to `session_id` if given) and waits up to `timeout` for the
  /// result. Blocking: call from a worker thread, never from the UI thread.
  pub fn call_with_timeout(
    &self,
    method: &str,
    params: Value,
    session_id: Option<&str>,
    timeout: Duration,
  ) -> Result<Value, CdpError> {
    self.call_unless_stopped(method, params, session_id, timeout, &stop::never)
  }

  /// [`Self::call_with_timeout`] that also gives up, with [`CdpError::Stopped`], when the chat is
  /// stopped. For commands the browser may answer late: `Page.navigate` answers only when the site
  /// does. The command is not taken back: the caller undoes it if needed.
  pub fn call_unless_stopped(
    &self,
    method: &str,
    params: Value,
    session_id: Option<&str>,
    timeout: Duration,
    stopped: StopCheck,
  ) -> Result<Value, CdpError> {
    if *lock(&self.shared.closed) {
      return Err(CdpError::Closed);
    }
    let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    lock(&self.shared.pending).insert(id, tx);
    if let Err(e) = self.write(id, method, params, session_id) {
      lock(&self.shared.pending).remove(&id);
      return Err(e);
    }

    let outcome = recv_unless_stopped(&rx, Instant::now() + timeout, method, stopped);
    if outcome.is_err() {
      // Nobody waits for the answer any more.
      lock(&self.shared.pending).remove(&id);
    }
    outcome?
  }

  /// Sends a command without waiting for its answer (the reply is dropped by the reader thread,
  /// as no caller is registered for its id). Order is preserved: messages leave in call order.
  ///
  /// For user input and frame acks: waiting there would freeze the agent screen whenever the page
  /// blocks, e.g. a click that opens `alert()` gets no answer until the dialog is closed.
  pub fn notify(
    &self,
    method: &str,
    params: Value,
    session_id: Option<&str>,
  ) -> Result<(), CdpError> {
    if *lock(&self.shared.closed) {
      return Err(CdpError::Closed);
    }
    let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
    self.write(id, method, params, session_id)
  }

  /// Serializes one command and writes it, NUL-terminated, under the writer lock.
  fn write(
    &self,
    id: u64,
    method: &str,
    params: Value,
    session_id: Option<&str>,
  ) -> Result<(), CdpError> {
    let mut message = json!({ "id": id, "method": method, "params": params });
    if let Some(session_id) = session_id {
      message["sessionId"] = Value::String(session_id.to_string());
    }
    let mut bytes = serde_json::to_vec(&message).expect("serializing a JSON value cannot fail");
    bytes.push(0);
    let mut writer = lock(&self.shared.writer);
    writer.write_all(&bytes).and_then(|()| writer.flush()).map_err(|e| CdpError::Io(e.to_string()))
  }

  /// [`Self::call_with_timeout`] with [`DEFAULT_TIMEOUT`].
  pub fn call(
    &self,
    method: &str,
    params: Value,
    session_id: Option<&str>,
  ) -> Result<Value, CdpError> {
    self.call_with_timeout(method, params, session_id, DEFAULT_TIMEOUT)
  }

  /// Subscribes to every event received from now on. Filtering is up to the caller (see
  /// [`wait_for_event`]); drop the receiver to unsubscribe.
  pub fn subscribe(&self) -> Receiver<CdpEvent> {
    let (tx, rx) = mpsc::channel();
    lock(&self.shared.subscribers).push(tx);
    rx
  }

  /// True once the browser side of the pipe has closed.
  pub fn is_closed(&self) -> bool {
    *lock(&self.shared.closed)
  }

  /// Sets the user agent override applied to every page session attached from now on.
  pub fn set_user_agent_override(&self, params: Value) {
    *lock(&self.shared.user_agent) = Some(params);
  }

  /// Makes page sessions attached from now on intercept the file chooser (see `files.rs`).
  pub fn set_intercept_file_chooser(&self, on: bool) {
    *lock(&self.shared.intercept_file_chooser) = on;
  }

  /// True when page sessions intercept the file chooser.
  pub fn intercepts_file_chooser(&self) -> bool {
    *lock(&self.shared.intercept_file_chooser)
  }

  /// The user agent override of this browser, if any (see [`CdpClient::set_user_agent_override`]).
  pub fn user_agent_override(&self) -> Option<Value> {
    lock(&self.shared.user_agent).clone()
  }
}

/// Receives one message before `deadline`, looking at `stopped` every [`STOP_POLL`]. `what` names the
/// wait in the timeout error. `Closed` when the reader thread dropped the sender: the pipe closed.
fn recv_unless_stopped<T>(
  rx: &Receiver<T>,
  deadline: Instant,
  what: &str,
  stopped: StopCheck,
) -> Result<T, CdpError> {
  loop {
    let left = deadline.saturating_duration_since(Instant::now());
    match rx.recv_timeout(left.min(STOP_POLL)) {
      Ok(message) => return Ok(message),
      Err(RecvTimeoutError::Disconnected) => return Err(CdpError::Closed),
      Err(RecvTimeoutError::Timeout) if stopped() => return Err(CdpError::Stopped),
      Err(RecvTimeoutError::Timeout) if left <= STOP_POLL => {
        return Err(CdpError::Timeout { method: what.to_string() });
      }
      Err(RecvTimeoutError::Timeout) => {}
    }
  }
}

/// Waits on `events` for the first event matching `pred`, discarding the others, until `timeout` or
/// until the chat is stopped ([`CdpError::Stopped`]).
/// Subscribe *before* sending the command that triggers the event, or it may be missed.
pub fn wait_for_event(
  events: &Receiver<CdpEvent>,
  timeout: Duration,
  stopped: StopCheck,
  mut pred: impl FnMut(&CdpEvent) -> bool,
) -> Result<CdpEvent, CdpError> {
  let deadline = Instant::now() + timeout;
  loop {
    let event = recv_unless_stopped(events, deadline, "event", stopped)?;
    if pred(&event) {
      return Ok(event);
    }
    // A page that keeps sending other events must not hide a Stop.
    if stopped() {
      return Err(CdpError::Stopped);
    }
  }
}

/// Locks a mutex, recovering from poisoning: the protected maps stay consistent even if a holder
/// panicked, and a panicking caller must not take the whole browser connection down.
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Reader thread: splits the stream on NUL, routes responses and events, and on EOF fails every
/// pending call with `Closed`.
fn read_loop(reader: impl Read, shared: &Shared) {
  let mut reader = BufReader::with_capacity(64 * 1024, reader);
  let mut buf = Vec::new();
  loop {
    buf.clear();
    match reader.read_until(0, &mut buf) {
      Ok(0) | Err(_) => break,
      Ok(_) => {}
    }
    if buf.last() == Some(&0) {
      buf.pop();
    }
    match serde_json::from_slice::<Value>(&buf) {
      Ok(message) => dispatch(message, shared),
      // A malformed message is a browser bug: log it and keep the connection.
      Err(e) => log::warn!("CDP: unparsable message ({e}), {} bytes", buf.len()),
    }
  }
  *lock(&shared.closed) = true;
  // Dropping the senders wakes every waiting caller with `Disconnected` → `Closed`.
  lock(&shared.pending).clear();
  lock(&shared.subscribers).clear();
}

/// Routes one parsed message to the waiting caller (by `id`) or to the event subscribers.
fn dispatch(mut message: Value, shared: &Shared) {
  if let Some(id) = message.get("id").and_then(Value::as_u64) {
    let Some(tx) = lock(&shared.pending).remove(&id) else {
      return; // Caller already timed out.
    };
    let reply = match message.get_mut("error") {
      Some(err) => Err(CdpError::Protocol {
        code: err.get("code").and_then(Value::as_i64).unwrap_or(0),
        message: err.get("message").and_then(Value::as_str).unwrap_or_default().to_string(),
      }),
      None => Ok(message.get_mut("result").map(Value::take).unwrap_or(Value::Null)),
    };
    let _ = tx.send(reply);
    return;
  }
  let Some(method) = message.get("method").and_then(Value::as_str) else {
    return;
  };
  let event = CdpEvent {
    method: method.to_string(),
    params: message.get_mut("params").map(Value::take).unwrap_or(Value::Null),
    session_id: message.get("sessionId").and_then(Value::as_str).map(str::to_string),
  };
  lock(&shared.subscribers).retain(|tx| tx.send(event.clone()).is_ok());
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;

  /// In-memory pipe used to stand in for the browser in tests: bytes written to one end can be
  /// read from the other; dropping the writer gives EOF.
  pub(crate) fn mem_pipe() -> (PipeWriter, PipeReader) {
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    (PipeWriter(tx), PipeReader { rx, buf: Vec::new(), pos: 0 })
  }

  pub(crate) struct PipeWriter(Sender<Vec<u8>>);
  impl Write for PipeWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
      self.0.send(data.to_vec()).map_err(|_| std::io::ErrorKind::BrokenPipe)?;
      Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
      Ok(())
    }
  }

  pub(crate) struct PipeReader {
    rx: Receiver<Vec<u8>>,
    buf: Vec<u8>,
    pos: usize,
  }
  impl Read for PipeReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
      if self.pos == self.buf.len() {
        match self.rx.recv() {
          Ok(chunk) => {
            self.buf = chunk;
            self.pos = 0;
          }
          Err(_) => return Ok(0),
        }
      }
      let n = out.len().min(self.buf.len() - self.pos);
      out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
      self.pos += n;
      Ok(n)
    }
  }

  /// Starts a fake browser thread running `handler` for every command it receives; the handler
  /// returns the raw messages (already NUL-free JSON) to write back.
  pub(crate) fn fake_browser(handler: impl Fn(&Value) -> Vec<Value> + Send + 'static) -> CdpClient {
    let (to_browser_w, to_browser_r) = mem_pipe();
    let (from_browser_w, from_browser_r) = mem_pipe();
    thread::spawn(move || {
      let mut reader = BufReader::new(to_browser_r);
      let mut out = from_browser_w;
      let mut buf = Vec::new();
      while reader.read_until(0, &mut buf).unwrap_or(0) > 0 {
        buf.pop();
        let cmd: Value = serde_json::from_slice(&buf).unwrap();
        buf.clear();
        for reply in handler(&cmd) {
          let mut bytes = serde_json::to_vec(&reply).unwrap();
          bytes.push(0);
          // Split each message in two writes to exercise reassembly across reads.
          let (a, b) = bytes.split_at(bytes.len() / 2);
          out.write_all(a).unwrap();
          out.write_all(b).unwrap();
        }
      }
    });
    CdpClient::new(from_browser_r, to_browser_w)
  }

  /// Responses are matched to the right caller by id, including the session id round-trip.
  #[test]
  fn correlates_responses_by_id() {
    let client = fake_browser(|cmd| {
      vec![json!({
        "id": cmd["id"],
        "result": { "echo": cmd["method"], "session": cmd.get("sessionId") }
      })]
    });
    let r = client.call("Browser.getVersion", json!({}), None).unwrap();
    assert_eq!(r["echo"], "Browser.getVersion");
    let r = client.call("Page.enable", json!({}), Some("S1")).unwrap();
    assert_eq!(r["session"], "S1");
  }

  /// Protocol errors become `CdpError::Protocol`; events emitted before the answer reach
  /// subscribers with their session id.
  #[test]
  fn errors_and_events() {
    let client = fake_browser(|cmd| {
      vec![
        json!({ "method": "Page.loadEventFired", "params": { "t": 1 }, "sessionId": "S1" }),
        json!({ "id": cmd["id"], "error": { "code": -32601, "message": "not found" } }),
      ]
    });
    let events = client.subscribe();
    let err = client.call("Nope.nope", json!({}), None).unwrap_err();
    assert_eq!(err, CdpError::Protocol { code: -32601, message: "not found".into() });
    let ev = wait_for_event(&events, Duration::from_secs(1), &stop::never, |e| {
      e.method == "Page.loadEventFired"
    })
    .unwrap();
    assert_eq!(ev.session_id.as_deref(), Some("S1"));
  }

  /// A command without an answer times out instead of hanging.
  #[test]
  fn times_out() {
    let client = fake_browser(|_| vec![]);
    let err = client
      .call_with_timeout("Page.navigate", json!({}), None, Duration::from_millis(100))
      .unwrap_err();
    assert_eq!(err, CdpError::Timeout { method: "Page.navigate".into() });
  }

  /// Scenario: the user presses Stop while the site has not answered yet, or while the page loads
  /// and keeps sending events: both waits end within a moment instead of at their timeout.
  #[test]
  fn stop_ends_the_waits() {
    let long = Duration::from_secs(30);
    let start = Instant::now();
    let stopped = || start.elapsed() >= Duration::from_millis(100);
    let client = fake_browser(|_| vec![]);
    let call = client.call_unless_stopped("Page.navigate", json!({}), None, long, &stopped);
    assert_eq!(call.unwrap_err(), CdpError::Stopped);

    let (tx, events) = mpsc::channel();
    thread::spawn(move || {
      let noise =
        CdpEvent { method: "Network.dataReceived".into(), params: json!({}), session_id: None };
      while tx.send(noise.clone()).is_ok() {
        thread::sleep(Duration::from_millis(5));
      }
    });
    let event = wait_for_event(&events, long, &stopped, |e| e.method == "Page.loadEventFired");
    assert_eq!(event.unwrap_err(), CdpError::Stopped);
    assert!(start.elapsed() < Duration::from_secs(5));
  }

  /// When the browser goes away, waiting and later calls fail with `Closed`.
  #[test]
  fn closed_pipe() {
    let (to_browser_w, _to_browser_r_dropped) = mem_pipe();
    let (from_browser_w, from_browser_r) = mem_pipe();
    let client = CdpClient::new(from_browser_r, to_browser_w);
    drop(from_browser_w); // browser exits: EOF on our reader
    let deadline = Instant::now() + Duration::from_secs(1);
    while !client.is_closed() && Instant::now() < deadline {
      thread::sleep(Duration::from_millis(10));
    }
    assert!(client.is_closed());
    assert_eq!(client.call("Browser.getVersion", json!({}), None).unwrap_err(), CdpError::Closed);
  }
}
