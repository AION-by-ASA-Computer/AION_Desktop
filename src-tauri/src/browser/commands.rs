//! Tauri commands of the agent browser, used by the "Browser" tab of the right dock
//! (`ui/src/dock/browser/BrowserPanel.tsx`).
//!
//! The browser is shared by the whole app ([`BrowserState`]): started headless (no window, nothing
//! in the taskbar; an off-screen window if headless cannot start) on first use with the persistent
//! agent profile (`<app data>/browser-profile`), streamed into the panel
//! ([`super::screen`]) and closed cleanly at exit ([`BrowserState::shutdown`], called from
//! `lib.rs`). These commands are the user's side of the shared screen; the agent reaches the same
//! tab through the pi tool bridge ([`super::bridge`]), via [`BrowserState::ensure_tab`].
//!
//! Locking: the slow parts (launch, navigation) never hold the locks that `browser_input` needs,
//! because `browser_input` is a sync command running on the main thread.
//!
//! Lifecycle (plan 1.2): the browser starts on first use and closes by itself after
//! [`IDLE_CLOSE`] without use ([`watch_idle`]): nobody watching it in the panel, no agent tool call,
//! nobody holding it for a handoff. The next use starts it again on the page it was showing. A
//! browser that crashed or that the user closed is started again by the next use too
//! ([`BrowserState::ensure_tab`]).
//!
//! "Apri nella finestra" ([`browser_window`]) cannot show a headless browser: it relaunches the
//! same profile with a visible window on the same page, and "back to the panel" relaunches it
//! headless. Cookies and sign-ins live in the profile, so they survive both switches.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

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

/// The browser closes after this long without use, to give memory and CPU back (a Chrome with a
/// few tabs holds hundreds of MB). Cookies and sign-ins stay in the profile.
pub const IDLE_CLOSE: Duration = Duration::from_secs(15 * 60);

/// How often [`watch_idle`] looks.
const IDLE_CHECK: Duration = Duration::from_secs(30);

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
  /// Last time the browser was used (agent tool, panel start); `None` before the first use.
  last_used: Mutex<Option<Instant>>,
  /// Page the agent tab showed when the browser was closed for inactivity or relaunched with or
  /// without a window: the next start reopens it instead of the home page.
  resume_url: Mutex<Option<String>>,
  /// True while the user asked for the real window ("Apri nella finestra"): the next start uses a
  /// visible window instead of headless.
  visible: std::sync::atomic::AtomicBool,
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
    // IT can turn the agent browser off for the whole machine (`managed.rs`).
    if !super::managed::browser_enabled() {
      return Err(BrowserError::Policy(
        "your organization turned the AION agent browser off on this computer".into(),
      ));
    }
    *lock(&self.last_used) = Some(Instant::now());
    let mut browser_slot = lock(&self.browser);
    // The browser may have exited (crash, killed by the user): the pipe is closed, start again.
    // A visible window the user closed means they are done with it: back to headless.
    if browser_slot.as_ref().is_some_and(|b| b.client().is_closed()) {
      *browser_slot = None;
      self.screen.reset();
      self.visible.store(false, Ordering::Relaxed);
    }
    let fresh = browser_slot.is_none();
    if fresh {
      let install = launcher::find_browser().ok_or(BrowserError::NotInstalled)?;
      let profile = launcher::default_profile_dir(data_dir);
      let browser = if self.visible.load(Ordering::Relaxed) {
        Browser::launch(&install, profile, WindowMode::Visible)?
      } else {
        // Headless first; an off-screen window when it cannot start (Chrome/Edge "HeadlessMode"
        // policy, very old browsers), so the agent browser still works, only less discreetly.
        Browser::launch(&install, profile.clone(), WindowMode::Headless).or_else(|e| {
          log::warn!("agent browser: headless start failed ({e}), using an off-screen window");
          Browser::launch(&install, profile, WindowMode::Offscreen)
        })?
      };
      // URL/title updates and popups of the tab arrive as browser-level `Target.*` events.
      browser.client().call("Target.setDiscoverTargets", json!({ "discover": true }), None)?;
      // Downloads into the user's Downloads folder, uploads through the system file picker.
      // Downloads are staged in AION's data folder before moving to Downloads (see files.rs).
      super::files::prepare(browser.client(), &data_dir.join("browser-downloads"));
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
        // After a close for inactivity the tab reopens the page it showed.
        let first = lock(&self.resume_url).take().unwrap_or_else(|| HOME_URL.to_string());
        if let Err(e) = tab.navigate_started(&first) {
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

impl BrowserState {
  /// Relaunches the browser with a visible window (`visible`) or headless, on the page it showed.
  /// The panel's stream is stopped first, without a "closed" event: the panel shows its own "in the
  /// window" notice, and starts a new stream after the switch back. Blocking (closes and launches
  /// the browser): call from a worker thread.
  fn relaunch(&self, data_dir: &std::path::Path, visible: bool) -> Result<AgentTab, BrowserError> {
    if let Some(active) = lock(&self.cast).take() {
      active.stop();
    }
    let old = {
      let mut slot = lock(&self.browser);
      if let Some(tab) = self.screen.current() {
        let url = tab.url_from_target().filter(|u| u.starts_with("http"));
        *lock(&self.resume_url) = url;
      }
      self.screen.reset();
      slot.take()
    };
    if let Some(browser) = old {
      browser.close();
    }
    self.visible.store(visible, Ordering::Relaxed);
    self.ensure_tab(data_dir)
  }

  /// Closes the browser if it has not been used for `idle` and nobody needs it (see
  /// [`is_idle`]). Returns true when it closed it. Called by [`watch_idle`].
  fn close_if_idle(&self, idle: Duration) -> bool {
    // The real window is open for the user: never closed under them.
    let panel_open = lock(&self.cast).is_some() || self.visible.load(Ordering::Relaxed);
    // A handoff or "Prendo io il controllo" keeps the browser for the user, however long it takes.
    let user_holds = !super::control::with(None, |c| c.agent_drives());
    let last_used = *lock(&self.last_used);
    if !is_idle(last_used, Instant::now(), idle, panel_open || user_holds) {
      return false;
    }
    // Take the browser out under its lock (an agent call starting now waits, then relaunches),
    // close it outside, so a slow close never blocks anyone.
    let browser = {
      let mut slot = lock(&self.browser);
      let Some(browser) = slot.take() else { return false };
      if let Some(tab) = self.screen.current() {
        let url = tab.evaluate("location.href").ok().and_then(|v| v.as_str().map(String::from));
        *lock(&self.resume_url) = url.filter(|u| u.starts_with("http"));
      }
      self.screen.reset();
      browser
    };
    log::info!("agent browser closed after {} minutes without use", idle.as_secs() / 60);
    browser.close();
    true
  }
}

/// True when a running browser should close: used before and not for `idle`, and not `busy` (the
/// panel shows it or the user holds it). `None` means never used since start (nothing to close).
fn is_idle(last_used: Option<Instant>, now: Instant, idle: Duration, busy: bool) -> bool {
  !busy && last_used.is_some_and(|t| now.duration_since(t) >= idle)
}

/// Starts the thread that closes the browser after [`IDLE_CLOSE`] without use. Called once from
/// `lib.rs` after the state is managed.
pub fn watch_idle(app: AppHandle) {
  let spawned = std::thread::Builder::new().name("browser-idle".into()).spawn(move || {
    loop {
      std::thread::sleep(IDLE_CHECK);
      app.state::<BrowserState>().close_if_idle(IDLE_CLOSE);
    }
  });
  if let Err(e) = spawned {
    log::warn!("browser idle watch not started: {e}");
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
    // Watching counts as use: the idle time starts when the panel closes, not when it opened.
    *lock(&state.last_used) = Some(Instant::now());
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

/// "Open in a window": relaunches the agent browser with a real window on screen (`visible =
/// true`) for what the stream cannot do yet (Google sign-in, file pickers, native dialogs), or
/// headless again (`false`). Both keep the page and the profile ([`BrowserState::relaunch`]);
/// after going back the panel starts a new stream.
#[tauri::command]
pub async fn browser_window(app: AppHandle, visible: bool) -> Result<(), String> {
  let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  tauri::async_runtime::spawn_blocking(move || {
    let state = app.state::<BrowserState>();
    // Nothing to switch when the browser already runs as asked (e.g. a double click).
    let running = lock(&state.browser).is_some();
    if running && state.visible.load(Ordering::Relaxed) == visible {
      return Ok(());
    }
    let agent = state.relaunch(&data_dir, visible).map_err(|e| e.to_string())?;
    if visible {
      let _ = agent.tab.bring_to_front();
    }
    // Back to the panel: the panel starts a new stream itself (`browser_screen_start`).
    Ok(())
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
  use super::super::stop::never;
  use super::*;

  /// Scenario: the browser closes only after the idle time, never while the panel shows it or the
  /// user holds it, and not before its first use.
  #[test]
  fn idle_rule() {
    let now = Instant::now();
    let long_ago = now - IDLE_CLOSE - Duration::from_secs(1);
    let recently = now - Duration::from_secs(60);
    assert!(is_idle(Some(long_ago), now, IDLE_CLOSE, false));
    assert!(!is_idle(Some(recently), now, IDLE_CLOSE, false));
    assert!(!is_idle(Some(long_ago), now, IDLE_CLOSE, true), "panel open or user in control");
    assert!(!is_idle(None, now, IDLE_CLOSE, false), "never used");
  }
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

    // Headless, yet pages see a normal Chrome: no "HeadlessChrome", client hints intact, a real
    // screen size, no automation flag (launcher.rs, `headless_user_agent` in mod.rs).
    let tab = state.screen.current().unwrap();
    let seen = tab
      .evaluate(
        "navigator.userAgentData.getHighEntropyValues(['fullVersionList']).then((h) => \
         [navigator.userAgent, h.fullVersionList.length, screen.width, navigator.webdriver])",
      )
      .unwrap();
    println!("[{:>5} ms] pages see {seen}", t0.elapsed().as_millis());
    assert!(!seen[0].as_str().unwrap().contains("Headless"), "{seen}");
    assert!(seen[0].as_str().unwrap().contains(" Chrome/"), "{seen}");
    assert!(seen[1].as_u64().unwrap() > 0, "full version list must survive the override");
    assert_eq!(seen[2], 1920);
    assert_eq!(seen[3], false);
    let tab = state.screen.current().unwrap();
    tab.navigate("https://www.google.com/").unwrap();
    let second = report("after cross-site navigation to google");
    tab.navigate("https://www.aion-asa.com/").unwrap();
    let third = report("after cross-site navigation back");

    // A relaunch (as "Apri nella finestra" does, here headless to headless so no window shows up
    // during tests) reopens the same page.
    state.relaunch(&data_dir, false).unwrap();
    let relaunched = state.screen.current().unwrap();
    let _ = relaunched.wait_for_text("AION", Duration::from_secs(10), &never);
    let url = relaunched.url_from_target().unwrap_or_default();
    println!("[{:>5} ms] after relaunch: {url}", t0.elapsed().as_millis());
    assert!(url.contains("aion-asa.com"), "{url}");
    assert!(lock(&state.cast).is_none(), "the panel's stream is stopped by the relaunch");
    let events: Channel<ScreenEvent> = Channel::new(|_| Ok(()));
    start_blocking(&state, &data_dir, viewport, events).unwrap();

    // Idle close (plan 1.2): never while the panel streams; once it is stopped the browser closes
    // and the next use starts it again on the page it showed.
    assert!(!state.close_if_idle(Duration::ZERO), "the panel is open");
    let generation = lock(&state.cast).as_ref().unwrap().generation;
    let cast = lock(&state.cast).take().filter(|a| a.generation == generation).unwrap();
    cast.stop();
    let pid = state.browser.lock().unwrap().as_ref().unwrap().pid();
    assert!(state.close_if_idle(Duration::ZERO), "nobody uses it");
    assert!(lock(&state.browser).is_none());
    let again = state.ensure_tab(&data_dir).unwrap();
    assert_ne!(lock(&state.browser).as_ref().unwrap().pid(), pid, "a new browser process");
    let resumed = again.tab.wait_for_text("AION", Duration::from_secs(10), &never).map(|_| ());
    let url = again.tab.evaluate("location.href").unwrap_or_default();
    println!("[{:>5} ms] after idle close and reopen: {url}", t0.elapsed().as_millis());
    assert!(url.as_str().unwrap_or_default().contains("aion-asa.com"), "{url} {resumed:?}");
    state.shutdown();
    let _ = std::fs::remove_dir_all(&data_dir);
    assert!(first > 0 && second > 0 && third > 0, "frames stopped: {first} {second} {third}");
  }
}
