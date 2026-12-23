//! Tauri commands of the agent browser, used by the "Browser" tab of the right dock
//! (`ui/src/dock/browser/BrowserPanel.tsx`), and the life of the browser behind them.
//!
//! One browser is shared by the whole app ([`BrowserState`]): started headless (no window, nothing
//! in the taskbar; an off-screen window if headless cannot start) on first use with the persistent
//! agent profile (`<app data>/browser-profile`), so a sign-in counts for every chat. Each chat has its
//! own tabs in it ([`super::session`]); the panel streams the shown one ([`super::screen`]). The
//! commands are the user's side; the agent reaches the tabs of its chat through the tools
//! ([`super::bridge`]). Both get a tab from [`BrowserState::ensure`].
//!
//! The UI names a conversation, never a session or a CDP target: [`session_of`] finds the group.
//!
//! Locking: the slow parts (launch, navigation) never hold the locks that `browser_input` needs,
//! because `browser_input` is a sync command running on the main thread. Nothing that waits for a site
//! runs under the browser lock, or a slow page of one chat would stop the others.
//!
//! Lifecycle (plan 1.2): the browser starts on first use. The tabs of a chat are closed after
//! [`IDLE_CLOSE`] without use ([`watch_idle`]): not in the panel, no agent call, not held by the user;
//! their addresses are kept and each opens again when needed. With no tab left the browser closes too.
//! A browser that crashed or that the user closed is started again by the next use
//! ([`BrowserState::ensure`]).
//!
//! "Apri nella finestra" ([`browser_window`]) cannot show a headless browser: it relaunches the
//! same profile with a visible window on the page of that chat, and "back to the panel" relaunches it
//! headless. Cookies and sign-ins live in the profile, so they survive both switches; the tabs of the
//! other chats open again at their next use. Refused while another chat's agent is working.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Emitter, Manager, State};

use super::launcher::{self, WindowMode};
use super::screen::{self, FrameSlot, InputEvent, NextFrame, ScreenEvent, Screencast, Viewport};
use super::session::{self, MAX_TABS, Session, TabId, Tabs, TabsView};
use super::tab::Tab;
use super::{Browser, BrowserError, control};
use crate::lane::Caller;

/// First page of a new agent tab: a search page ready to use rather than an empty screen.
const HOME_URL: &str = "https://www.google.com/";

/// Tauri event with the tab strip of a chat ([`TabsView`]), at every change.
pub const TABS_EVENT: &str = "browser://tabs";

/// Error codes the panel translates.
const TAB_LIMIT: &str = "tab_limit";
const BUSY_ELSEWHERE: &str = "browser_busy_elsewhere";

/// How long one `browser_frame` request waits for a new frame before returning empty (the panel
/// then asks again). Short enough that a stopped panel's last request ends quickly.
const FRAME_WAIT: Duration = Duration::from_secs(1);

/// The tabs of a chat close after this long without use, to give memory and CPU back (a Chrome with a
/// few tabs holds hundreds of MB). Cookies and sign-ins stay in the profile.
pub const IDLE_CLOSE: Duration = Duration::from_secs(15 * 60);

/// How often [`watch_idle`] looks.
const IDLE_CHECK: Duration = Duration::from_secs(30);

/// The stream shown by a panel: its generation, its chat, its threads and its newest frame.
struct ActiveCast {
  generation: u64,
  session: Session,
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
  /// The tabs of every chat.
  pub tabs: Arc<Tabs>,
  /// The active stream, if the panel is open. One: only one panel is on screen.
  cast: Mutex<Option<ActiveCast>>,
  /// Incremented by every start. A panel stops only its own stream: with React StrictMode (or a
  /// fast chat switch) the stop of an old panel can arrive after the start of the new one.
  generation: AtomicU64,
  /// The chat whose tabs the user opened in a real window ("Apri nella finestra"), if any: the browser
  /// then runs with a visible window instead of headless.
  window_of: Mutex<Option<Session>>,
}

/// Locks a mutex, recovering from poisoning (a panicked command must not brick the browser).
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

/// What [`BrowserState::ensure`] returns.
pub(crate) struct AgentTab {
  pub id: TabId,
  pub tab: Arc<Tab>,
  /// "Google Chrome", "Microsoft Edge", ...
  pub browser_name: String,
  /// Product and version reported over CDP.
  pub product: String,
}

impl BrowserState {
  /// Closes the browser cleanly (cookies and session are flushed to the profile). Called on app
  /// exit; if it is skipped (crash), the Job Object kills the browser anyway.
  pub fn shutdown(&self) {
    if let Some(active) = lock(&self.cast).take() {
      active.stop();
    }
    self.tabs.suspend_all();
    if let Some(browser) = lock(&self.browser).take() {
      browser.close();
    }
  }

  /// The tab of `session` that `who` works on: a caller's current one, or the shown one for the panel
  /// (`None`). Launches the browser, reopens a suspended tab or opens the first one when needed.
  ///
  /// Used by the panel and by the agent tools, so a chat's first page never depends on who comes first.
  /// Blocks during a launch: never call it on the main thread.
  pub(crate) fn ensure(
    &self,
    data_dir: &std::path::Path,
    session: &Session,
    who: Option<Caller>,
  ) -> Result<AgentTab, BrowserError> {
    self.with_browser(data_dir, session, |browser| {
      let wanted = self.tabs.with(session, |g| {
        g.wanted(who).and_then(|id| g.get(id)).map(|e| (e.id, e.tab.clone(), e.url.clone()))
      });
      let (id, tab) = match wanted {
        Some((id, Some(tab), _)) => (id, tab),
        Some((id, None, url)) => {
          let tab = self.blank_tab(browser, session)?;
          self.tabs.with(session, |g| g.resume(id, tab.clone()));
          // Only web pages are reopened: an error page or a `data:` address means nothing by now.
          self.load(&tab, if url.starts_with("http") { &url } else { HOME_URL });
          (id, tab)
        }
        None => self.add_tab(browser, session, None, HOME_URL)?,
      };
      self.tabs.with(session, |g| g.settle_on(id, who));
      Ok(self.agent_tab(browser, id, tab))
    })
  }

  /// Opens one more tab in the group of `session`, for the panel (`None`) or for a caller, on `url` (the
  /// home page when missing). Fails with `tab_limit` at [`MAX_TABS`].
  pub(crate) fn open_tab(
    &self,
    data_dir: &std::path::Path,
    session: &Session,
    who: Option<Caller>,
    url: Option<&str>,
  ) -> Result<AgentTab, BrowserError> {
    self.with_browser(data_dir, session, |browser| {
      // Under the browser lock, so two requests at the limit cannot both pass.
      if self.tabs.with(session, |g| g.is_full()) {
        return Err(BrowserError::Action(TAB_LIMIT.into()));
      }
      let (id, tab) = self.add_tab(browser, session, who, url.unwrap_or(HOME_URL))?;
      Ok(self.agent_tab(browser, id, tab))
    })
  }

  /// Moves the panel (`None`) or a caller to tab `id` of its group, opening it if suspended. `None` in
  /// the answer: the group has no such tab.
  pub(crate) fn select_tab(
    &self,
    data_dir: &std::path::Path,
    session: &Session,
    who: Option<Caller>,
    id: TabId,
  ) -> Result<Option<AgentTab>, BrowserError> {
    if !self.tabs.with(session, |g| g.select(id, who)) {
      return Ok(None);
    }
    self.ensure(data_dir, session, who).map(Some)
  }

  /// Closes tab `id` of a group; false when there is no such tab. Closing the last one opens the home
  /// page first, so the panel and the agent always have a tab.
  pub(crate) fn close_tab(
    &self,
    data_dir: &std::path::Path,
    session: &Session,
    who: Option<Caller>,
    id: TabId,
  ) -> Result<bool, BrowserError> {
    let (known, last) = self.tabs.with(session, |g| (g.get(id).is_some(), g.entries().len() == 1));
    if !known {
      return Ok(false);
    }
    if last {
      self.open_tab(data_dir, session, who, None)?;
    }
    // Out of the group before it closes: the "closed" event of the browser then finds nothing, and who
    // closed the tab is recorded correctly.
    let gone = self.tabs.with(session, |g| g.remove(id, who));
    if let Some(tab) = gone.and_then(|e| e.tab) {
      tab.close();
    }
    // The next one may be suspended: open it, somebody is on it.
    self.ensure(data_dir, session, None)?;
    Ok(true)
  }

  /// Runs `f` with the browser running, launching it if needed. Everything that opens tabs goes through
  /// here, one at a time.
  fn with_browser<R>(
    &self,
    data_dir: &std::path::Path,
    session: &Session,
    f: impl FnOnce(&Browser) -> Result<R, BrowserError>,
  ) -> Result<R, BrowserError> {
    // IT can turn the agent browser off for the whole machine (`managed.rs`).
    if !super::managed::browser_enabled() {
      return Err(BrowserError::Policy(
        "your organization turned the AION agent browser off on this computer".into(),
      ));
    }
    self.tabs.touch(session);
    let mut slot = lock(&self.browser);
    // The browser may have exited (crash, killed by the user): the pipe is closed, start again.
    // A visible window the user closed means they are done with it: back to headless.
    if slot.as_ref().is_some_and(|b| b.client().is_closed()) {
      *slot = None;
      self.tabs.suspend_all();
      *lock(&self.window_of) = None;
    }
    if let Some(browser) = slot.as_ref() {
      return f(browser);
    }
    let browser = slot.insert(self.launch(data_dir)?);
    let own_tabs = browser.page_targets();
    let result = f(browser);
    if result.is_ok() {
      browser.close_targets(&own_tabs);
    }
    result
  }

  /// Starts the browser and what follows it.
  fn launch(&self, data_dir: &std::path::Path) -> Result<Browser, BrowserError> {
    let install = launcher::find_browser().ok_or(BrowserError::NotInstalled)?;
    let profile = launcher::default_profile_dir(data_dir);
    let browser = if lock(&self.window_of).is_some() {
      Browser::launch(&install, profile, WindowMode::Visible)?
    } else {
      // Headless first; an off-screen window when it cannot start (Chrome/Edge "HeadlessMode"
      // policy, very old browsers), so the agent browser still works, only less discreetly.
      Browser::launch(&install, profile.clone(), WindowMode::Headless).or_else(|e| {
        log::warn!("agent browser: headless start failed ({e}), using an off-screen window");
        Browser::launch(&install, profile, WindowMode::Offscreen)
      })?
    };
    // URL/title updates and popups arrive as browser-level `Target.*` events.
    session::watch(self.tabs.clone(), browser.client());
    browser.client().call("Target.setDiscoverTargets", json!({ "discover": true }), None)?;
    // Downloads into the user's Downloads folder, uploads through the system file picker.
    // Downloads are staged in AION's data folder before moving to Downloads (see files.rs).
    super::files::prepare(browser.client(), &data_dir.join("browser-downloads"), self.tabs.clone());
    Ok(browser)
  }

  /// A blank tab for a group, sized as its panel. Not in the group yet.
  fn blank_tab(&self, browser: &Browser, session: &Session) -> Result<Arc<Tab>, BrowserError> {
    // In a real window the user looks at the tabs of one chat: those of the others stay behind.
    let behind = lock(&self.window_of).as_ref().is_some_and(|s| s != session);
    let tab = Arc::new(Tab::open_blank(browser.client(), behind)?);
    self.tabs.own(tab.target_id(), session);
    if let Some(viewport) = self.tabs.with(session, |g| g.viewport()) {
      screen::apply_viewport(&tab, viewport)?;
    }
    Ok(tab)
  }

  /// Opens a tab and adds it to a group. The page is asked for here, under the browser lock, and not
  /// waited for: an agent navigation comes later and can never be overtaken by the first page.
  fn add_tab(
    &self,
    browser: &Browser,
    session: &Session,
    who: Option<Caller>,
    url: &str,
  ) -> Result<(TabId, Arc<Tab>), BrowserError> {
    let tab = self.blank_tab(browser, session)?;
    let id = self.tabs.with(session, |g| g.add(tab.clone(), url, who));
    self.load(&tab, url);
    Ok((id, tab))
  }

  /// Starts loading `url`. A failure (offline) just leaves the blank tab.
  fn load(&self, tab: &Tab, url: &str) {
    if let Err(e) = tab.navigate_detached(url) {
      log::warn!("agent browser: first page not opened: {e}");
    }
  }

  fn agent_tab(&self, browser: &Browser, id: TabId, tab: Arc<Tab>) -> AgentTab {
    AgentTab {
      id,
      tab,
      browser_name: browser.install().kind.display_name().to_string(),
      product: browser.product().to_string(),
    }
  }

  /// True when the browser is open in a real window for this chat.
  fn in_window(&self, session: &Session) -> bool {
    lock(&self.window_of).as_ref() == Some(session)
  }

  /// Brings a tab to the front when its chat is open in a real window: there Chrome does not follow the
  /// agent by itself.
  pub(crate) fn follow_in_window(&self, session: &Session, tab: &Tab) {
    if self.in_window(session) {
      let _ = tab.bring_to_front();
    }
  }

  /// Relaunches the browser with a visible window (`visible`) or headless, on the page `session` shows.
  /// The panel's stream is stopped first, without a "closed" event: the panel shows its own "in the
  /// window" notice, and starts a new stream after the switch back. Blocking (closes and launches
  /// the browser): call from a worker thread.
  fn relaunch(
    &self,
    data_dir: &std::path::Path,
    session: &Session,
    visible: bool,
  ) -> Result<AgentTab, BrowserError> {
    if let Some(active) = lock(&self.cast).take() {
      active.stop();
    }
    let old = {
      let mut slot = lock(&self.browser);
      self.tabs.suspend_all();
      *lock(&self.window_of) = visible.then(|| session.clone());
      slot.take()
    };
    if let Some(browser) = old {
      browser.close();
    }
    self.ensure(data_dir, session, None)
  }

  /// Closes the tabs of the chats that did not use them for `idle` and do not need them, then the
  /// browser when no tab is left. Returns true when it closed the browser. Called by [`watch_idle`].
  fn close_if_idle(&self, idle: Duration) -> bool {
    // The real window is open for the user: never closed under them.
    if lock(&self.window_of).is_some() {
      return false;
    }
    let streamed = lock(&self.cast).as_ref().map(|c| c.session.clone());
    // Under the browser lock: a call that starts now waits, then finds its tab suspended and reopens it.
    let mut slot = lock(&self.browser);
    if slot.is_none() {
      return false;
    }
    for session in self.tabs.idle_sessions(idle) {
      // A handoff or "Prendo io il controllo" keeps the tabs for the user, however long it takes.
      if streamed.as_ref() != Some(&session) && !control::held(&session) {
        log::info!("agent browser: tabs of a chat closed after {} s without use", idle.as_secs());
        self.tabs.suspend(&session);
      }
    }
    if self.tabs.any_open() {
      return false;
    }
    let browser = slot.take();
    // Closed outside the lock, so a slow close never blocks anyone.
    drop(slot);
    if let Some(browser) = browser {
      browser.close();
    }
    log::info!("agent browser closed: no tab in use");
    true
  }

  /// Closes the tabs of a deleted chat. Called by `conv_delete`.
  pub fn forget(&self, session: &Session) {
    self.tabs.forget(session);
    control::forget(session);
  }
}

/// The group of tabs of a conversation: its own, or for a side thread the one of the chat it was opened
/// from. A chat not stored yet has its own.
pub(crate) fn session_of(app: &AppHandle, conversation_id: &str) -> Session {
  let root = app
    .state::<crate::store::IndexState>()
    .with(|c| crate::store::side_threads::root_chat(c, conversation_id));
  Session::new(root.unwrap_or_else(|_| conversation_id.to_string()))
}

/// Starts the thread that closes unused tabs ([`IDLE_CLOSE`]) and sends the tab strips to the UI.
/// Called once from `lib.rs` after the state is managed.
pub fn watch_idle(app: AppHandle) {
  let events = app.clone();
  app.state::<BrowserState>().tabs.on_change(move |view| {
    let _ = events.emit(TABS_EVENT, view);
  });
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

/// Runs a blocking piece of browser work for a conversation, off the async runtime.
async fn blocking<R: Send + 'static>(
  app: AppHandle,
  conversation_id: String,
  f: impl FnOnce(&BrowserState, &std::path::Path, &Session) -> Result<R, String> + Send + 'static,
) -> Result<R, String> {
  let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  tauri::async_runtime::spawn_blocking(move || {
    let session = session_of(&app, &conversation_id);
    f(&app.state::<BrowserState>(), &data_dir, &session)
  })
  .await
  .map_err(|e| e.to_string())?
}

/// The open tab the panel acts on. The UI names it, because the shown tab may change (the agent moves)
/// between what the user sees and their click.
fn panel_tab(state: &BrowserState, session: &Session, tab: &str) -> Result<Arc<Tab>, String> {
  let id = tab.parse().map_err(|()| format!("unknown tab {tab}"))?;
  state.tabs.open_tab(session, id).ok_or_else(|| "this tab is not open any more".to_string())
}

/// What the panel shows in its toolbar after a start.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenInfo {
  /// "Google Chrome", "Microsoft Edge", ...
  pub browser: String,
  /// Product and version reported over CDP, e.g. "Chrome/158.0.8127.108".
  pub product: String,
  /// Stream generation, to pass back to `browser_screen_stop`; 0 when nothing is streamed.
  pub generation: u64,
  /// This chat's tabs are open in a real window: nothing is streamed.
  pub in_window: bool,
}

/// Starts (or resumes) the agent screen of a conversation: launches the browser if needed, opens its
/// first tab on [`HOME_URL`] the first time ([`BrowserState::ensure`]) and streams the shown tab at the
/// size of the panel.
///
/// Frames are then pulled with [`browser_frame`]; `events` receives [`ScreenEvent`]s.
/// A previous stream (other chat, other panel instance, React StrictMode double mount) is replaced.
#[tauri::command]
pub async fn browser_screen_start(
  app: AppHandle,
  conversation_id: String,
  viewport: Viewport,
  events: Channel<ScreenEvent>,
) -> Result<ScreenInfo, String> {
  blocking(app, conversation_id, move |state, data_dir, session| {
    start_blocking(state, data_dir, session, viewport.clamped(), events).map_err(|e| e.to_string())
  })
  .await
}

/// Blocking body of [`browser_screen_start`].
fn start_blocking(
  state: &BrowserState,
  data_dir: &std::path::Path,
  session: &Session,
  viewport: Viewport,
  events: Channel<ScreenEvent>,
) -> Result<ScreenInfo, BrowserError> {
  // Replace any previous stream before touching the tab.
  if let Some(old) = lock(&state.cast).take() {
    old.stop();
  }
  let agent = state.ensure(data_dir, session, None)?;
  let info = |generation: u64, in_window: bool| ScreenInfo {
    browser: agent.browser_name.clone(),
    product: agent.product.clone(),
    generation,
    in_window,
  };
  if state.in_window(session) {
    // Streaming would resize the page inside the user's window.
    return Ok(info(0, true));
  }
  state.tabs.with(session, |g| g.set_viewport(viewport));

  let frames = Arc::new(FrameSlot::default());
  let slot = frames.clone();
  let cast = Screencast::start(
    agent.tab.client(),
    state.tabs.clone(),
    session.clone(),
    move |message| {
      slot.put(message);
      true
    },
    move |event| events.send(event).is_ok(),
  );
  let generation = state.generation.fetch_add(1, Ordering::Relaxed) + 1;
  let active = ActiveCast { generation, session: session.clone(), cast, frames };
  // Two starts at the same time: only the last one goes on.
  if let Some(old) = lock(&state.cast).replace(active) {
    old.stop();
  }
  Ok(info(generation, false))
}

/// Stops the stream `generation` (its panel was closed or unmounted). A newer stream is left
/// alone. The browser and its tabs stay alive.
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
    // Watching counts as use: the idle time starts when the panel closes, not when it opened.
    state.tabs.touch(&active.session);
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

/// Follows the panel size: new viewport and screencast limits for the shown tab; the other tabs of the
/// chat take the size when they are shown.
#[tauri::command]
pub async fn browser_screen_resize(
  app: AppHandle,
  conversation_id: String,
  viewport: Viewport,
) -> Result<(), String> {
  blocking(app, conversation_id, move |state, _, session| {
    let viewport = viewport.clamped();
    state.tabs.with(session, |g| g.set_viewport(viewport));
    let (tab, _) = state.tabs.shown(session).ok_or("the browser is not open")?;
    screen::apply_viewport(&tab, viewport).map_err(|e| e.to_string())?;
    let streaming = lock(&state.cast).as_ref().is_some_and(|c| c.session == *session);
    if streaming {
      screen::start_screencast(&tab, viewport).map_err(|e| e.to_string())?;
    }
    Ok(())
  })
  .await
}

/// Queues one mouse or keyboard event for the streamed tab. Sync on purpose: sync commands run in
/// call order, so a mouse press can never overtake its release; the queue makes it non-blocking.
#[tauri::command]
pub fn browser_input(state: State<'_, BrowserState>, event: InputEvent) {
  if let Some(active) = lock(&state.cast).as_ref() {
    active.cast.send_input(event);
  }
}

/// Navigates a tab to what the user typed in the address bar (URL, host or search).
#[tauri::command]
pub async fn browser_navigate(
  app: AppHandle,
  conversation_id: String,
  tab: String,
  address: String,
) -> Result<(), String> {
  let url = screen::normalize_address(&address);
  blocking(app, conversation_id, move |state, _, session| {
    // Returns once the navigation started: the spinner and the stream show the rest.
    panel_tab(state, session, &tab)?.navigate_started(&url).map_err(|e| e.to_string())
  })
  .await
}

/// Back, forward or reload on a tab (`action`: `back`, `forward`, `reload`).
#[tauri::command]
pub async fn browser_history(
  app: AppHandle,
  conversation_id: String,
  tab: String,
  action: String,
) -> Result<(), String> {
  blocking(app, conversation_id, move |state, _, session| {
    let tab = panel_tab(state, session, &tab)?;
    match action.as_str() {
      "back" => tab.go_history(-1),
      "forward" => tab.go_history(1),
      "reload" => tab.reload(),
      other => return Err(format!("unknown history action {other}")),
    }
    .map_err(|e| e.to_string())
  })
  .await
}

/// The tab strip of a conversation, for a panel that opens; changes arrive as [`TABS_EVENT`].
#[tauri::command]
pub async fn browser_tabs_get(app: AppHandle, conversation_id: String) -> Result<TabsView, String> {
  blocking(app, conversation_id, |state, _, session| Ok(state.tabs.view(session))).await
}

/// "+": opens a tab on the home page and shows it. Fails with `tab_limit` at [`MAX_TABS`].
#[tauri::command]
pub async fn browser_tab_open(app: AppHandle, conversation_id: String) -> Result<(), String> {
  blocking(app, conversation_id, |state, data_dir, session| {
    let agent = state.open_tab(data_dir, session, None, None).map_err(|e| e.to_string())?;
    state.follow_in_window(session, &agent.tab);
    Ok(())
  })
  .await
}

/// The user picks a tab: the panel shows it. The agent, if it is working, stays on its own.
#[tauri::command]
pub async fn browser_tab_select(
  app: AppHandle,
  conversation_id: String,
  tab: String,
) -> Result<(), String> {
  blocking(app, conversation_id, move |state, data_dir, session| {
    let id = tab.parse().map_err(|()| format!("unknown tab {tab}"))?;
    // A tab closed a moment ago: the strip is about to say so.
    let _ = state.select_tab(data_dir, session, None, id).map_err(|e| e.to_string())?;
    Ok(())
  })
  .await
}

/// The user closes a tab. An agent working on it is told at its next call.
#[tauri::command]
pub async fn browser_tab_close(
  app: AppHandle,
  conversation_id: String,
  tab: String,
) -> Result<(), String> {
  blocking(app, conversation_id, move |state, data_dir, session| {
    let id = tab.parse().map_err(|()| format!("unknown tab {tab}"))?;
    state.close_tab(data_dir, session, None, id).map(|_| ()).map_err(|e| e.to_string())
  })
  .await
}

/// "Open in a window": relaunches the agent browser with a real window on screen (`visible =
/// true`) for what the stream cannot do yet (Google sign-in, file pickers, native dialogs), or
/// headless again (`false`). Both keep the page and the profile ([`BrowserState::relaunch`]);
/// after going back the panel starts a new stream. Fails with `browser_busy_elsewhere` while the agent
/// of another chat is working or the user holds the browser there: it is the same browser.
#[tauri::command]
pub async fn browser_window(
  app: AppHandle,
  conversation_id: String,
  visible: bool,
) -> Result<(), String> {
  blocking(app, conversation_id, move |state, data_dir, session| {
    // Nothing to switch when the browser already runs as asked (e.g. a double click).
    let running = lock(&state.browser).is_some();
    if running && state.in_window(session) == visible {
      return Ok(());
    }
    if state.tabs.busy_elsewhere(session) || control::held_elsewhere(session) {
      return Err(BUSY_ELSEWHERE.into());
    }
    let agent = state.relaunch(data_dir, session, visible).map_err(|e| e.to_string())?;
    if visible {
      let _ = agent.tab.bring_to_front();
    }
    // Back to the panel: the panel starts a new stream itself (`browser_screen_start`).
    Ok(())
  })
  .await
}

/// Answers the JavaScript dialog of a tab, shown by the panel (`accept`: OK / leave the page, otherwise
/// Cancel / stay; `prompt_text` for a `prompt()`). The page stays blocked until this is called.
#[tauri::command]
pub async fn browser_dialog(
  app: AppHandle,
  conversation_id: String,
  tab: String,
  accept: bool,
  prompt_text: Option<String>,
) -> Result<(), String> {
  blocking(app, conversation_id, move |state, _, session| {
    panel_tab(state, session, &tab)?
      .handle_dialog(accept, prompt_text.as_deref())
      .map_err(|e| e.to_string())
  })
  .await
}

/// The error of [`BrowserState::open_tab`] at the limit, in words for the model.
pub(crate) fn tab_limit_text(e: BrowserError) -> BrowserError {
  match e {
    BrowserError::Action(code) if code == TAB_LIMIT => BrowserError::Action(format!(
      "this chat already has {MAX_TABS} tabs open, the most allowed: close one you no longer need with the \
       tab tool (action close), or reuse one with navigate"
    )),
    other => other,
  }
}

#[cfg(test)]
mod tests {
  use super::super::stop::never;
  use super::*;

  use std::sync::atomic::AtomicUsize;
  use std::time::Instant;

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
    let chat = Session::new("chat");
    let caller = Caller::Lane(crate::lane::Lane::MAIN);
    let t0 = Instant::now();

    // The agent opens a page; the panel opens a moment later (as BrowserDockButton does).
    let agent = {
      let (state, dir, chat) = (state.clone(), data_dir.clone(), chat.clone());
      std::thread::spawn(move || {
        let a = state.ensure(&dir, &chat, Some(caller)).unwrap();
        a.tab.navigate("https://www.aion-asa.com/")
      })
    };
    std::thread::sleep(Duration::from_millis(30));
    let events: Channel<ScreenEvent> = Channel::new(move |body| {
      println!("[{:>5} ms] event {:?}", t0.elapsed().as_millis(), body);
      Ok(())
    });
    let viewport = Viewport { width: 700, height: 800, scale: 1.0 };
    let info = start_blocking(&state, &data_dir, &chat, viewport, events).unwrap();
    println!("[{:>5} ms] panel started: {info:?}", t0.elapsed().as_millis());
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
      let tab = state.tabs.shown(&chat).unwrap().0;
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
    let tab = state.tabs.shown(&chat).unwrap().0;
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
    let tab = state.tabs.shown(&chat).unwrap().0;
    tab.navigate("https://www.google.com/").unwrap();
    let second = report("after cross-site navigation to google");
    tab.navigate("https://www.aion-asa.com/").unwrap();
    let third = report("after cross-site navigation back");

    // A relaunch (as "Apri nella finestra" does, here headless to headless so no window shows up
    // during tests) reopens the same page.
    state.relaunch(&data_dir, &chat, false).unwrap();
    let relaunched = state.tabs.shown(&chat).unwrap().0;
    let _ = relaunched.wait_for_text("AION", Duration::from_secs(10), &never);
    let url = relaunched.url_from_target().unwrap_or_default();
    println!("[{:>5} ms] after relaunch: {url}", t0.elapsed().as_millis());
    assert!(url.contains("aion-asa.com"), "{url}");
    assert!(lock(&state.cast).is_none(), "the panel's stream is stopped by the relaunch");
    let events: Channel<ScreenEvent> = Channel::new(|_| Ok(()));
    start_blocking(&state, &data_dir, &chat, viewport, events).unwrap();

    // Idle close (plan 1.2): never while the panel streams; once it is stopped the browser closes
    // and the next use starts it again on the page it showed.
    assert!(!state.close_if_idle(Duration::ZERO), "the panel is open");
    let generation = lock(&state.cast).as_ref().unwrap().generation;
    let cast = lock(&state.cast).take().filter(|a| a.generation == generation).unwrap();
    cast.stop();
    let pid = state.browser.lock().unwrap().as_ref().unwrap().pid();
    assert!(state.close_if_idle(Duration::ZERO), "nobody uses it");
    assert!(lock(&state.browser).is_none());
    let again = state.ensure(&data_dir, &chat, None).unwrap();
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
