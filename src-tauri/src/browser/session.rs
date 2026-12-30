//! Browser sessions: which tabs belong to which chat.
//!
//! Role: several chats answer at the same time and share one browser (one profile, so the user signs in
//! once), but each chat has a **group of tabs** of its own. This module owns the groups; everything that
//! needs a tab asks here: the agent's tools (`bridge.rs`), the panel (`commands.rs`) and the stream
//! (`screen.rs`). A chat can never reach the tab of another one: tab ids are looked up only inside the
//! group of who asks, and every command to Chrome names its own tab, so there is no "active tab", mouse
//! or keyboard to compete for.
//!
//! - A [`Session`] is the id of a chat. A side thread works in the group of the chat it was opened from
//!   (`store::side_threads::root_chat`); an automation run in the group of its own chat.
//! - In a group, the tab **shown** in the panel and the **current** tab of the agent are two things: the
//!   user may look at one page while the agent works on another. A turn starts on the shown tab ("look
//!   at this page"), and the panel follows the agent until the user picks a tab. A chat and its threads
//!   each have a current tab, because they can answer together.
//! - An entry may be **suspended**: its tab was closed to give memory back (or the browser was
//!   restarted) and only the address is kept. It opens again, with the same id, when somebody needs it.
//!   Addresses are kept in memory only, never on disk.
//!
//! [`Group`] is plain data and rules, generic over the tab so it is tested without a browser; [`Tabs`]
//! is the shared, locked collection; [`watch`] keeps it in step with what happens in the browser
//! (popups, titles, loads, dialogs, crashes), whether or not a panel is open.

use std::collections::HashMap;
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::json;

use super::cdp::{CdpClient, CdpEvent};
use super::screen::{self, Viewport};
use super::tab::Tab;
use crate::lane::Caller;

/// Most tabs a chat may open. Each is a page with its own memory, and up to four chats answer together.
/// Reaching it is an error for who asks: no tab is ever closed silently.
pub const MAX_TABS: usize = 5;

/// Popups opened by a page are kept beyond [`MAX_TABS`], because closing a sign-in window would break
/// the page that waits for it; past this number they are closed (pages that keep opening adverts).
const MAX_WITH_POPUPS: usize = 10;

/// After its last call an agent still counts as using the browser for this long: between two calls the
/// model is thinking, and restarting the browser then would pull the page from under it.
const AGENT_GRACE: Duration = Duration::from_secs(60);

/// How often the addresses and titles of the tabs are read again (see [`refresh_info`]).
const INFO_REFRESH: Duration = Duration::from_secs(2);

/// The chat a group of tabs belongs to (see the module docs). Never comes from the model.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Session(String);

impl Session {
  pub fn new(chat_id: impl Into<String>) -> Session {
    Session(chat_id.into())
  }
}

/// Number of a tab inside its group; written `t3` for the model and the UI.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TabId(u32);

impl std::fmt::Display for TabId {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    write!(f, "t{}", self.0)
  }
}

impl std::str::FromStr for TabId {
  type Err = ();
  fn from_str(text: &str) -> Result<TabId, ()> {
    text.trim().strip_prefix('t').and_then(|n| n.parse().ok()).map(TabId).ok_or(())
  }
}

impl Serialize for TabId {
  fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(self)
  }
}

/// What a group needs to know about a tab ([`Tab`], or a fake in the tests).
pub trait Handle: Clone {
  fn target_id(&self) -> &str;
  fn cdp_session(&self) -> &str;
}

impl Handle for Arc<Tab> {
  fn target_id(&self) -> &str {
    Tab::target_id(self)
  }
  fn cdp_session(&self) -> &str {
    Tab::session_id(self)
  }
}

/// A JavaScript dialog blocking a page, as the panel shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDialog {
  /// `alert`, `confirm`, `prompt` or `beforeunload`.
  pub dialog_type: String,
  pub message: String,
  /// Prefilled value of a `prompt()`.
  pub default_prompt: String,
}

/// One tab of a group.
#[derive(Clone, Debug)]
pub struct Entry<T> {
  pub id: TabId,
  /// `None` while suspended (see the module docs).
  pub tab: Option<T>,
  pub url: String,
  pub title: String,
  pub loading: bool,
  pub dialog: Option<PageDialog>,
  /// The page's renderer died; cleared when it loads again.
  pub crashed: bool,
  /// The tab whose page opened this one: where to go back when it closes.
  opener: Option<TabId>,
}

/// Why the agent's current tab is not the one of its previous call. It must be told: acting on the new
/// page as if it were the old one could press the wrong button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moved {
  /// Its tab was closed, by the user or by the page.
  Closed,
  /// Its page opened a new tab, which is now the current one.
  Popup,
  /// The user gave the browser back on another tab.
  ByUser,
}

/// The tabs of one chat.
pub struct Group<T> {
  tabs: Vec<Entry<T>>,
  next_id: u32,
  /// The tab of the panel. `Some` whenever there is a tab.
  shown: Option<TabId>,
  /// The user picked a tab during this turn: the panel stops following the agent.
  pinned: bool,
  /// Current tab of each pi working in the group, by [`Caller::index`].
  current: HashMap<usize, TabId>,
  /// Moves the callers have not been told about yet.
  moved: HashMap<usize, Moved>,
  /// Size of the panel that showed the group last, given to its new tabs too.
  viewport: Option<Viewport>,
  /// Agent calls in progress.
  calls: u32,
  last_agent: Option<Instant>,
  last_used: Option<Instant>,
  /// Counts the changes the UI is told about, so it can drop an event that arrives late.
  rev: u64,
}

impl<T> Default for Group<T> {
  fn default() -> Self {
    Group {
      tabs: Vec::new(),
      next_id: 1,
      shown: None,
      pinned: false,
      current: HashMap::new(),
      moved: HashMap::new(),
      viewport: None,
      calls: 0,
      last_agent: None,
      last_used: None,
      rev: 0,
    }
  }
}

impl<T: Handle> Group<T> {
  pub fn get(&self, id: TabId) -> Option<&Entry<T>> {
    self.tabs.iter().find(|e| e.id == id)
  }

  fn get_mut(&mut self, id: TabId) -> Option<&mut Entry<T>> {
    self.tabs.iter_mut().find(|e| e.id == id)
  }

  /// Position of the open tab with this CDP target id.
  fn position(&self, target_id: &str) -> Option<usize> {
    self.tabs.iter().position(|e| e.tab.as_ref().is_some_and(|t| t.target_id() == target_id))
  }

  pub fn is_full(&self) -> bool {
    self.tabs.len() >= MAX_TABS
  }

  /// Tab a caller works on, or the shown one for the panel (`None`).
  pub fn wanted(&self, who: Option<Caller>) -> Option<TabId> {
    who.and_then(|c| self.current.get(&c.index()).copied()).or(self.shown)
  }

  /// `who` works on tab `id` from now on, unless it has a current tab already. For an automation, whose
  /// turns are not announced: without a current tab it would not be told that it was moved.
  pub fn settle_on(&mut self, id: TabId, who: Option<Caller>) {
    if let Some(caller) = who {
      self.current.entry(caller.index()).or_insert(id);
    }
  }

  fn push(&mut self, tab: T, url: &str, opener: Option<TabId>) -> TabId {
    let id = TabId(self.next_id);
    self.next_id += 1;
    let after = opener.and_then(|o| self.tabs.iter().position(|e| e.id == o));
    let entry = Entry {
      id,
      tab: Some(tab),
      url: url.to_string(),
      title: String::new(),
      loading: true,
      dialog: None,
      crashed: false,
      opener,
    };
    // A popup sits next to the page that opened it, as in any browser.
    self.tabs.insert(after.map_or(self.tabs.len(), |i| i + 1), entry);
    id
  }

  /// Adds a tab opened on purpose, by the panel (`None`) or by a caller, which moves onto it.
  pub fn add(&mut self, tab: T, url: &str, who: Option<Caller>) -> TabId {
    let first = self.tabs.is_empty();
    let id = self.push(tab, url, None);
    self.select(id, who);
    // The first tab is nobody's choice: the panel follows the agent from there.
    self.pinned &= !first;
    id
  }

  /// Adds a tab opened by the page of `opener`. Whoever was on that page follows it, as a normal browser
  /// brings a new tab to the front. `None` when there are too many: the caller closes it.
  pub fn adopt(&mut self, opener: &str, tab: T, url: &str) -> Option<TabId> {
    let from = self.tabs[self.position(opener)?].id;
    if self.tabs.len() >= MAX_WITH_POPUPS {
      return None;
    }
    let id = self.push(tab, url, Some(from));
    if self.shown == Some(from) {
      self.shown = Some(id);
    }
    for (caller, current) in self.current.iter_mut().filter(|(_, c)| **c == from) {
      *current = id;
      self.moved.insert(*caller, Moved::Popup);
    }
    Some(id)
  }

  /// Moves the panel (`None`) or a caller to tab `id`; false when the group has no such tab.
  pub fn select(&mut self, id: TabId, who: Option<Caller>) -> bool {
    if self.get(id).is_none() {
      return false;
    }
    match who {
      None => {
        self.shown = Some(id);
        self.pinned = true;
      }
      Some(caller) => {
        self.current.insert(caller.index(), id);
        self.moved.remove(&caller.index());
        if !self.pinned {
          self.shown = Some(id);
        }
      }
    }
    true
  }

  /// Removes tab `id`. Whoever was on it goes to the tab that opened it, else to a neighbour (an open
  /// one if possible); the callers other than `by` will be told ([`Moved::Closed`]).
  pub fn remove(&mut self, id: TabId, by: Option<Caller>) -> Option<Entry<T>> {
    let index = self.tabs.iter().position(|e| e.id == id)?;
    let gone = self.tabs.remove(index);
    // The nearest one, the right-hand one first, as browsers do.
    let distance = |i: usize| if i < index { (index - 1 - i, 1) } else { (i - index, 0) };
    let next = gone.opener.filter(|o| self.get(*o).is_some()).or_else(|| {
      let closest = |open_only: bool| {
        (0..self.tabs.len())
          .filter(|i| !open_only || self.tabs[*i].tab.is_some())
          .min_by_key(|i| distance(*i))
          .map(|i| self.tabs[i].id)
      };
      closest(true).or_else(|| closest(false))
    });
    if self.shown == Some(id) {
      self.shown = next;
    }
    let on_it: Vec<usize> =
      self.current.iter().filter(|(_, c)| **c == id).map(|(caller, _)| *caller).collect();
    for caller in on_it {
      match next {
        Some(next) => self.current.insert(caller, next),
        None => self.current.remove(&caller),
      };
      if by.map(Caller::index) != Some(caller) {
        self.moved.insert(caller, Moved::Closed);
      }
    }
    Some(gone)
  }

  /// A prompt is about to be sent to `caller`: it starts on the tab the user is looking at, and the
  /// panel follows the agent again.
  pub fn begin_turn(&mut self, caller: Caller) {
    self.pinned = false;
    self.moved.remove(&caller.index());
    match self.shown {
      Some(shown) => self.current.insert(caller.index(), shown),
      None => self.current.remove(&caller.index()),
    };
  }

  /// The user gives the browser back: the agent goes on from the page they left on screen.
  pub fn give_back(&mut self) {
    self.pinned = false;
    let Some(shown) = self.shown else { return };
    for (caller, current) in self.current.iter_mut().filter(|(_, c)| **c != shown) {
      *current = shown;
      self.moved.insert(*caller, Moved::ByUser);
    }
  }

  /// Shows the tab `caller` works on, whatever the user picked: it needs them there (a handoff).
  pub fn show_current(&mut self, caller: Caller) {
    if let Some(id) = self.current.get(&caller.index()) {
      self.shown = Some(*id);
      self.pinned = false;
    }
  }

  /// Takes the open tabs out, keeping their addresses (see "suspended" in the module docs).
  fn suspend(&mut self) -> Vec<T> {
    self
      .tabs
      .iter_mut()
      .filter_map(|e| {
        e.loading = false;
        e.dialog = None;
        e.crashed = false;
        e.tab.take()
      })
      .collect()
  }

  fn has_open_tabs(&self) -> bool {
    self.tabs.iter().any(|e| e.tab.is_some())
  }

  /// An agent is using the group now, or was a moment ago.
  fn agent_busy(&self, now: Instant) -> bool {
    self.calls > 0 || self.last_agent.is_some_and(|t| now.duration_since(t) < AGENT_GRACE)
  }

  fn views(&self) -> Vec<TabView> {
    self
      .tabs
      .iter()
      .map(|e| TabView {
        id: e.id,
        title: e.title.clone(),
        url: e.url.clone(),
        loading: e.loading,
        shown: self.shown == Some(e.id),
        agent: self.current.values().any(|c| *c == e.id),
      })
      .collect()
  }
}

/// One tab as the UI shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TabView {
  pub id: TabId,
  pub title: String,
  pub url: String,
  pub loading: bool,
  pub shown: bool,
  /// An agent works on this tab, or did at its last turn.
  pub agent: bool,
}

/// The tab strip of a chat: payload of `browser://tabs` and answer of `browser_tabs_get`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TabsView {
  pub session: Session,
  /// Grows at every change of this group: an event with a lower number is older and is ignored.
  pub rev: u64,
  pub tabs: Vec<TabView>,
  /// [`MAX_TABS`], so the UI can say why "+" is off.
  pub limit: usize,
}

/// State of the shown tab, for the toolbar and the overlays of the panel.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ScreenState {
  pub tab: TabId,
  pub url: String,
  pub title: String,
  pub loading: bool,
  pub dialog: Option<PageDialog>,
  pub crashed: bool,
}

/// Receives the tab strip of a group each time it changes.
type OnChange = Box<dyn Fn(TabsView) + Send + Sync>;

/// Every group, shared by the commands, the tools, the stream and the watcher.
#[derive(Default)]
pub struct Tabs {
  groups: Mutex<HashMap<Session, Group<Arc<Tab>>>>,
  /// Chat each pi is answering, by [`Caller::index`]. Set before every prompt ([`Tabs::begin_turn`]).
  bound: Mutex<HashMap<usize, Session>>,
  /// Group of every target seen, also after it closed: a download can outlive the tab it came from.
  owners: Mutex<HashMap<String, Session>>,
  on_change: Mutex<Option<OnChange>>,
}

/// Locks a mutex, recovering from poisoning (a panicked thread must not brick the browser).
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Counts an agent call as in progress until dropped.
pub struct CallGuard {
  tabs: Arc<Tabs>,
  session: Session,
}

impl Drop for CallGuard {
  fn drop(&mut self) {
    self.tabs.with(&self.session, |g| {
      g.calls = g.calls.saturating_sub(1);
      g.last_agent = Some(Instant::now());
    });
  }
}

impl Tabs {
  /// Plugs in who is told about changes (the `browser://tabs` event). Called once by `lib.rs`.
  pub fn on_change(&self, notify: impl Fn(TabsView) + Send + Sync + 'static) {
    *lock(&self.on_change) = Some(Box::new(notify));
  }

  /// Runs `f` on a group (created if missing) and tells the UI if its tab strip changed. `f` must not
  /// talk to the browser: every other chat waits for this lock.
  pub fn with<R>(&self, session: &Session, f: impl FnOnce(&mut Group<Arc<Tab>>) -> R) -> R {
    let mut groups = lock(&self.groups);
    let group = groups.entry(session.clone()).or_default();
    let before = group.views();
    let result = f(group);
    let tabs = group.views();
    let changed = (tabs != before).then(|| {
      group.rev += 1;
      TabsView { session: session.clone(), rev: group.rev, tabs, limit: MAX_TABS }
    });
    drop(groups);
    if let Some(view) = changed
      && let Some(notify) = lock(&self.on_change).as_ref()
    {
      notify(view);
    }
    result
  }

  pub fn view(&self, session: &Session) -> TabsView {
    self.with(session, |g| TabsView {
      session: session.clone(),
      rev: g.rev,
      tabs: g.views(),
      limit: MAX_TABS,
    })
  }

  /// A prompt of chat `session` is about to go to `caller`.
  pub fn begin_turn(&self, caller: Caller, session: &Session) {
    lock(&self.bound).insert(caller.index(), session.clone());
    self.with(session, |g| g.begin_turn(caller));
  }

  /// The group a call of `caller` works in. `named` is the chat an automation's pi was started for: it
  /// serves only that one, while a lane moves from chat to chat. A caller nobody announced gets a
  /// group of its own rather than the tabs of some chat.
  pub fn session_of(&self, caller: Caller, named: Option<&str>) -> Session {
    if let (Caller::Automation, Some(chat)) = (caller, named) {
      return Session::new(chat);
    }
    lock(&self.bound).get(&caller.index()).cloned().unwrap_or_else(|| Session::new(caller.id()))
  }

  /// The shown tab and its state; `None` when the group has no tab open there.
  pub fn shown(&self, session: &Session) -> Option<(Arc<Tab>, ScreenState)> {
    self.with(session, |g| {
      let e = g.get(g.shown?)?;
      let state = ScreenState {
        tab: e.id,
        url: e.url.clone(),
        title: e.title.clone(),
        loading: e.loading,
        dialog: e.dialog.clone(),
        crashed: e.crashed,
      };
      Some((e.tab.clone()?, state))
    })
  }

  /// The open tab `id` of a group.
  pub fn open_tab(&self, session: &Session, id: TabId) -> Option<Arc<Tab>> {
    self.with(session, |g| g.get(id)?.tab.clone())
  }

  /// Remembers which group a target belongs to (see `owners`).
  pub fn own(&self, target_id: &str, session: &Session) {
    lock(&self.owners).insert(target_id.to_string(), session.clone());
  }

  /// Group of a page, by CDP target id, also when the tab is closed by now.
  pub fn owner(&self, target_id: &str) -> Option<Session> {
    lock(&self.owners).get(target_id).cloned()
  }

  /// Group of a page, by CDP session id.
  pub fn owner_of_cdp_session(&self, cdp_session: &str) -> Option<Session> {
    let groups = lock(&self.groups);
    let owns = |g: &Group<Arc<Tab>>| {
      g.tabs.iter().any(|e| e.tab.as_ref().is_some_and(|t| t.cdp_session() == cdp_session))
    };
    groups.iter().find(|(_, g)| owns(g)).map(|(s, _)| s.clone())
  }

  /// Every open tab with its group.
  pub fn all_open(&self) -> Vec<(Session, Arc<Tab>)> {
    let groups = lock(&self.groups);
    let open = |(s, g): (&Session, &Group<Arc<Tab>>)| {
      g.tabs.iter().filter_map(|e| Some((s.clone(), e.tab.clone()?))).collect::<Vec<_>>()
    };
    groups.iter().flat_map(open).collect()
  }

  /// Marks the group as used now; the idle time starts again.
  pub fn touch(&self, session: &Session) {
    self.with(session, |g| g.last_used = Some(Instant::now()));
  }

  /// Marks an agent call as in progress in the group.
  pub fn enter_call(self: &Arc<Self>, session: &Session) -> CallGuard {
    self.with(session, |g| g.calls += 1);
    CallGuard { tabs: self.clone(), session: session.clone() }
  }

  /// Another chat's agent is using the browser (see [`AGENT_GRACE`]).
  pub fn busy_elsewhere(&self, session: &Session) -> bool {
    let now = Instant::now();
    lock(&self.groups).iter().any(|(s, g)| s != session && g.agent_busy(now))
  }

  /// Groups with open tabs not used for `idle` and without a call in progress.
  pub fn idle_sessions(&self, idle: Duration) -> Vec<Session> {
    let now = Instant::now();
    let is_idle =
      |g: &Group<Arc<Tab>>| g.has_open_tabs() && g.calls == 0 && is_idle(g.last_used, now, idle);
    lock(&self.groups).iter().filter(|(_, g)| is_idle(g)).map(|(s, _)| s.clone()).collect()
  }

  pub fn any_open(&self) -> bool {
    lock(&self.groups).values().any(Group::has_open_tabs)
  }

  /// Suspends one group and closes its tabs.
  pub fn suspend(&self, session: &Session) {
    for tab in self.with(session, Group::suspend) {
      tab.close();
    }
  }

  /// Suspends every group without closing anything: the browser is gone, or is about to be closed.
  pub fn suspend_all(&self) {
    let sessions: Vec<Session> = lock(&self.groups).keys().cloned().collect();
    for session in sessions {
      self.with(&session, Group::suspend);
    }
    lock(&self.owners).clear();
  }

  /// Forgets a deleted chat and closes its tabs.
  pub fn forget(&self, session: &Session) {
    let gone = lock(&self.groups).remove(session);
    for tab in gone.into_iter().flat_map(|mut g| g.suspend()) {
      tab.close();
    }
  }

  /// Runs `f` on the entry of the open tab with this target id, if any.
  fn update(&self, target_id: &str, f: impl FnOnce(&mut Entry<Arc<Tab>>)) {
    let Some(session) = self.owner(target_id) else { return };
    self.with(&session, |g| {
      if let Some(i) = g.position(target_id) {
        f(&mut g.tabs[i]);
      }
    });
  }

  /// [`Tabs::update`] by CDP session, for the page events.
  fn update_page(&self, event: &CdpEvent, f: impl FnOnce(&mut Entry<Arc<Tab>>)) {
    let Some(cdp_session) = event.session_id.as_deref() else { return };
    let Some(session) = self.owner_of_cdp_session(cdp_session) else { return };
    self.with(&session, |g| {
      let entry =
        g.tabs.iter_mut().find(|e| e.tab.as_ref().is_some_and(|t| t.cdp_session() == cdp_session));
      if let Some(entry) = entry {
        f(entry);
      }
    });
  }
}

/// True when something was used before and not for `idle`.
fn is_idle(last_used: Option<Instant>, now: Instant, idle: Duration) -> bool {
  last_used.is_some_and(|t| now.duration_since(t) >= idle)
}

/// Follows a browser until it closes: keeps titles, loads, dialogs and crashes of every tab, adopts the
/// popups and drops the tabs that close. Needs `Target.setDiscoverTargets`. One thread per browser,
/// started by `commands.rs` right after the launch.
pub fn watch(tabs: Arc<Tabs>, client: &CdpClient) {
  let events = client.subscribe();
  let client = client.clone();
  std::thread::Builder::new()
    .name("browser-tabs".into())
    .spawn(move || {
      let mut refreshed = Instant::now();
      loop {
        match events.recv_timeout(INFO_REFRESH) {
          Ok(event) => handle(&tabs, &client, &event),
          Err(RecvTimeoutError::Timeout) => {}
          // The browser closed. Its tabs are suspended by the next use (`commands.rs`), which knows
          // whether another browser has started meanwhile.
          Err(RecvTimeoutError::Disconnected) => return,
        }
        if refreshed.elapsed() >= INFO_REFRESH && tabs.any_open() {
          refresh_info(&tabs, &client);
          refreshed = Instant::now();
        }
      }
    })
    .expect("failed to spawn the browser tabs thread");
}

/// Reads the address and title of every tab. Chrome does not always report a new title (measured on
/// Chrome 159: a page that sets it while loading keeps the address as title), and never says when a page
/// changes it later by itself.
fn refresh_info(tabs: &Tabs, client: &CdpClient) {
  let targets = client.call_with_timeout("Target.getTargets", json!({}), None, INFO_REFRESH);
  for info in targets.iter().flat_map(|t| t["targetInfos"].as_array()).flatten() {
    set_info(tabs, info);
  }
}

/// Stores the address and title of a tab from a CDP `TargetInfo`.
fn set_info(tabs: &Tabs, info: &serde_json::Value) {
  // A tab that reopens is blank for a moment: keep the address it is going to.
  if info["type"] != "page" || info["url"] == "about:blank" {
    return;
  }
  tabs.update(info["targetId"].as_str().unwrap_or_default(), |e| {
    e.url = info["url"].as_str().unwrap_or_default().to_string();
    e.title = info["title"].as_str().unwrap_or_default().to_string();
  });
}

/// Applies one browser event to the groups; events of tabs that are not ours are ignored.
fn handle(tabs: &Arc<Tabs>, client: &CdpClient, event: &CdpEvent) {
  let params = &event.params;
  let text = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_string();
  match event.method.as_str() {
    "Target.targetInfoChanged" => set_info(tabs, &params["targetInfo"]),
    // The main frame's id is the target id: subframe loads do not toggle the spinner.
    "Page.frameStartedLoading" => {
      tabs.update(params["frameId"].as_str().unwrap_or_default(), |e| {
        e.loading = true;
        e.crashed = false;
      });
    }
    "Page.frameStoppedLoading" => {
      let frame = params["frameId"].as_str().unwrap_or_default();
      if tabs.owner(frame).is_some() {
        tabs.update(frame, |e| e.loading = false);
        refresh_info(tabs, client);
      }
    }
    "Page.javascriptDialogOpening" => tabs.update_page(event, |e| {
      e.dialog = Some(PageDialog {
        dialog_type: params["type"].as_str().unwrap_or("alert").to_string(),
        message: text(&params["message"]),
        default_prompt: text(&params["defaultPrompt"]),
      });
    }),
    "Page.javascriptDialogClosed" => tabs.update_page(event, |e| e.dialog = None),
    "Inspector.targetCrashed" => tabs.update_page(event, |e| e.crashed = true),
    "Target.targetCreated" if params["targetInfo"]["type"] == "page" => {
      let info = &params["targetInfo"];
      let Some(opener) = info["openerId"].as_str() else { return };
      // A page opened by one of ours (link with target=_blank, window.open, sign-in popup).
      let Some(session) = tabs.owner(opener) else { return };
      let target_id = text(&info["targetId"]);
      // Before attaching: a download that starts in the new tab must find its chat at once.
      tabs.own(&target_id, &session);
      let popup = match Tab::attach(client, target_id.clone()) {
        Ok(tab) => Arc::new(tab),
        // Usually closed already: a link that only starts a download opens a tab for an instant.
        Err(e) => return log::debug!("agent browser: new tab not attached: {e}"),
      };
      if let Some(viewport) = tabs.with(&session, |g| g.viewport)
        && let Err(e) = screen::apply_viewport(&popup, viewport)
      {
        log::debug!("agent browser: new tab not sized: {e}");
      }
      if tabs.with(&session, |g| g.adopt(opener, popup, &text(&info["url"]))).is_none() {
        log::info!("agent browser: a page opened too many tabs, the last one was closed");
        let _ = client.notify("Target.closeTarget", json!({ "targetId": target_id }), None);
        return;
      }
      // What happened between its creation and now was not seen (the events above need the entry).
      let popup =
        tabs.with(&session, |g| g.position(&target_id).and_then(|i| g.tabs[i].tab.clone()));
      if popup.is_some_and(|t| t.is_loaded()) {
        tabs.update(&target_id, |e| e.loading = false);
      }
      refresh_info(tabs, client);
    }
    "Target.targetDestroyed" => {
      let target_id = params["targetId"].as_str().unwrap_or_default();
      let Some(session) = tabs.owner(target_id) else { return };
      tabs.with(&session, |g| {
        if let Some(i) = g.position(target_id) {
          g.remove(g.tabs[i].id, None);
        }
      });
    }
    _ => {}
  }
}

impl Group<Arc<Tab>> {
  pub fn viewport(&self) -> Option<Viewport> {
    self.viewport
  }

  pub fn set_viewport(&mut self, viewport: Viewport) {
    self.viewport = Some(viewport);
  }

  /// Puts a new tab behind the suspended entry `id`.
  pub fn resume(&mut self, id: TabId, tab: Arc<Tab>) {
    if let Some(entry) = self.get_mut(id) {
      entry.tab = Some(tab);
      entry.loading = true;
    }
  }

  /// Takes the news of a move of `caller`, if any (see [`Moved`]).
  pub fn take_moved(&mut self, caller: Caller) -> Option<Moved> {
    self.moved.remove(&caller.index())
  }

  pub fn entries(&self) -> &[Entry<Arc<Tab>>] {
    &self.tabs
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::lane::Lane;

  const CHAT: Caller = Caller::Lane(Lane::MAIN);
  const THREAD: Caller = Caller::Lane(Lane::SIDE_1);

  /// A tab without a browser: only its target id.
  #[derive(Clone, Debug, PartialEq)]
  struct Fake(&'static str);
  impl Handle for Fake {
    fn target_id(&self) -> &str {
      self.0
    }
    fn cdp_session(&self) -> &str {
      self.0
    }
  }

  /// A group with the given tabs, opened by the user: the last one is shown.
  fn group(targets: &[&'static str]) -> (Group<Fake>, Vec<TabId>) {
    let mut g = Group::default();
    let ids = targets.iter().map(|t| g.add(Fake(t), "https://a.it/", None)).collect();
    (g, ids)
  }

  fn order(g: &Group<Fake>) -> Vec<&str> {
    g.tabs.iter().map(|e| e.tab.as_ref().map_or("-", |t| t.0)).collect()
  }

  /// Scenario: ids are written `t3` and read back; anything else the model may send is refused.
  #[test]
  fn tab_ids_round_trip() {
    assert_eq!("t3".parse(), Ok(TabId(3)));
    assert_eq!(TabId(3).to_string(), "t3");
    for bad in ["3", "t", "t-1", "tab3", ""] {
      assert!(bad.parse::<TabId>().is_err(), "{bad}");
    }
  }

  /// Scenario: the agent starts from the page the user is looking at, and the panel follows the tabs
  /// it opens; once the user picks a tab the panel stays there, and the agent keeps its own.
  #[test]
  fn panel_follows_the_agent_until_the_user_picks() {
    let (mut g, ids) = group(&["a", "b"]);
    g.select(ids[0], None);
    g.begin_turn(CHAT);
    assert_eq!(g.wanted(Some(CHAT)), Some(ids[0]));
    let c = g.add(Fake("c"), "", Some(CHAT));
    assert_eq!((g.shown, g.wanted(Some(CHAT))), (Some(c), Some(c)));
    g.select(ids[1], None);
    let d = g.add(Fake("d"), "", Some(CHAT));
    assert_eq!((g.shown, g.wanted(Some(CHAT))), (Some(ids[1]), Some(d)));
    // The next turn starts from what the user looks at.
    g.begin_turn(CHAT);
    assert_eq!(g.wanted(Some(CHAT)), Some(ids[1]));
  }

  /// Scenario: a chat and its side thread answer together in the same group: a thread that changes tab
  /// does not move the chat.
  #[test]
  fn chat_and_thread_have_their_own_current_tab() {
    let (mut g, ids) = group(&["a", "b"]);
    g.begin_turn(CHAT);
    g.begin_turn(THREAD);
    g.select(ids[0], Some(THREAD));
    assert_eq!(g.wanted(Some(CHAT)), Some(ids[1]));
    assert_eq!(g.wanted(Some(THREAD)), Some(ids[0]));
  }

  /// Scenario: a page opens a popup: who was on that page follows it and is told; when it closes they
  /// go back to the page. A caller on another tab is not touched.
  #[test]
  fn popup_is_followed_and_left() {
    let (mut g, ids) = group(&["a", "b"]);
    g.select(ids[0], None);
    g.begin_turn(CHAT);
    g.select(ids[1], Some(THREAD));
    g.select(ids[0], None);
    let popup = g.adopt("a", Fake("p"), "").unwrap();
    assert_eq!(order(&g), ["a", "p", "b"], "next to the page that opened it");
    assert_eq!((g.shown, g.wanted(Some(CHAT))), (Some(popup), Some(popup)));
    assert_eq!(g.moved.remove(&CHAT.index()), Some(Moved::Popup));
    assert_eq!((g.wanted(Some(THREAD)), g.moved.len()), (Some(ids[1]), 0));
    g.remove(popup, None);
    assert_eq!((g.shown, g.wanted(Some(CHAT))), (Some(ids[0]), Some(ids[0])));
    assert_eq!(g.moved.get(&CHAT.index()), Some(&Moved::Closed));
    assert!(g.adopt("elsewhere", Fake("x"), "").is_none(), "a page of another group");
  }

  /// Scenario: popups are accepted beyond the limit of the tabs opened on purpose, but not forever.
  #[test]
  fn limits() {
    let (mut g, _) = group(&["1", "2", "3", "4"]);
    assert!(!g.is_full());
    g.add(Fake("5"), "", None);
    assert!(g.is_full());
    for _ in MAX_TABS..MAX_WITH_POPUPS {
      assert!(g.adopt("1", Fake("p"), "").is_some());
    }
    assert!(g.adopt("1", Fake("p"), "").is_none());
  }

  /// Scenario: the user closes the tab the agent works on: the agent goes to a neighbour and is told,
  /// while a tab it closes itself is no news. Closing the last tab leaves nobody anywhere.
  #[test]
  fn closing_tells_who_was_there() {
    let (mut g, ids) = group(&["a", "b", "c"]);
    g.select(ids[1], None);
    g.begin_turn(CHAT);
    g.remove(ids[1], None);
    assert_eq!(g.wanted(Some(CHAT)), Some(ids[2]));
    assert_eq!(g.moved.remove(&CHAT.index()), Some(Moved::Closed));
    g.remove(ids[2], Some(CHAT));
    assert_eq!((g.wanted(Some(CHAT)), g.moved.len()), (Some(ids[0]), 0));
    g.remove(ids[0], None);
    assert_eq!((g.shown, g.wanted(Some(CHAT))), (None, None));
    assert!(g.remove(ids[0], None).is_none(), "already gone");
  }

  /// Scenario: the user takes the browser, moves to another tab and gives it back: the agent goes on
  /// from there and is told, so it does not press a button of the previous page.
  #[test]
  fn give_back_continues_from_the_shown_tab() {
    let (mut g, ids) = group(&["a", "b"]);
    g.begin_turn(CHAT);
    g.select(ids[0], None);
    g.give_back();
    assert_eq!(g.wanted(Some(CHAT)), Some(ids[0]));
    assert_eq!(g.moved.remove(&CHAT.index()), Some(Moved::ByUser));
    g.give_back();
    assert!(g.moved.is_empty(), "nothing moved this time");
  }

  /// Scenario: suspended tabs keep id, address and order; when one closes, an open neighbour is
  /// preferred to a suspended one.
  #[test]
  fn suspended_tabs_stay_in_the_group() {
    let (mut g, ids) = group(&["a", "b", "c", "d"]);
    assert_eq!(g.suspend().len(), 4);
    assert!(!g.has_open_tabs());
    assert_eq!(g.get(ids[0]).unwrap().url, "https://a.it/");
    assert_eq!(g.shown, Some(ids[3]));
    g.get_mut(ids[0]).unwrap().tab = Some(Fake("a"));
    g.remove(ids[3], None);
    assert_eq!(g.shown, Some(ids[0]));
  }

  /// Scenario: two chats: each lane works in the group of the chat it answers, also after it moved to
  /// another chat; an automation in the one of its run; an unknown caller in nobody's.
  #[test]
  fn callers_reach_only_their_chat() {
    let tabs = Tabs::default();
    let (a, b) = (Session::new("a"), Session::new("b"));
    tabs.begin_turn(CHAT, &a);
    tabs.begin_turn(THREAD, &b);
    assert_eq!((tabs.session_of(CHAT, None), tabs.session_of(THREAD, None)), (a, b.clone()));
    // A lane cannot name a chat: only its binding counts.
    assert_eq!(tabs.session_of(THREAD, Some("a")), b);
    tabs.begin_turn(CHAT, &b);
    assert_eq!(tabs.session_of(CHAT, None), b);
    assert_eq!(tabs.session_of(Caller::Automation, Some("run")), Session::new("run"));
    assert_eq!(tabs.session_of(Caller::Automation, None), Session::new("automation"));
  }

  /// Scenario: the browser may be restarted for one chat only if no other agent is using it, or was a
  /// moment ago.
  #[test]
  fn busy_elsewhere_counts_only_the_others() {
    let tabs = Arc::new(Tabs::default());
    let (a, b) = (Session::new("a"), Session::new("b"));
    let call = tabs.enter_call(&a);
    assert!(tabs.busy_elsewhere(&b) && !tabs.busy_elsewhere(&a));
    drop(call);
    assert!(tabs.busy_elsewhere(&b), "still in the middle of its turn");
    tabs.with(&a, |g| g.last_agent = Some(Instant::now() - AGENT_GRACE));
    assert!(!tabs.busy_elsewhere(&b));
  }

  /// Scenario: a group is idle only after the idle time, and not before its first use.
  #[test]
  fn idle_rule() {
    let (now, idle) = (Instant::now(), Duration::from_secs(60));
    let earlier = |secs| now.checked_sub(Duration::from_secs(secs));
    assert!(is_idle(earlier(61), now, idle));
    assert!(!is_idle(earlier(59), now, idle));
    assert!(!is_idle(None, now, idle), "never used");
  }
}
