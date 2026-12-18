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
//! - **Dialogs.** `Page.javascriptDialogOpening` is forwarded to the UI, which shows its own card
//!   and answers with `browser_dialog`; until then the page is blocked (Chrome's own dialog is
//!   drawn in the off-screen window and never appears in the stream).
//! - **Popups follow.** A tab the streamed page opens (`target=_blank`, `window.open`, sign-in
//!   popups) becomes the streamed tab; when it closes, the screen goes back to its opener.
//! - **Crashes.** A dead renderer (`Inspector.targetCrashed`) is reported so the panel can offer a
//!   reload instead of showing a frozen frame.
//!
//! File choosers and downloads are handled for the whole browser by `files.rs`. Not covered yet
//! (plan 2.6-2.8): IME composition, native `<select>` popups opened by the user, the cursor shape.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::BrowserError;
use super::cdp::{CdpClient, CdpEvent};
use super::tab::Tab;

/// JPEG quality of the stream: 80 is visually clean for text at ~10-40 KB per frame (spike: q70
/// gave ~11 KB on a simple page at 51-55 fps).
const JPEG_QUALITY: u32 = 80;

/// How long one input event may wait for Chrome's answer before the queue moves on. Normal events
/// are answered in milliseconds; only a page blocked by a dialog (or hung) takes longer.
const INPUT_TIMEOUT: Duration = Duration::from_secs(2);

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
  /// URL or title of the streamed tab changed.
  Page { url: String, title: String },
  /// The main frame started or stopped loading (spinner in the address bar).
  Loading { loading: bool },
  /// The tab or the browser went away; the UI offers to restart.
  Closed,
  /// A JavaScript dialog blocks the page until `browser_dialog` answers it.
  #[serde(rename_all = "camelCase")]
  Dialog {
    /// `alert`, `confirm`, `prompt` or `beforeunload`.
    dialog_type: String,
    message: String,
    /// Prefilled value of a `prompt()`.
    default_prompt: String,
  },
  /// The dialog was answered (by the panel or by the page itself navigating away).
  DialogClosed,
  /// The page's renderer process died; the panel offers a reload.
  Crashed,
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

/// Sets the tab viewport to `viewport` and keeps the page "focused" although its window is off
/// screen (caret blinking, `:focus` styles, focus events behave as in a foreground window).
pub fn apply_viewport(tab: &Tab, viewport: Viewport) -> Result<(), BrowserError> {
  tab.call(
    "Emulation.setDeviceMetricsOverride",
    json!({
      "width": viewport.width,
      "height": viewport.height,
      "deviceScaleFactor": viewport.scale,
      "mobile": false,
    }),
  )?;
  tab.call("Emulation.setFocusEmulationEnabled", json!({ "enabled": true }))?;
  Ok(())
}

/// (Re)starts the screencast at the device-pixel size of `viewport`.
pub fn start_screencast(tab: &Tab, viewport: Viewport) -> Result<(), BrowserError> {
  // Restarting with new limits needs a stop first; an error just means it was not running.
  let _ = tab.call("Page.stopScreencast", json!({}));
  let max_w = (f64::from(viewport.width) * viewport.scale).round();
  let max_h = (f64::from(viewport.height) * viewport.scale).round();
  tab.call(
    "Page.startScreencast",
    json!({
      "format": "jpeg",
      "quality": JPEG_QUALITY,
      "maxWidth": max_w,
      "maxHeight": max_h,
      "everyNthFrame": 1,
    }),
  )?;
  Ok(())
}

/// Screen state shared between the Tauri commands and the stream threads: which tab is shown and
/// at which viewport. The stream threads switch `tab` when a popup opens or closes, so commands
/// (address bar, history, dialogs) always act on the tab the user is looking at.
#[derive(Default)]
pub struct ScreenShared {
  pub tab: Mutex<Option<Arc<Tab>>>,
  pub viewport: Mutex<Option<Viewport>>,
  /// Tabs that opened the current one (popups), newest last: where to return when it closes.
  pub openers: Mutex<Vec<Arc<Tab>>>,
}

impl ScreenShared {
  /// The tab currently shown, if any.
  pub fn current(&self) -> Option<Arc<Tab>> {
    lock(&self.tab).clone()
  }

  /// Forgets every tab (the browser restarted).
  pub fn reset(&self) {
    lock(&self.tab).take();
    lock(&self.openers).clear();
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

/// A running stream of the shared screen to the UI. Dropping it stops its threads; call
/// [`Screencast::stop`] to also stop the browser side.
pub struct Screencast {
  shared: Arc<ScreenShared>,
  stop: Arc<AtomicBool>,
  /// Input queue to the tab; `None` once stopped. Behind a mutex so `browser_input` (sync command
  /// on the main thread) only takes a short lock.
  input: Mutex<Option<Sender<InputEvent>>>,
}

impl Screencast {
  /// Starts streaming the current tab of `shared` (its viewport and screencast are applied by the
  /// caller, or right after: frames arrive whenever Chrome paints). `on_frame` receives framed
  /// JPEGs ([`frame_message`]) and returns `false` when the UI is gone; `on_event` receives the
  /// [`ScreenEvent`]s. The browser connection must have `Target.setDiscoverTargets` on, or popups
  /// and title changes are not seen.
  pub fn start(
    client: &CdpClient,
    shared: Arc<ScreenShared>,
    on_frame: impl Fn(Vec<u8>) -> bool + Send + 'static,
    on_event: impl Fn(ScreenEvent) -> bool + Send + 'static,
  ) -> Screencast {
    let stop = Arc::new(AtomicBool::new(false));
    // Subscribe before anything can produce frames, or the first ones are lost.
    let events = client.subscribe();
    {
      let (client, shared, stop) = (client.clone(), shared.clone(), stop.clone());
      thread::Builder::new()
        .name("browser-screencast".into())
        .spawn(move || {
          let sinks = Sinks { on_frame: Box::new(on_frame), on_event: Box::new(on_event) };
          frame_loop(&events, &client, &shared, &stop, &sinks);
        })
        .expect("failed to spawn the screencast thread");
    }
    let (tx, rx) = mpsc::channel();
    {
      let shared = shared.clone();
      thread::Builder::new()
        .name("browser-input".into())
        .spawn(move || input_loop(&rx, &shared))
        .expect("failed to spawn the browser input thread");
    }
    Screencast { shared, stop, input: Mutex::new(Some(tx)) }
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
    if let Some(tab) = self.shared.current() {
      let _ = tab.notify("Page.stopScreencast", json!({}));
    }
  }
}

impl Drop for Screencast {
  fn drop(&mut self) {
    self.stop.store(true, Ordering::Relaxed);
  }
}

/// The two outputs of the stream thread.
struct Sinks {
  on_frame: Box<dyn Fn(Vec<u8>) -> bool + Send>,
  on_event: Box<dyn Fn(ScreenEvent) -> bool + Send>,
}

/// Moves the stream from the shown tab to `to`: stops the old screencast, sizes and starts the new
/// one, and tells the UI the new URL/title.
fn switch_to(shared: &ScreenShared, to: Arc<Tab>, sinks: &Sinks) {
  if let Some(from) = lock(&shared.tab).replace(to.clone()) {
    let _ = from.notify("Page.stopScreencast", json!({}));
  }
  if let Some(viewport) = *lock(&shared.viewport) {
    let started = apply_viewport(&to, viewport).and_then(|()| start_screencast(&to, viewport));
    if let Err(e) = started {
      log::warn!("agent screen: cannot stream the new tab: {e}");
    }
  }
  if let Ok(page) = to.evaluate("[location.href, document.title]") {
    (sinks.on_event)(ScreenEvent::Page {
      url: page[0].as_str().unwrap_or_default().to_string(),
      title: page[1].as_str().unwrap_or_default().to_string(),
    });
  }
}

/// Stream thread: forwards frames of the shown tab and acks them; reports URL/title/loading,
/// dialogs and crashes; follows popups. Exits on stop, when the UI channel is gone, or when the
/// browser closes.
fn frame_loop(
  events: &Receiver<CdpEvent>,
  client: &CdpClient,
  shared: &ScreenShared,
  stop: &AtomicBool,
  sinks: &Sinks,
) {
  let base64 = base64::engine::general_purpose::STANDARD;
  while !stop.load(Ordering::Relaxed) {
    let event = match events.recv_timeout(Duration::from_millis(200)) {
      Ok(event) => event,
      Err(RecvTimeoutError::Timeout) => continue,
      Err(RecvTimeoutError::Disconnected) => {
        (sinks.on_event)(ScreenEvent::Closed);
        return;
      }
    };
    let Some(tab) = shared.current() else { continue };
    let ours = event.session_id.as_deref() == Some(tab.session_id());
    let params = &event.params;
    let ui_alive = match event.method.as_str() {
      "Page.screencastFrame" if ours => {
        let Some(data) = params["data"].as_str() else { continue };
        let width = params["metadata"]["deviceWidth"].as_f64().unwrap_or(0.0).round() as u32;
        let height = params["metadata"]["deviceHeight"].as_f64().unwrap_or(0.0).round() as u32;
        let delivered = match base64.decode(data) {
          Ok(jpeg) => (sinks.on_frame)(frame_message(width, height, &jpeg)),
          Err(e) => {
            log::warn!("screencast: bad frame data: {e}");
            true
          }
        };
        // Ack even a bad frame, or Chrome stops sending. Not awaited: see the module docs.
        let _ = tab.notify("Page.screencastFrameAck", json!({ "sessionId": params["sessionId"] }));
        delivered
      }
      // Browser-level target updates carry the new URL and title of the shown tab.
      "Target.targetInfoChanged" if params["targetInfo"]["targetId"] == tab.target_id() => {
        let info = &params["targetInfo"];
        (sinks.on_event)(ScreenEvent::Page {
          url: info["url"].as_str().unwrap_or_default().to_string(),
          title: info["title"].as_str().unwrap_or_default().to_string(),
        })
      }
      // The main frame's id is the target id: subframe loads do not toggle the spinner.
      "Page.frameStartedLoading" | "Page.frameStoppedLoading"
        if ours && params["frameId"] == tab.target_id() =>
      {
        let loading = event.method == "Page.frameStartedLoading";
        (sinks.on_event)(ScreenEvent::Loading { loading })
      }
      "Page.javascriptDialogOpening" if ours => (sinks.on_event)(ScreenEvent::Dialog {
        dialog_type: params["type"].as_str().unwrap_or("alert").to_string(),
        message: params["message"].as_str().unwrap_or_default().to_string(),
        default_prompt: params["defaultPrompt"].as_str().unwrap_or_default().to_string(),
      }),
      "Page.javascriptDialogClosed" if ours => (sinks.on_event)(ScreenEvent::DialogClosed),
      "Inspector.targetCrashed" if ours => (sinks.on_event)(ScreenEvent::Crashed),
      // A page opened by the shown tab (link with target=_blank, window.open, sign-in popup):
      // follow it, as a normal browser would bring it to the front.
      "Target.targetCreated"
        if params["targetInfo"]["type"] == "page"
          && params["targetInfo"]["openerId"] == tab.target_id() =>
      {
        let target_id = params["targetInfo"]["targetId"].as_str().unwrap_or_default().to_string();
        match Tab::attach(client, target_id) {
          Ok(popup) => {
            lock(&shared.openers).push(tab.clone());
            switch_to(shared, Arc::new(popup), sinks);
          }
          Err(e) => log::warn!("agent screen: cannot attach to the new tab: {e}"),
        }
        true
      }
      "Target.targetDestroyed" => {
        let gone = params["targetId"].as_str().unwrap_or_default();
        lock(&shared.openers).retain(|t| t.target_id() != gone);
        if gone != tab.target_id() {
          true
        } else if let Some(opener) = lock(&shared.openers).pop() {
          // A popup closed (e.g. after a sign-in): back to the page that opened it.
          switch_to(shared, opener, sinks);
          true
        } else {
          (sinks.on_event)(ScreenEvent::Closed);
          lock(&shared.tab).take();
          return;
        }
      }
      _ => true,
    };
    if !ui_alive {
      // The panel is gone (webview reloaded or closed): stop producing frames.
      let _ = tab.notify("Page.stopScreencast", json!({}));
      return;
    }
  }
}

/// Input thread: replays queued events in order on the shown tab, each waiting at most
/// [`INPUT_TIMEOUT`] for its answer (see the module docs).
fn input_loop(rx: &Receiver<InputEvent>, shared: &ScreenShared) {
  while let Ok(event) = rx.recv() {
    let Some((method, params)) = event.to_cdp() else { continue };
    let Some(tab) = shared.current() else { continue };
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
    let shared = Arc::new(ScreenShared::default());
    *shared.tab.lock().unwrap() = Some(tab.clone());

    let frames = Arc::new(AtomicUsize::new(0));
    let bytes = Arc::new(AtomicUsize::new(0));
    let (f, b) = (frames.clone(), bytes.clone());
    let cast = Screencast::start(
      browser.client(),
      shared.clone(),
      move |message| {
        let jpeg = &message[8..];
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8], "not a JPEG");
        f.fetch_add(1, Ordering::Relaxed);
        b.fetch_add(jpeg.len(), Ordering::Relaxed);
        true
      },
      |_| true,
    );
    let viewport = Viewport { width: 600, height: 700, scale: 1.5 };
    apply_viewport(&tab, viewport).unwrap();
    start_screencast(&tab, viewport).unwrap();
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

    let shared = Arc::new(ScreenShared::default());
    *shared.tab.lock().unwrap() = Some(tab.clone());
    let viewport = Viewport { width: 500, height: 400, scale: 1.0 };
    *shared.viewport.lock().unwrap() = Some(viewport);
    let seen = Arc::new(Mutex::new(Vec::<ScreenEvent>::new()));
    let sink = seen.clone();
    let cast = Screencast::start(
      &client,
      shared.clone(),
      |_| true,
      move |e| {
        sink.lock().unwrap().push(e);
        true
      },
    );
    apply_viewport(&tab, viewport).unwrap();
    start_screencast(&tab, viewport).unwrap();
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
        assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(50));
      }
      println!("ok: {what}");
    };

    // 1. target=_blank: the screen follows the new tab, then returns when it closes.
    click(20.0, 40.0);
    wait_for("popup followed", &|| shared.current().unwrap().target_id() != opener_id);
    let popup = shared.current().unwrap();
    // The popup is attached while its page is still loading.
    wait_for("popup loaded", &|| popup.evaluate("document.title").unwrap() == "NEW");
    let (w, h) = (popup.evaluate("innerWidth").unwrap(), popup.evaluate("innerHeight").unwrap());
    assert_eq!((w, h), (json!(500), json!(400)), "popup not sized to the panel");
    popup.close();
    wait_for("back to opener", &|| shared.current().unwrap().target_id() == opener_id);

    // 2. alert(): reported to the UI, the queue is not stuck, answering unblocks the page.
    click(20.0, 120.0);
    wait_for("dialog event", &|| {
      seen
        .lock()
        .unwrap()
        .iter()
        .any(|e| matches!(e, ScreenEvent::Dialog { message, .. } if message == "ciao"))
    });
    tab.handle_dialog(true, None).unwrap();
    wait_for("dialog closed", &|| seen.lock().unwrap().contains(&ScreenEvent::DialogClosed));
    assert_eq!(tab.evaluate("1 + 1").unwrap(), 2);

    // 3. Renderer crash: reported, and a reload brings the page back.
    let _ = tab.notify("Page.crash", json!({}));
    wait_for("crash event", &|| seen.lock().unwrap().contains(&ScreenEvent::Crashed));
    tab.reload().unwrap();
    thread::sleep(Duration::from_secs(1));
    assert_eq!(tab.evaluate("document.title").unwrap(), "Opener");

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
