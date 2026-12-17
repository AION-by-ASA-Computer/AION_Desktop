//! Tauri commands of the agent browser, used by the "Browser" tab of the right dock
//! (`ui/src/dock/browser/BrowserPanel.tsx`).
//!
//! The browser is shared by the whole app ([`BrowserState`]): started off screen on first use with
//! the persistent agent profile (`<app data>/browser-profile`), streamed into the panel
//! ([`super::screen`]) and closed cleanly at exit ([`BrowserState::shutdown`], called from
//! `lib.rs`). These commands are the user's side of the shared screen; the agent reaches the same
//! tab through the pi tool bridge ([`super::bridge`]), via [`BrowserState::ensure_tab`].
//!
//! Locking: the slow parts (launch, navigation) never hold the locks that `browser_input` needs,
//! because `browser_input` is a sync command running on the main thread.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;
use serde_json::json;
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};

use super::cdp::CdpClient;
use super::launcher::{self, WindowMode};
use super::screen::{
  self, FrameSlot, InputEvent, NextFrame, ScreenEvent, ScreenShared, Screencast, Viewport,
};
use super::tab::Tab;
use super::{Browser, BrowserError};

/// First page of a new agent tab: a search page ready to use rather than an empty screen.
const HOME_URL: &str = "https://www.google.com/";

/// How long one `browser_frame` request waits for a new frame before returning empty (the panel
/// then asks again). Short enough that a stopped panel's last request ends quickly.
const FRAME_WAIT: std::time::Duration = std::time::Duration::from_secs(1);

/// The stream shown by a panel: its generation, its threads and its newest frame.
struct ActiveCast {
  generation: u64,
  cast: Screencast,
  frames: Arc<FrameSlot>,
}

impl ActiveCast {
  /// Stops the browser side and ends the panel's pending frame request.
  fn stop(self) {
    self.frames.close();
    self.cast.stop();
  }
}

/// Managed Tauri state of the agent browser. Each field has its own lock (see module docs).
#[derive(Default)]
pub struct BrowserState {
  /// The running browser; locked for the whole launch so two panels cannot start two browsers
  /// on the same profile (the second would hand over to the first and exit).
  browser: Mutex<Option<Browser>>,
  /// The tab shown on the agent screen (popups included) and its viewport, shared with the stream
  /// threads; kept across panel unmounts (switching chats).
  screen: Arc<ScreenShared>,
  /// The active stream, if the panel is open.
  cast: Mutex<Option<ActiveCast>>,
  /// Incremented by every start. A panel stops only its own stream: with React StrictMode (or a
  /// fast chat switch) the stop of an old panel can arrive after the start of the new one.
  generation: AtomicU64,
}

/// Locks a mutex, recovering from poisoning (a panicked command must not brick the browser).
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

impl BrowserState {
  /// Closes the browser cleanly (cookies and session are flushed to the profile). Called on app
  /// exit; if it is skipped (crash), the Job Object kills the browser anyway.
  pub fn shutdown(&self) {
    if let Some(active) = lock(&self.cast).take() {
      active.stop();
    }
    self.screen.reset();
    if let Some(browser) = lock(&self.browser).take() {
      browser.close();
    }
  }

  /// The streamed tab, or an error the panel shows when the screen is not started.
  fn current_tab(&self) -> Result<Arc<Tab>, String> {
    self.screen.current().ok_or_else(|| "the browser is not open".to_string())
  }

  /// Returns the agent tab (the one the panel shows), launching the browser off screen with the
  /// persistent profile and opening the tab when needed. Used by the panel start and by the agent
  /// tools ([`super::bridge`]), so both always act on the same tab. Blocks during a launch: never
  /// call it on the main thread.
  pub(crate) fn ensure_tab(&self, data_dir: &std::path::Path) -> Result<AgentTab, BrowserError> {
    let mut browser_slot = lock(&self.browser);
    // The browser may have exited (crash, killed by the user): the pipe is closed, start again.
    if browser_slot.as_ref().is_some_and(|b| b.client().is_closed()) {
      *browser_slot = None;
      self.screen.reset();
    }
    let fresh = browser_slot.is_none();
    if fresh {
      let install = launcher::find_browser().ok_or(BrowserError::NotInstalled)?;
      let profile = launcher::default_profile_dir(data_dir);
      let browser = Browser::launch(&install, profile, WindowMode::Offscreen)?;
      // URL/title updates and popups of the tab arrive as browser-level `Target.*` events.
      browser.client().call("Target.setDiscoverTargets", json!({ "discover": true }), None)?;
      *browser_slot = Some(browser);
    }
    let browser = browser_slot.as_ref().expect("browser started above");
    let tab = match self.screen.current() {
      Some(tab) => tab,
      None => {
        let tab = Arc::new(browser.open_tab("about:blank")?);
        // Start the home page here, under the browser lock, and do not wait for it: whoever asked
        // for the tab (the panel or an agent tool) runs only after this, so an agent navigation can
        // never be overtaken by the home page (the panel used to load it on a separate thread,
        // racing the agent's first page). A failure (offline) just leaves the blank tab.
        if let Err(e) = tab.navigate_started(HOME_URL) {
          log::warn!("agent browser home page: {e}");
        }
        tab
      }
    };
    if fresh {
      // The browser starts on its own `about:blank` tab: not ours, close it.
      browser.close_blank_tabs(tab.target_id());
    }
    *lock(&self.screen.tab) = Some(tab.clone());
    Ok(AgentTab {
      tab,
      client: browser.client().clone(),
      browser_name: browser.install().kind.display_name().to_string(),
      product: browser.product().to_string(),
    })
  }
}

/// What [`BrowserState::ensure_tab`] returns.
pub(crate) struct AgentTab {
  pub tab: Arc<Tab>,
  pub client: CdpClient,
  /// "Google Chrome", "Microsoft Edge", ...
  pub browser_name: String,
  /// Product and version reported over CDP.
  pub product: String,
}

/// What the panel shows in its toolbar after a start.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenInfo {
  /// "Google Chrome", "Microsoft Edge", ...
  pub browser: String,
  /// Product and version reported over CDP, e.g. "Chrome/158.0.8127.108".
  pub product: String,
  /// Stream generation, to pass back to `browser_screen_stop`.
  pub generation: u64,
  pub url: String,
  pub title: String,
}

/// Starts (or resumes) the agent screen: launches the browser off screen if needed, opens the
/// agent tab on [`HOME_URL`] the first time ([`BrowserState::ensure_tab`]), sizes its viewport to the panel and streams it.
///
/// Frames are then pulled with [`browser_frame`]; `events` receives [`ScreenEvent`]s.
/// A previous stream (other panel instance, React StrictMode double mount) is replaced.
#[tauri::command]
pub async fn browser_screen_start(
  app: AppHandle,
  viewport: Viewport,
  events: Channel<ScreenEvent>,
) -> Result<ScreenInfo, String> {
  let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  // Launch and the first CDP calls block for up to tens of seconds: keep them off the runtime.
  tauri::async_runtime::spawn_blocking(move || {
    let state = app.state::<BrowserState>();
    start_blocking(&state, &data_dir, viewport.clamped(), events).map_err(|e| e.to_string())
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Blocking body of [`browser_screen_start`].
fn start_blocking(
  state: &BrowserState,
  data_dir: &std::path::Path,
  viewport: Viewport,
  events: Channel<ScreenEvent>,
) -> Result<ScreenInfo, BrowserError> {
  // Replace any previous stream before touching the tab.
  if let Some(old) = lock(&state.cast).take() {
    old.stop();
  }
  let AgentTab { tab, client, browser_name, product } = state.ensure_tab(data_dir)?;
  *lock(&state.screen.viewport) = Some(viewport);

  let frames = Arc::new(FrameSlot::default());
  let slot = frames.clone();
  let cast = Screencast::start(
    &client,
    state.screen.clone(),
    move |message| {
      slot.put(message);
      true
    },
    move |event| events.send(event).is_ok(),
  );
  screen::apply_viewport(&tab, viewport)?;
  screen::start_screencast(&tab, viewport)?;
  let generation = state.generation.fetch_add(1, Ordering::Relaxed) + 1;
  *lock(&state.cast) = Some(ActiveCast { generation, cast, frames });

  let page = tab.evaluate("[location.href, document.title]").unwrap_or_default();
  Ok(ScreenInfo {
    browser: browser_name,
    product,
    generation,
    url: page[0].as_str().unwrap_or_default().to_string(),
    title: page[1].as_str().unwrap_or_default().to_string(),
  })
}

/// Stops the stream `generation` (its panel was closed or unmounted). A newer stream is left
/// alone. The browser and its tab stay alive.
#[tauri::command]
pub async fn browser_screen_stop(
  state: State<'_, BrowserState>,
  generation: u64,
) -> Result<(), String> {
  let cast = {
    let mut slot = lock(&state.cast);
    if slot.as_ref().is_some_and(|a| a.generation == generation) { slot.take() } else { None }
  };
  if let Some(active) = cast {
    active.stop();
  }
  Ok(())
}

/// Next frame of stream `generation` newer than `after` (the sequence number of the last frame the
/// panel drew; 0 at start), as raw bytes: `u64` LE sequence number, `u32` LE CSS width and height,
/// JPEG. Empty body when nothing new was painted within [`FRAME_WAIT`]. Fails with "stopped" once
/// that stream is gone, which ends the panel's loop. See `screen` module docs (pulled frames).
#[tauri::command]
pub async fn browser_frame(
  app: AppHandle,
  generation: u64,
  after: u64,
) -> Result<Response, String> {
  let frames = {
    let state = app.state::<BrowserState>();
    let slot = lock(&state.cast);
    match slot.as_ref() {
      Some(active) if active.generation == generation => active.frames.clone(),
      _ => return Err("stopped".into()),
    }
  };
  // The wait blocks a thread: keep it off the async runtime.
  let next = tauri::async_runtime::spawn_blocking(move || frames.next(after, FRAME_WAIT))
    .await
    .map_err(|e| e.to_string())?;
  match next {
    NextFrame::Frame(bytes) => Ok(Response::new(bytes)),
    NextFrame::Timeout => Ok(Response::new(Vec::<u8>::new())),
    NextFrame::Closed => Err("stopped".into()),
  }
}

/// Follows the panel size: new viewport and screencast limits.
#[tauri::command]
pub async fn browser_screen_resize(app: AppHandle, viewport: Viewport) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let state = app.state::<BrowserState>();
    let viewport = viewport.clamped();
    *lock(&state.screen.viewport) = Some(viewport);
    let tab = state.current_tab()?;
    screen::apply_viewport(&tab, viewport).map_err(|e| e.to_string())?;
    let streaming = lock(&state.cast).is_some();
    if streaming {
      screen::start_screencast(&tab, viewport).map_err(|e| e.to_string())?;
    }
    Ok(())
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Queues one mouse or keyboard event for the streamed tab. Sync on purpose: sync commands run in
/// call order, so a mouse press can never overtake its release; the queue makes it non-blocking.
#[tauri::command]
pub fn browser_input(state: State<'_, BrowserState>, event: InputEvent) {
  if let Some(active) = lock(&state.cast).as_ref() {
    active.cast.send_input(event);
  }
}

/// Navigates the streamed tab to what the user typed in the address bar (URL, host or search).
#[tauri::command]
pub async fn browser_navigate(app: AppHandle, address: String) -> Result<(), String> {
  let url = screen::normalize_address(&address);
  tauri::async_runtime::spawn_blocking(move || {
    let tab = app.state::<BrowserState>().current_tab()?;
    // Returns once the navigation started: the spinner and the stream show the rest.
    tab.navigate_started(&url).map_err(|e| e.to_string())
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Back, forward or reload on the streamed tab (`action`: `back`, `forward`, `reload`).
#[tauri::command]
pub async fn browser_history(app: AppHandle, action: String) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let tab = app.state::<BrowserState>().current_tab()?;
    match action.as_str() {
      "back" => tab.go_history(-1),
      "forward" => tab.go_history(1),
      "reload" => tab.reload(),
      other => return Err(format!("unknown history action {other}")),
    }
    .map_err(|e| e.to_string())
  })
  .await
  .map_err(|e| e.to_string())?
}

/// "Open in a window": moves the real browser window on screen (`visible = true`) for what the
/// stream cannot do yet (Google sign-in, file pickers, native dialogs), or back off screen.
///
/// While on screen the viewport override is removed so the page fits the real window; going back
/// re-applies the panel viewport and restarts the stream.
#[tauri::command]
pub async fn browser_window(app: AppHandle, visible: bool) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let state = app.state::<BrowserState>();
    let tab = state.current_tab()?;
    let result = if visible {
      tab
        .call("Emulation.clearDeviceMetricsOverride", json!({}))
        .and_then(|_| {
          tab.set_window_bounds(json!({ "left": 80, "top": 60, "width": 1200, "height": 800 }))
        })
        .and_then(|()| tab.bring_to_front())
    } else {
      let viewport = *lock(&state.screen.viewport);
      let streaming = lock(&state.cast).is_some();
      tab
        .set_window_bounds(json!({ "left": -32000, "top": -32000, "width": 1280, "height": 800 }))
        .and_then(|()| match viewport {
          Some(v) => screen::apply_viewport(&tab, v)
            .and_then(|()| if streaming { screen::start_screencast(&tab, v) } else { Ok(()) }),
          None => Ok(()),
        })
    };
    result.map_err(|e| e.to_string())
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Answers the JavaScript dialog shown by the panel (`accept`: OK / leave the page, otherwise
/// Cancel / stay; `prompt_text` for a `prompt()`). The page stays blocked until this is called.
#[tauri::command]
pub async fn browser_dialog(
  app: AppHandle,
  accept: bool,
  prompt_text: Option<String>,
) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || {
    let tab = app.state::<BrowserState>().current_tab()?;
    tab.handle_dialog(accept, prompt_text.as_deref()).map_err(|e| e.to_string())
  })
  .await
  .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::AtomicUsize;
  use std::time::{Duration, Instant};

  /// Real probe of the shared screen as the app drives it (ignored by default: launches the
  /// installed browser and loads public sites). The agent navigates while the panel starts, then
  /// moves across sites (a renderer process swap); after each step the panel must keep receiving
  /// frames of the page the agent is on. Run with:
  /// `cargo test --lib browser::commands::tests::real_agent_and_panel_probe -- --ignored --nocapture`
  #[test]
  #[ignore = "launches the real installed browser and loads public sites"]
  fn real_agent_and_panel_probe() {
    let data_dir = std::env::temp_dir().join(format!("aion-sync-probe-{}", uuid::Uuid::new_v4()));
    let state = Arc::new(BrowserState::default());
    let t0 = Instant::now();

    // The agent opens a page; the panel opens a moment later (as BrowserDockButton does).
    let agent = {
      let (state, dir) = (state.clone(), data_dir.clone());
      std::thread::spawn(move || {
        let a = state.ensure_tab(&dir).unwrap();
        a.tab.navigate("https://www.aion-asa.com/")
      })
    };
    std::thread::sleep(Duration::from_millis(30));
    let events: Channel<ScreenEvent> = Channel::new(move |body| {
      println!("[{:>5} ms] event {:?}", t0.elapsed().as_millis(), body);
      Ok(())
    });
    let viewport = Viewport { width: 700, height: 800, scale: 1.0 };
    let info = start_blocking(&state, &data_dir, viewport, events).unwrap();
    println!("[{:>5} ms] panel started on {:?}", t0.elapsed().as_millis(), info.url);
    println!("[{:>5} ms] agent navigate -> {:?}", t0.elapsed().as_millis(), agent.join().unwrap());

    // Panel side: pull frames like BrowserPanel and count them.
    let frames = lock(&state.cast).as_ref().unwrap().frames.clone();
    let count = Arc::new(AtomicUsize::new(0));
    {
      let count = count.clone();
      std::thread::spawn(move || {
        let mut after = 0;
        loop {
          match frames.next(after, Duration::from_secs(1)) {
            NextFrame::Frame(b) => {
              after = u64::from_le_bytes(b[..8].try_into().unwrap());
              count.fetch_add(1, Ordering::Relaxed);
            }
            NextFrame::Timeout => {}
            NextFrame::Closed => return,
          }
        }
      });
    }
    let report = |what: &str| {
      let before = count.load(Ordering::Relaxed);
      let tab = state.screen.current().unwrap();
      // Something must change on screen for Chrome to paint: scroll a little.
      let _ = tab.evaluate("window.scrollBy(0, 200), 1");
      std::thread::sleep(Duration::from_secs(2));
      let url = tab.evaluate("location.href").unwrap_or_default();
      let n = count.load(Ordering::Relaxed) - before;
      println!("[{:>5} ms] {what}: tab at {url}, {n} frames in 2 s", t0.elapsed().as_millis());
      n
    };
    let first = report("after start");
    let tab = state.screen.current().unwrap();
    tab.navigate("https://www.google.com/").unwrap();
    let second = report("after cross-site navigation to google");
    tab.navigate("https://www.aion-asa.com/").unwrap();
    let third = report("after cross-site navigation back");
    state.shutdown();
    let _ = std::fs::remove_dir_all(&data_dir);
    assert!(first > 0 && second > 0 && third > 0, "frames stopped: {first} {second} {third}");
  }
}
