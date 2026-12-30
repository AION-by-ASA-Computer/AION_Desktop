//! Agent screen: the browser tab streamed inside the AION window, with shared input.
//!
//! Phase 2 of `docs/piano-browser-integrato.md` ("Schermo dell'agente"). The browser window lives
//! off screen (never minimized, so it keeps painting); the shell streams its tab to the UI with
//! `Page.startScreencast` and replays the user's mouse and keyboard with `Input.dispatch*`:
//!
//! ```text
//! browser (off screen) --Page.screencastFrame (JPEG, base64)--> Screencast thread
//!     --latest frame--> FrameSlot <--browser_frame (pulled, raw bytes)-- <canvas> (BrowserPanel.tsx)
//! <canvas> events --browser_input--> input queue thread --Input.dispatchMouseEvent/KeyEvent--> tab
//! ```
//!
//! Design choices:
//! - **Viewport = panel size.** `Emulation.setDeviceMetricsOverride` sets the page viewport to the
//!   CSS size of the panel and the device scale factor to the screen's, so frames map 1:1 onto
//!   the canvas (crisp on HiDPI) and mouse coordinates need no conversion. Pages lay out for the
//!   panel width, like a narrow browser window.
//! - **Binary frames.** JPEG bytes go to the WebView as raw IPC bodies, not base64 inside JSON,
//!   behind a header with a sequence number and the CSS size the frame shows ([`frame_message`],
//!   [`FrameSlot::next`]), so the panel can letterbox a frame of another size (during a resize)
//!   instead of stretching it.
//! - **Frames are pulled, latest wins.** Frames are not pushed through a `tauri::ipc::Channel`:
//!   a channel delivers strictly in order and fetches every body over 1 KB with a separate request
//!   whose failure is only logged, so one lost frame stalled every later one forever (the frozen
//!   screen seen on real sites), and pushing 60 frames/s never waited for a busy WebView. Instead
//!   the shell keeps only the newest frame ([`FrameSlot`]) and the panel asks for the next one
//!   when it has drawn the previous: a failed request is simply asked again, and a slow WebView
//!   skips frames instead of queueing them. Chrome's frames are acknowledged on arrival.
//! - **Ordered input with a short wait.** Input events go through one queue and one thread, so a
//!   press can never overtake its release. Each event waits for Chrome's answer (sent unawaited,
//!   back to back, Chrome dropped link activations: measured), but only for [`INPUT_TIMEOUT`]: a
//!   click that opens `alert()` gets no answer until the dialog is closed, and waiting the default
//!   30 s per event used to freeze the screen.
//! - **Dialogs.** A JavaScript dialog is part of the state sent to the UI, which shows its own card
//!   and answers with `browser_dialog`; until then the page is blocked (Chrome's own dialog is
//!   drawn in the off-screen window and never appears in the stream).
//! - **One stream, the shown tab.** Only the tab on screen is streamed, whatever the number of tabs and
//!   chats. Which one it is, its address, dialogs and crashes come from `session.rs`, which follows
//!   every tab also when no panel is open; the stream thread notices a change and moves.
//! - **Frames of the wrong size are repaired.** When the tab in front of ours closes, Chrome shows ours
//!   again at the size of its hidden window: the page keeps the panel's layout, but every frame is a
//!   1280x713 picture with the page in a corner. Only sending the same viewport again helps, and only
//!   after the switch, which Chrome does not announce: so the frames themselves are watched ([`SizeGuard`]).
//!
//! File choosers and downloads are handled for the whole browser by `files.rs`. Not covered yet
//! (plan 2.6-2.8): IME composition, native `<select>` popups opened by the user, the cursor shape.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::BrowserError;
use super::cdp::{CdpClient, CdpEvent};
use super::session::{ScreenState, Session, Tabs};
use super::tab::Tab;

/// JPEG quality of the stream: 80 is visually clean for text at ~10-40 KB per frame (spike: q70
/// gave ~11 KB on a simple page at 51-55 fps).
const JPEG_QUALITY: u32 = 80;

/// How long one input event may wait for Chrome's answer before the queue moves on. Normal events
/// are answered in milliseconds; only a page blocked by a dialog (or hung) takes longer.
const INPUT_TIMEOUT: Duration = Duration::from_secs(2);

/// How often the stream looks at which tab is shown and at its state while the page paints nothing.
const STATE_POLL: Duration = Duration::from_millis(50);

/// Shortest time between two repairs of the frame size: frames already on their way still have the old one.
const REPAIR_PAUSE: Duration = Duration::from_millis(300);

/// Repairs in a row that did not help before giving up: a letterboxed page is better than an endless loop.
const MAX_REPAIRS: u32 = 5;

/// Size of the streamed viewport, in CSS pixels, plus the device scale factor of the screen.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Viewport {
  pub width: u32,
  pub height: u32,
  /// `window.devicePixelRatio` of the WebView (1.0, 1.25, 1.5, 2.0 ...).
  pub scale: f64,
}

impl Viewport {
  /// Clamps to sane bounds: a collapsed panel must not produce a 0x0 viewport (CDP rejects it),
  /// and a huge one would only waste bandwidth.
  pub fn clamped(self) -> Viewport {
    Viewport {
      width: self.width.clamp(200, 3840),
      height: self.height.clamp(150, 2160),
      scale: if self.scale.is_finite() { self.scale.clamp(0.5, 4.0) } else { 1.0 },
    }
  }
}

/// Events pushed to the UI next to the frames (JSON channel).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ScreenEvent {
  /// The shown tab, or something the panel says about it, changed: address, title, loading, a
  /// JavaScript dialog that blocks the page until `browser_dialog` answers it, a crash.
  State(ScreenState),
  /// The last tab or the browser went away; the UI offers to restart.
  Closed,
}

/// One user input event from the panel. Only these shapes are accepted: the UI can never send
/// arbitrary CDP commands through `browser_input`.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InputEvent {
  #[serde(rename_all = "camelCase")]
  Mouse {
    /// `mousePressed`, `mouseReleased`, `mouseMoved` or `mouseWheel`.
    #[serde(rename = "type")]
    event_type: String,
    /// CSS pixels in the viewport (the canvas is the viewport, see module docs).
    x: f64,
    y: f64,
    /// `none`, `left`, `middle`, `right`, `back`, `forward`.
    #[serde(default)]
    button: Option<String>,
    /// DOM `buttons` bitmask (same encoding in CDP).
    #[serde(default)]
    buttons: i64,
    #[serde(default)]
    click_count: i64,
    #[serde(default)]
    delta_x: f64,
    #[serde(default)]
    delta_y: f64,
    /// CDP bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8.
    #[serde(default)]
    modifiers: i64,
  },
  #[serde(rename_all = "camelCase")]
  Key {
    /// `keyDown`, `rawKeyDown`, `keyUp` or `char`.
    #[serde(rename = "type")]
    event_type: String,
    key: String,
    code: String,
    /// Text inserted by the key (printable keys, `\r` for Enter); absent for control keys.
    #[serde(default)]
    text: Option<String>,
    /// Windows virtual key code (DOM `keyCode`), needed for Enter, Backspace, arrows ...
    #[serde(default)]
    key_code: Option<i64>,
    #[serde(default)]
    modifiers: i64,
    /// Editing commands run with the key (`copy`, `paste`, `selectAll`, `undo` ...): the reliable
    /// way to make clipboard shortcuts work through CDP on every platform.
    #[serde(default)]
    commands: Vec<String>,
  },
}

const MOUSE_TYPES: &[&str] = &["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"];
const KEY_TYPES: &[&str] = &["keyDown", "rawKeyDown", "keyUp", "char"];
const MOUSE_BUTTONS: &[&str] = &["none", "left", "middle", "right", "back", "forward"];
/// Editing commands a key may trigger; anything else is dropped.
const EDIT_COMMANDS: &[&str] = &["copy", "cut", "paste", "selectAll", "undo", "redo"];

impl InputEvent {
  /// Validates the event and turns it into the CDP method and params to send, or `None` when it is
  /// malformed (unknown type or button): such events are dropped silently.
  pub fn to_cdp(&self) -> Option<(&'static str, Value)> {
    match self {
      InputEvent::Mouse {
        event_type,
        x,
        y,
        button,
        buttons,
        click_count,
        delta_x,
        delta_y,
        modifiers,
      } => {
        if !MOUSE_TYPES.contains(&event_type.as_str()) || !x.is_finite() || !y.is_finite() {
          return None;
        }
        let button = button.as_deref().unwrap_or("none");
        if !MOUSE_BUTTONS.contains(&button) {
          return None;
        }
        let mut params = json!({
          "type": event_type,
          "x": x,
          "y": y,
          "button": button,
          "buttons": buttons,
          "clickCount": click_count,
          "modifiers": modifiers,
        });
        if event_type == "mouseWheel" {
          params["deltaX"] = json!(delta_x);
          params["deltaY"] = json!(delta_y);
        }
        Some(("Input.dispatchMouseEvent", params))
      }
      InputEvent::Key { event_type, key, code, text, key_code, modifiers, commands } => {
        if !KEY_TYPES.contains(&event_type.as_str()) {
          return None;
        }
        let mut params = json!({
          "type": event_type,
          "key": key,
          "code": code,
          "modifiers": modifiers,
        });
        if let Some(text) = text {
          params["text"] = json!(text);
          params["unmodifiedText"] = json!(text);
        }
        if let Some(code) = key_code {
          params["windowsVirtualKeyCode"] = json!(code);
          params["nativeVirtualKeyCode"] = json!(code);
        }
        let commands: Vec<&String> =
          commands.iter().filter(|c| EDIT_COMMANDS.contains(&c.as_str())).collect();
        if !commands.is_empty() {
          params["commands"] = json!(commands);
        }
        Some(("Input.dispatchKeyEvent", params))
      }
    }
  }
}

/// Turns what the user typed in the address bar into a URL: full URLs pass through, things that
/// look like a host get `https://`, anything else becomes a web search.
pub fn normalize_address(input: &str) -> String {
  let input = input.trim();
  let lower = input.to_ascii_lowercase();
  if ["http://", "https://", "about:", "data:", "file:"].iter().any(|p| lower.starts_with(p)) {
    return input.to_string();
  }
  let looks_like_host = !input.contains(char::is_whitespace)
    && (input.contains('.') || lower.starts_with("localhost"))
    && !input.starts_with('.');
  if looks_like_host {
    return format!("https://{input}");
  }
  let query: String = input
    .bytes()
    .map(|b| match b {
      b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
        (b as char).to_string()
      }
      b' ' => "+".to_string(),
      _ => format!("%{b:02X}"),
    })
    .collect();
  format!("https://www.google.com/search?q={query}")
}

/// Parameters of `Emulation.setDeviceMetricsOverride` for `viewport`.
fn viewport_params(viewport: Viewport) -> Value {
  json!({
    "width": viewport.width,
    "height": viewport.height,
    "deviceScaleFactor": viewport.scale,
    "mobile": false,
  })
}

/// Parameters of `Page.startScreencast`: frames at the device-pixel size of `viewport`.
fn screencast_params(viewport: Viewport) -> Value {
  json!({
    "format": "jpeg",
    "quality": JPEG_QUALITY,
    "maxWidth": (f64::from(viewport.width) * viewport.scale).round(),
    "maxHeight": (f64::from(viewport.height) * viewport.scale).round(),
    "everyNthFrame": 1,
  })
}

/// Sets the tab viewport to `viewport` (the page counts as focused already, see `Tab::attach`).
pub fn apply_viewport(tab: &Tab, viewport: Viewport) -> Result<(), BrowserError> {
  tab.call("Emulation.setDeviceMetricsOverride", viewport_params(viewport))?;
  Ok(())
}

/// (Re)starts the screencast at the device-pixel size of `viewport`.
pub fn start_screencast(tab: &Tab, viewport: Viewport) -> Result<(), BrowserError> {
  // Restarting with new limits needs a stop first; an error just means it was not running.
  let _ = tab.call("Page.stopScreencast", json!({}));
  tab.call("Page.startScreencast", screencast_params(viewport))?;
  Ok(())
}

/// Decides when the size of the streamed frames must be repaired (see the module docs).
#[derive(Default)]
struct SizeGuard {
  /// Repairs since the last frame of the right size.
  tries: u32,
  last: Option<Instant>,
}

impl SizeGuard {
  /// True when a frame showing `width` x `height` CSS pixels calls for a repair, `wanted` being the size
  /// of the panel. A frame that does not say its size (0) is taken as good.
  fn needs_repair(&mut self, wanted: Viewport, width: u32, height: u32, now: Instant) -> bool {
    // One pixel of tolerance: Chrome reports the size as a rounded fraction on some scale factors.
    let good = width == 0
      || height == 0
      || (width.abs_diff(wanted.width) <= 1 && height.abs_diff(wanted.height) <= 1);
    if good {
      *self = SizeGuard::default();
      return false;
    }
    if self.tries >= MAX_REPAIRS || self.last.is_some_and(|t| now.duration_since(t) < REPAIR_PAUSE)
    {
      return false;
    }
    self.tries += 1;
    self.last = Some(now);
    true
  }
}

/// Gives the streamed tab the size of the panel again. Not awaited: this runs in the frame thread, and a
/// page blocked by a dialog would hold it. The commands of one tab keep their order.
fn repair_size(tab: &Tab, viewport: Viewport, stop: &AtomicBool) {
  let _ = tab.notify("Page.stopScreencast", json!({}));
  let _ = tab.notify("Emulation.setDeviceMetricsOverride", viewport_params(viewport));
  let _ = tab.notify("Page.startScreencast", screencast_params(viewport));
  // Stopped meanwhile: as in `switch_to`, the start may have come after the stop.
  if stop.load(Ordering::Relaxed) {
    let _ = tab.notify("Page.stopScreencast", json!({}));
  }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Prefixes a JPEG frame with the CSS size of the page area it shows (`u32` LE width, height), so
/// the panel can keep the aspect ratio and map clicks even when the frame predates a resize.
pub fn frame_message(css_width: u32, css_height: u32, jpeg: &[u8]) -> Vec<u8> {
  let mut out = Vec::with_capacity(8 + jpeg.len());
  out.extend_from_slice(&css_width.to_le_bytes());
  out.extend_from_slice(&css_height.to_le_bytes());
  out.extend_from_slice(jpeg);
  out
}

/// The newest frame of a stream, handed to the panel on request (see the module docs: pulled
/// frames). One producer (the frame thread), one consumer (the panel's request loop).
#[derive(Default)]
pub struct FrameSlot {
  state: Mutex<SlotState>,
  ready: std::sync::Condvar,
}

#[derive(Default)]
struct SlotState {
  /// Sequence number of `frame`, from 1; 0 = no frame yet.
  seq: u64,
  /// The newest [`frame_message`].
  frame: Option<Arc<Vec<u8>>>,
  /// The stream stopped: waiting requests return [`NextFrame::Closed`].
  closed: bool,
}

/// Answer of [`FrameSlot::next`].
#[derive(Debug, PartialEq)]
pub enum NextFrame {
  /// `u64` LE sequence number, then the [`frame_message`] (CSS size + JPEG).
  Frame(Vec<u8>),
  /// No newer frame within the wait (a static page paints nothing): ask again.
  Timeout,
  /// The stream was stopped.
  Closed,
}

impl FrameSlot {
  /// Stores a new frame, replacing an unrequested older one, and wakes the waiting request.
  pub fn put(&self, message: Vec<u8>) {
    let mut state = lock(&self.state);
    state.seq += 1;
    state.frame = Some(Arc::new(message));
    self.ready.notify_all();
  }

  /// Marks the stream as stopped and wakes the waiting request.
  pub fn close(&self) {
    lock(&self.state).closed = true;
    self.ready.notify_all();
  }

  /// Returns the newest frame if its sequence number is above `after` (the last one the panel
  /// drew), waiting up to `wait` for one. Passing the last drawn number (not "the last one sent")
  /// means a response lost on the way is simply sent again.
  pub fn next(&self, after: u64, wait: Duration) -> NextFrame {
    let state = lock(&self.state);
    let (state, _) = self
      .ready
      .wait_timeout_while(state, wait, |s| !s.closed && (s.seq <= after || s.frame.is_none()))
      .unwrap_or_else(|e| e.into_inner());
    if state.closed {
      return NextFrame::Closed;
    }
    match &state.frame {
      Some(frame) if state.seq > after => {
        let mut out = Vec::with_capacity(8 + frame.len());
        out.extend_from_slice(&state.seq.to_le_bytes());
        out.extend_from_slice(frame);
        NextFrame::Frame(out)
      }
      _ => NextFrame::Timeout,
    }
  }
}

/// A running stream of the shown tab of one chat to the UI. Dropping it stops its threads; call
/// [`Screencast::stop`] to also stop the browser side.
pub struct Screencast {
  /// The tab the frames come from. Input goes there: it is the page the user sees.
  streaming: Streaming,
  stop: Arc<AtomicBool>,
  /// Input queue to the tab; `None` once stopped. Behind a mutex so `browser_input` (sync command
  /// on the main thread) only takes a short lock.
  input: Mutex<Option<Sender<InputEvent>>>,
}

type Streaming = Arc<Mutex<Option<Arc<Tab>>>>;

impl Screencast {
  /// Starts streaming the shown tab of `session`, and follows it when it changes (the user picks a tab,
  /// the agent moves, a popup opens or closes). `on_frame` receives framed JPEGs ([`frame_message`])
  /// and returns `false` when the UI is gone; `on_event` receives the [`ScreenEvent`]s, the first one
  /// right away.
  pub fn start(
    client: &CdpClient,
    tabs: Arc<Tabs>,
    session: Session,
    on_frame: impl Fn(Vec<u8>) -> bool + Send + 'static,
    on_event: impl Fn(ScreenEvent) -> bool + Send + 'static,
  ) -> Screencast {
    let stop = Arc::new(AtomicBool::new(false));
    let streaming = Streaming::default();
    // Subscribe before anything can produce frames, or the first ones are lost.
    let events = client.subscribe();
    {
      let (stop, streaming) = (stop.clone(), streaming.clone());
      thread::Builder::new()
        .name("browser-screencast".into())
        .spawn(move || {
          let source = Source { tabs, session, streaming };
          let sinks = Sinks { on_frame: Box::new(on_frame), on_event: Box::new(on_event) };
          frame_loop(&events, &source, &stop, &sinks);
        })
        .expect("failed to spawn the screencast thread");
    }
    let (tx, rx) = mpsc::channel();
    {
      let streaming = streaming.clone();
      thread::Builder::new()
        .name("browser-input".into())
        .spawn(move || input_loop(&rx, &streaming))
        .expect("failed to spawn the browser input thread");
    }
    Screencast { streaming, stop, input: Mutex::new(Some(tx)) }
  }

  /// Queues one input event for the shown tab. Never blocks.
  pub fn send_input(&self, event: InputEvent) {
    if let Some(tx) = lock(&self.input).as_ref() {
      let _ = tx.send(event);
    }
  }

  /// Stops the stream on both sides. The tab stays open (and keeps its page) for the next start.
  pub fn stop(&self) {
    self.stop.store(true, Ordering::Relaxed);
    lock(&self.input).take();
    if let Some(tab) = lock(&self.streaming).take() {
      let _ = tab.notify("Page.stopScreencast", json!({}));
    }
  }
}

impl Drop for Screencast {
  fn drop(&mut self) {
    self.stop.store(true, Ordering::Relaxed);
  }
}

/// What a stream shows: the shown tab of a chat.
struct Source {
  tabs: Arc<Tabs>,
  session: Session,
  streaming: Streaming,
}

/// The two outputs of the stream thread.
struct Sinks {
  on_frame: Box<dyn Fn(Vec<u8>) -> bool + Send>,
  on_event: Box<dyn Fn(ScreenEvent) -> bool + Send>,
}

/// Moves the stream to `to`: stops the old screencast, sizes the new tab as the panel and starts its own.
fn switch_to(source: &Source, to: &Arc<Tab>, stop: &AtomicBool) {
  {
    let mut streaming = lock(&source.streaming);
    // Checked under the lock: `Screencast::stop` sets the flag first, then takes the tab, so a tab
    // whose screencast nobody would stop is never put here.
    if stop.load(Ordering::Relaxed) {
      return;
    }
    if let Some(from) = streaming.replace(to.clone()) {
      let _ = from.notify("Page.stopScreencast", json!({}));
    }
  }
  if let Some(viewport) = source.tabs.with(&source.session, |g| g.viewport()) {
    let started = apply_viewport(to, viewport).and_then(|()| start_screencast(to, viewport));
    if let Err(e) = started {
      log::warn!("agent screen: cannot stream the tab: {e}");
    }
  }
  // Stopped during the calls above: the screencast may have started after its stop.
  if stop.load(Ordering::Relaxed) {
    let _ = to.notify("Page.stopScreencast", json!({}));
  }
}

/// Stream thread: forwards the frames of the shown tab and acks them, reports its state
/// (`session.rs` keeps it) and changes tab when the shown one changes. Exits on stop, when the UI
/// channel is gone, or when the last tab or the browser closes.
fn frame_loop(events: &Receiver<CdpEvent>, source: &Source, stop: &AtomicBool, sinks: &Sinks) {
  let base64 = base64::engine::general_purpose::STANDARD;
  let mut reported: Option<ScreenState> = None;
  let mut guard = SizeGuard::default();
  while !stop.load(Ordering::Relaxed) {
    let Some((tab, state)) = source.tabs.shown(&source.session) else {
      (sinks.on_event)(ScreenEvent::Closed);
      return;
    };
    let same_tab = lock(&source.streaming).as_ref().is_some_and(|t| Arc::ptr_eq(t, &tab));
    if !same_tab {
      switch_to(source, &tab, stop);
      guard = SizeGuard::default();
    }
    let mut ui_alive = true;
    if reported.as_ref() != Some(&state) {
      ui_alive = (sinks.on_event)(ScreenEvent::State(state.clone()));
      reported = Some(state);
    }
    match events.recv_timeout(STATE_POLL) {
      Ok(event)
        if event.method == "Page.screencastFrame"
          && event.session_id.as_deref() == Some(tab.session_id()) =>
      {
        let params = &event.params;
        let width = params["metadata"]["deviceWidth"].as_f64().unwrap_or(0.0).round() as u32;
        let height = params["metadata"]["deviceHeight"].as_f64().unwrap_or(0.0).round() as u32;
        let wanted = source.tabs.with(&source.session, |g| g.viewport());
        let repair = wanted.filter(|v| guard.needs_repair(*v, width, height, Instant::now()));
        if let Some(viewport) = repair {
          // The frame is dropped: the right one follows at once, and showing this one would flash.
          log::debug!(
            "agent screen: frame of {width}x{height} instead of the panel's size, repaired"
          );
          repair_size(&tab, viewport, stop);
          continue;
        }
        match base64.decode(params["data"].as_str().unwrap_or_default()) {
          Ok(jpeg) => ui_alive &= (sinks.on_frame)(frame_message(width, height, &jpeg)),
          Err(e) => log::warn!("screencast: bad frame data: {e}"),
        }
        // Ack even a bad frame, or Chrome stops sending. Not awaited: see the module docs.
        let _ = tab.notify("Page.screencastFrameAck", json!({ "sessionId": params["sessionId"] }));
      }
      Ok(_) | Err(RecvTimeoutError::Timeout) => {}
      Err(RecvTimeoutError::Disconnected) => {
        // The browser is gone. After a stop the panel already knows (it asked, or it is restarting).
        if !stop.load(Ordering::Relaxed) {
          (sinks.on_event)(ScreenEvent::Closed);
        }
        return;
      }
    }
    if !ui_alive {
      // The panel is gone (webview reloaded or closed): stop producing frames.
      let _ = tab.notify("Page.stopScreencast", json!({}));
      return;
    }
  }
}

/// Input thread: replays queued events in order on the streamed tab, each waiting at most
/// [`INPUT_TIMEOUT`] for its answer (see the module docs).
fn input_loop(rx: &Receiver<InputEvent>, streaming: &Streaming) {
  while let Ok(event) = rx.recv() {
    let Some((method, params)) = event.to_cdp() else { continue };
    let Some(tab) = lock(streaming).clone() else { continue };
    match tab.call_with_timeout(method, params, INPUT_TIMEOUT) {
      Err(BrowserError::Cdp(super::cdp::CdpError::Closed)) => return,
      // Timeout: the page is blocked (dialog) or busy; the event was delivered, move on.
      Err(e) => log::debug!("browser input: {e}"),
      Ok(_) => {}
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Address bar: URLs pass, hosts get https, free text becomes a search.
  #[test]
  fn address_normalization() {
    assert_eq!(normalize_address("https://a.it/x"), "https://a.it/x");
    assert_eq!(normalize_address(" wikipedia.org "), "https://wikipedia.org");
    assert_eq!(normalize_address("localhost:3000"), "https://localhost:3000");
    assert_eq!(
      normalize_address("prezzo caffè"),
      "https://www.google.com/search?q=prezzo+caff%C3%A8"
    );
  }

  /// Mouse and key events from the UI map to the expected CDP params; unknown types and buttons
  /// are rejected, and only whitelisted editing commands survive.
  #[test]
  fn input_validation() {
    let wheel: InputEvent = serde_json::from_value(json!({
      "kind": "mouse", "type": "mouseWheel", "x": 10, "y": 20, "deltaY": 120
    }))
    .unwrap();
    let (method, params) = wheel.to_cdp().unwrap();
    assert_eq!(method, "Input.dispatchMouseEvent");
    assert_eq!(params["deltaY"], 120.0);
    assert_eq!(params["button"], "none");

    let bad: InputEvent = serde_json::from_value(json!({
      "kind": "mouse", "type": "mouseExplode", "x": 1, "y": 1
    }))
    .unwrap();
    assert!(bad.to_cdp().is_none());

    let copy: InputEvent = serde_json::from_value(json!({
      "kind": "key", "type": "rawKeyDown", "key": "c", "code": "KeyC", "keyCode": 67,
      "modifiers": 2, "commands": ["copy", "Runtime.evaluate"]
    }))
    .unwrap();
    let (method, params) = copy.to_cdp().unwrap();
    assert_eq!(method, "Input.dispatchKeyEvent");
    assert_eq!(params["commands"], json!(["copy"]));
    assert_eq!(params["windowsVirtualKeyCode"], 67);
  }

  /// The guard repairs a wrong size once per pause, gives up after a few useless tries, and starts over
  /// after a good frame.
  #[test]
  fn size_guard_repairs_and_gives_up() {
    let panel = Viewport { width: 718, height: 643, scale: 2.0 };
    let start = Instant::now();
    let mut guard = SizeGuard::default();
    assert!(!guard.needs_repair(panel, 718, 643, start));
    assert!(!guard.needs_repair(panel, 719, 642, start), "rounding is not an error");
    assert!(!guard.needs_repair(panel, 0, 0, start), "unknown size");
    assert!(guard.needs_repair(panel, 1280, 713, start));
    assert!(!guard.needs_repair(panel, 1280, 713, start + REPAIR_PAUSE / 2), "too soon");
    let later = |n: u32| start + REPAIR_PAUSE * n;
    let repairs = (1..20).filter(|n| guard.needs_repair(panel, 1280, 713, later(*n))).count();
    assert_eq!(repairs, MAX_REPAIRS as usize - 1);
    assert!(!guard.needs_repair(panel, 718, 643, later(20)));
    assert!(guard.needs_repair(panel, 1280, 713, later(21)), "a good frame starts over");
  }

  /// Real probe of the frame size (ignored by default: launches the installed browser, headless): a tab
  /// opened in front of the streamed one closes, and the frames keep the size of the panel instead of
  /// taking the one of the hidden window. Run with:
  /// `cargo test browser::screen::tests::real_frame_size_probe -- --ignored --nocapture`
  #[test]
  #[ignore = "launches the real installed browser"]
  fn real_frame_size_probe() {
    use crate::browser::{Browser, launcher};

    let install = launcher::find_browser().expect("no supported browser installed");
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let browser =
      Browser::launch(&install, profile.clone(), launcher::WindowMode::Headless).unwrap();
    // Animated, so that frames keep coming.
    let url = "data:text/html,<style>@keyframes s{to{margin-left:90px}}i{display:block;width:9px;\
      height:9px;background:red;animation:s 1s infinite}</style><i></i>";
    let tab = Arc::new(browser.open_tab(url).unwrap());
    let front = browser.open_tab("about:blank").unwrap();
    let (tabs, chat) = (Arc::new(Tabs::default()), Session::new("a"));
    tabs.own(tab.target_id(), &chat);
    tabs.with(&chat, |g| {
      g.set_viewport(Viewport { width: 600, height: 700, scale: 1.0 });
      g.add(tab.clone(), url, None)
    });
    let sizes = Arc::new(Mutex::new(Vec::<(u32, u32)>::new()));
    let sink = sizes.clone();
    let cast = Screencast::start(
      browser.client(),
      tabs,
      chat,
      move |message| {
        let side = |at: usize| u32::from_le_bytes(message[at..at + 4].try_into().unwrap());
        sink.lock().unwrap().push((side(0), side(4)));
        true
      },
      |_| true,
    );
    thread::sleep(Duration::from_secs(1));
    front.close();
    thread::sleep(Duration::from_secs(1));
    sizes.lock().unwrap().clear();
    thread::sleep(Duration::from_secs(1));
    let sizes = sizes.lock().unwrap().clone();
    println!("{} frames, last {:?}", sizes.len(), sizes.last());
    cast.stop();
    browser.close();
    let _ = std::fs::remove_dir_all(&profile);
    assert!(!sizes.is_empty(), "no frames after the switch");
    assert!(sizes.iter().all(|s| *s == (600, 700)), "wrong size: {:?}", sizes.last());
  }

  /// Real streaming probe (ignored by default: launches the installed browser off screen). Covers
  /// the agent-screen chain without the UI: viewport override, JPEG frames delivered to the
  /// callback, and a click replayed through the input queue at panel coordinates. Run with:
  /// `cargo test browser::screen::tests::real_screencast_probe -- --ignored --nocapture`
  #[test]
  #[ignore = "launches the real installed browser"]
  fn real_screencast_probe() {
    use crate::browser::{Browser, launcher};
    use std::sync::atomic::AtomicUsize;

    let install = launcher::find_browser().expect("no supported browser installed");
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let browser =
      Browser::launch(&install, profile.clone(), launcher::WindowMode::Offscreen).unwrap();
    // Animated page (continuous frames) with a full-width button at a known position.
    let html = "<!doctype html><title>Stream</title><style>body{margin:0}\
      @keyframes s{to{transform:rotate(360deg)}}#a{width:50px;height:50px;background:teal;\
      animation:s 1s linear infinite}button{display:block;width:100%;height:100px}</style>\
      <button onclick=\"document.title='CLICCATO'\">Invia</button><div id=a></div>";
    let url = format!("data:text/html,{}", html.replace('#', "%23"));
    let tab = Arc::new(browser.open_tab(&url).unwrap());
    let (tabs, chat) = (Arc::new(Tabs::default()), Session::new("a"));
    let viewport = Viewport { width: 600, height: 700, scale: 1.5 };
    tabs.own(tab.target_id(), &chat);
    tabs.with(&chat, |g| {
      g.set_viewport(viewport);
      g.add(tab.clone(), &url, None)
    });

    let frames = Arc::new(AtomicUsize::new(0));
    let bytes = Arc::new(AtomicUsize::new(0));
    let (f, b) = (frames.clone(), bytes.clone());
    let cast = Screencast::start(
      browser.client(),
      tabs,
      chat,
      move |message| {
        let jpeg = &message[8..];
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8], "not a JPEG");
        f.fetch_add(1, Ordering::Relaxed);
        b.fetch_add(jpeg.len(), Ordering::Relaxed);
        true
      },
      |_| true,
    );
    std::thread::sleep(Duration::from_secs(3));
    let n = frames.load(Ordering::Relaxed);
    println!(
      "{:.1} fps, ~{} KB/frame",
      n as f64 / 3.0,
      bytes.load(Ordering::Relaxed) / n.max(1) / 1024
    );
    assert!(n >= 30, "too few frames: {n}");
    let inner = tab.evaluate("[innerWidth, innerHeight, devicePixelRatio]").unwrap();
    assert_eq!(inner, json!([600, 700, 1.5]));

    // Click in panel coordinates, as BrowserPanel sends it.
    for (t, buttons) in [("mousePressed", 1), ("mouseReleased", 0)] {
      cast.send_input(InputEvent::Mouse {
        event_type: t.into(),
        x: 300.0,
        y: 50.0,
        button: Some("left".into()),
        buttons,
        click_count: 1,
        delta_x: 0.0,
        delta_y: 0.0,
        modifiers: 0,
      });
    }
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(tab.evaluate("document.title").unwrap(), "CLICCATO");
    cast.stop();
    browser.close();
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// Real probe of the cases that froze the screen (ignored by default: launches the installed
  /// browser off screen): a `target=_blank` link is followed and the screen returns to the opener
  /// when the popup closes; an `alert()` opened by a click reaches the UI as a dialog event without
  /// blocking the input queue, and is answered; a renderer crash is reported and a reload
  /// recovers. Run with:
  /// `cargo test browser::screen::tests::real_popup_dialog_crash_probe -- --ignored --nocapture`
  #[test]
  #[ignore = "launches the real installed browser"]
  fn real_popup_dialog_crash_probe() {
    use crate::browser::{Browser, launcher};

    let install = launcher::find_browser().expect("no supported browser installed");
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let browser =
      Browser::launch(&install, profile.clone(), launcher::WindowMode::Offscreen).unwrap();
    let client = browser.client().clone();
    client.call("Target.setDiscoverTargets", json!({ "discover": true }), None).unwrap();
    // Tiny local HTTP server (test only): Chrome refuses to open `data:` URLs in new tabs, and a
    // real `target=_blank` link to a real page is what sites do.
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    thread::spawn(move || {
      use std::io::{Read, Write};
      for mut conn in server.incoming().flatten() {
        let mut req = [0u8; 2048];
        let n = conn.read(&mut req).unwrap_or(0);
        let body = if String::from_utf8_lossy(&req[..n]).starts_with("GET /popup") {
          "<!doctype html><title>NEW</title>popup"
        } else {
          "<!doctype html><title>Opener</title><style>body{margin:0}a,button{display:block;height:80px}</style>\
           <a target=_blank href=/popup>apri</a><button onclick=\"alert('ciao')\">avvisa</button>"
        };
        let _ = write!(
          conn,
          "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
          body.len()
        );
      }
    });
    let tab = Arc::new(browser.open_tab(&format!("{base}/")).unwrap());
    let opener_id = tab.target_id().to_string();

    let (tabs, chat) = (Arc::new(Tabs::default()), Session::new("a"));
    crate::browser::session::watch(tabs.clone(), &client);
    tabs.own(tab.target_id(), &chat);
    tabs.with(&chat, |g| {
      g.set_viewport(Viewport { width: 500, height: 400, scale: 1.0 });
      g.add(tab.clone(), "", None)
    });
    let seen = Arc::new(Mutex::new(Vec::<ScreenEvent>::new()));
    let sink = seen.clone();
    let cast = Screencast::start(
      &client,
      tabs.clone(),
      chat.clone(),
      |_| true,
      move |e| {
        sink.lock().unwrap().push(e);
        true
      },
    );
    let shown = || tabs.shown(&chat).unwrap().0;
    let last_state = || {
      let seen = seen.lock().unwrap();
      seen
        .iter()
        .rev()
        .find_map(|e| if let ScreenEvent::State(s) = e { Some(s.clone()) } else { None })
    };
    let click = |x: f64, y: f64| {
      // Like the panel: the pointer moves onto the element before pressing.
      for (t, buttons) in [("mouseMoved", 0), ("mousePressed", 1), ("mouseReleased", 0)] {
        cast.send_input(InputEvent::Mouse {
          event_type: t.into(),
          x,
          y,
          button: Some(if t == "mouseMoved" { "none" } else { "left" }.into()),
          buttons,
          click_count: 1,
          delta_x: 0.0,
          delta_y: 0.0,
          modifiers: 0,
        });
      }
    };
    let wait_for = |what: &str, pred: &dyn Fn() -> bool| {
      let deadline = std::time::Instant::now() + Duration::from_secs(5);
      while !pred() {
        assert!(
          std::time::Instant::now() < deadline,
          "timed out waiting for {what}: {:?}",
          last_state()
        );
        thread::sleep(Duration::from_millis(50));
      }
      println!("ok: {what}");
    };

    // 1. target=_blank: the screen follows the new tab, then returns when it closes.
    click(20.0, 40.0);
    wait_for("popup followed", &|| shown().target_id() != opener_id);
    wait_for("the stream moved too", &|| last_state().is_some_and(|s| s.title == "NEW"));
    let popup = shown();
    // The popup is attached while its page is still loading.
    wait_for("popup loaded", &|| popup.evaluate("document.title").unwrap() == "NEW");
    let (w, h) = (popup.evaluate("innerWidth").unwrap(), popup.evaluate("innerHeight").unwrap());
    assert_eq!((w, h), (json!(500), json!(400)), "popup not sized to the panel");
    popup.close();
    wait_for("back to opener", &|| shown().target_id() == opener_id);

    // 2. alert(): reported to the UI, the queue is not stuck, answering unblocks the page.
    click(20.0, 120.0);
    wait_for("dialog event", &|| {
      last_state().and_then(|s| s.dialog).is_some_and(|d| d.message == "ciao")
    });
    tab.handle_dialog(true, None).unwrap();
    wait_for("dialog closed", &|| last_state().is_some_and(|s| s.dialog.is_none()));
    assert_eq!(tab.evaluate("1 + 1").unwrap(), 2);

    // 3. Renderer crash: reported, and a reload brings the page back.
    let _ = tab.notify("Page.crash", json!({}));
    wait_for("crash event", &|| last_state().is_some_and(|s| s.crashed));
    tab.reload().unwrap();
    thread::sleep(Duration::from_secs(1));
    assert_eq!(tab.evaluate("document.title").unwrap(), "Opener");
    assert!(!last_state().unwrap().crashed, "the reload clears the crash");

    cast.stop();
    browser.close();
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// A collapsed panel never yields a viewport CDP would reject.
  /// The panel gets the newest frame only (older ones are skipped), a lost response can be asked
  /// again with the same `after`, and a stop wakes the waiting request.
  #[test]
  fn frame_slot_latest_wins() {
    let slot = Arc::new(FrameSlot::default());
    assert_eq!(slot.next(0, Duration::from_millis(10)), NextFrame::Timeout);
    slot.put(frame_message(10, 20, b"a"));
    slot.put(frame_message(10, 20, b"b"));
    let NextFrame::Frame(f) = slot.next(0, Duration::ZERO) else { panic!("no frame") };
    assert_eq!(u64::from_le_bytes(f[..8].try_into().unwrap()), 2);
    assert_eq!(&f[8..], frame_message(10, 20, b"b").as_slice());
    // Same `after` again (response lost): same frame again.
    assert!(matches!(slot.next(0, Duration::ZERO), NextFrame::Frame(_)));
    assert_eq!(slot.next(2, Duration::from_millis(10)), NextFrame::Timeout);
    // A waiting request is woken by a new frame, then by the stop.
    let waiter = {
      let slot = slot.clone();
      thread::spawn(move || slot.next(2, Duration::from_secs(5)))
    };
    thread::sleep(Duration::from_millis(50));
    slot.put(frame_message(10, 20, b"c"));
    assert!(matches!(waiter.join().unwrap(), NextFrame::Frame(_)));
    let waiter = {
      let slot = slot.clone();
      thread::spawn(move || slot.next(3, Duration::from_secs(5)))
    };
    thread::sleep(Duration::from_millis(50));
    slot.close();
    assert_eq!(waiter.join().unwrap(), NextFrame::Closed);
  }

  #[test]
  fn viewport_is_clamped() {
    let v = Viewport { width: 0, height: 0, scale: f64::NAN }.clamped();
    assert_eq!((v.width, v.height, v.scale), (200, 150, 1.0));
  }
}
