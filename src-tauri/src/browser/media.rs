//! Videos and audio players of the agent tab: finding them, reading their state, starting and
//! pausing them. Behind the `video` tool (`mcp.rs` → `bridge.rs`) and the video lines of `snapshot`.
//!
//! Why a dedicated module: a `<video>` without native controls has no role the accessibility outline
//! can turn into a clickable line, and players often live in an iframe, which the outline of the
//! page does not enter. The model then saw a page with a "Video" heading and nothing to click, and
//! told the user the site had no usable control (a training site, December 2026).
//!
//! How it works:
//! - [`find`] lists the media elements of the page **and of its frames**. Frames in the page's own
//!   process come with the page's `DOMSnapshot`; frames of other sites run in another process and
//!   need a CDP session of their own, opened for the duration of one call ([`FrameSessions`]);
//! - [`play`] starts the player, then **checks that the position really moves**: the model must not
//!   tell the user a video started because a call returned. An element that has its data is asked to
//!   play. One that waits for its player to fetch the video (Vimeo, YouTube and every streaming player:
//!   see [`MediaState::needs_player`]) gets a real mouse click in the middle, as a person would do,
//!   because `play()` on the element does not tell the player to load anything: it then reads as
//!   "playing" at 0:00 forever (a training site with Vimeo lessons, December 2026). The click is sent
//!   only if what is under the pointer belongs to the player and the safety rules allow it.
//!
//! On purpose there is no way to seek or to change the speed: courses that require watching a video
//! forbid skipping, and AION must not work around that. The site's own controls stay available to the
//! `click` tool when the page exposes them.
//!
//! The page scripts are fixed strings written by us, never text from the model.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

use super::BrowserError;
use super::policy::{self, ElementInfo};
use super::stop::{self, StopCheck};
use super::tab::{ELEMENT_INFO_JS, Rect, Tab};

/// Longest wait for one command of this module. Much shorter than the default: a frame that does not
/// answer (busy, or blocked by a dialog) must not hold up a snapshot of the page.
const CALL_WAIT: Duration = Duration::from_secs(5);
/// Total time [`find`] may spend: pages with many frames get a partial list instead of a slow tool.
const FIND_BUDGET: Duration = Duration::from_secs(8);
/// How deep frames of other sites are followed (page → embed → player is common; more is ads).
const MAX_FRAME_DEPTH: usize = 3;
/// Most media elements listed: feeds with autoplaying clips can have dozens.
const MAX_MEDIA: usize = 10;
/// Smallest box (CSS pixels) of a frame or video worth looking at: excludes tracking pixels and
/// decorative clips, not real players.
const MIN_WIDTH: f64 = 100.0;
const MIN_HEIGHT: f64 = 50.0;
/// How long playback may take to really start (buffering) after asking for it.
const START_WAIT: Duration = Duration::from_secs(6);
/// Interval between two readings of the position while waiting for the start.
const POLL: Duration = Duration::from_millis(250);
/// After playback started, how long to wait before checking that the page did not pause it again.
const STAY_WAIT: Duration = Duration::from_millis(800);
/// Time a player gets to build its video element after the click that loads it.
const LOAD_AFTER_CLICK: Duration = Duration::from_millis(1000);
/// How long a player may stay paused after a click before the click counts as lost.
const CLICK_WAIT: Duration = Duration::from_millis(2500);
/// Clicks tried on a player. More than one because right after the page opens the player is drawn
/// before it listens to the mouse, and the first click is lost. A new click is sent only while the
/// video is paused: on a playing one it would pause it.
const MAX_CLICKS: usize = 3;
/// `HTMLMediaElement.readyState` from which there is something to show (`HAVE_CURRENT_DATA`) and
/// from which playback can go on (`HAVE_FUTURE_DATA`).
const HAVE_CURRENT_DATA: u8 = 2;
const HAVE_FUTURE_DATA: u8 = 3;

/// Page script: state of a media element, as a [`MediaState`]. `this` is the element.
const STATE_JS: &str = r#"function () {
  const r = this.getBoundingClientRect();
  return {
    audio: this.tagName === 'AUDIO',
    paused: this.paused, ended: this.ended, muted: this.muted,
    position: this.currentTime,
    duration: Number.isFinite(this.duration) ? this.duration : null,
    hasSource: !!(this.currentSrc || this.srcObject),
    scripted: !!this.srcObject || this.currentSrc.startsWith('blob:'),
    ready: this.readyState,
    error: this.error ? (this.error.message || `code ${this.error.code}`).slice(0, 120) : null,
    width: r.width, height: r.height,
    visible: r.width > 0 && r.height > 0
      && (!this.checkVisibility || this.checkVisibility({ checkVisibilityCSS: true })),
  };
}"#;

/// Page script: asks a media element to play; returns the name of the browser's error, or null. The
/// promise of `play()` can stay pending for as long as the video buffers, hence the race.
const PLAY_JS: &str = r#"function () {
  let started;
  try { started = Promise.resolve(this.play()); } catch (e) { return String(e.name || e); }
  return Promise.race([
    started.then(() => null, (e) => String(e.name || e)),
    new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
  ]);
}"#;

/// Page script: pauses a media element.
const PAUSE_JS: &str = "function () { this.pause(); }";

/// Page script run on a frame element with a point of the framed document: the same point in the
/// document that holds the frame, and whether the frame is what is in front there (not a banner).
const FRAME_POINT_JS: &str = r#"function (x, y) {
  const r = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const px = r.left + this.clientLeft + parseFloat(style.paddingLeft || 0) + x;
  const py = r.top + this.clientTop + parseFloat(style.paddingTop || 0) + y;
  const root = this.getRootNode();
  const hit = (root.elementFromPoint ? root : document).elementFromPoint(px, py);
  return { x: px, y: py, front: hit === this, width: r.width, height: r.height };
}"#;

/// Page script (completed by [`hit_js`]): what a click in the middle of the player would hit.
/// `belongs` is true for the video itself, for an element that contains it, and for something laid
/// over it that is no bigger than the player (its play button or control layer). A cookie banner or
/// a popup covering the video extends past it and does not belong.
const HIT_JS: &str = r#"function () {
  const r = this.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  let hit = document.elementFromPoint(x, y);
  while (hit && hit !== this && hit.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (!hit) return { x, y, belongs: false, element: {} };
  const b = hit.getBoundingClientRect();
  const mx = r.width * 0.1, my = r.height * 0.1;
  const within = b.left >= r.left - mx && b.right <= r.right + mx
    && b.top >= r.top - my && b.bottom <= r.bottom + my;
  return { x, y, belongs: hit === this || hit.contains(this) || within, element: (__INFO__).call(hit) };
}"#;

/// [`HIT_JS`] with the element description the safety rules read.
fn hit_js() -> String {
  HIT_JS.replace("__INFO__", ELEMENT_INFO_JS)
}

/// State of a media element, read from the page ([`STATE_JS`]).
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct MediaState {
  pub audio: bool,
  pub paused: bool,
  pub ended: bool,
  pub muted: bool,
  /// Seconds from the start.
  pub position: f64,
  /// Length in seconds; `None` when unknown (not loaded yet) or endless (live).
  pub duration: Option<f64>,
  /// A source is set; false for players that load the video on the first click.
  pub has_source: bool,
  /// The data is fed by the player's script (Media Source, `blob:`), not loaded by the browser.
  pub scripted: bool,
  /// `HTMLMediaElement.readyState`: 0 nothing loaded … 4 enough to play through.
  pub ready: u8,
  /// Error reported by the browser for this media (network, unsupported format).
  pub error: Option<String>,
  pub width: f64,
  pub height: f64,
  pub visible: bool,
}

impl MediaState {
  /// Worth showing to the model: something the user can see, or anything already playing.
  fn relevant(&self) -> bool {
    let sized = self.audio || (self.width >= MIN_WIDTH && self.height >= MIN_HEIGHT);
    !self.paused || (self.visible && sized)
  }

  /// Only the player's own play button can start it: there is no source yet, or the source is fed by
  /// a script that has not delivered the video. The browser cannot load either by itself, so
  /// `play()` would leave the element "not paused" and still.
  fn needs_player(&self) -> bool {
    !self.has_source || (self.scripted && self.ready < HAVE_CURRENT_DATA)
  }

  /// Asked to play but without data to go on: the picture is still, whatever `paused` says.
  fn stalled(&self) -> bool {
    !self.paused && !self.ended && self.ready < HAVE_FUTURE_DATA
  }
}

/// A DOM node together with the CDP session that can reach it (frames of other sites have their own).
#[derive(Debug, Clone, PartialEq)]
struct Place {
  session: String,
  node: i64,
}

/// A media element of the page or of one of its frames. Valid while the [`Found`] it came from is
/// alive: its session is closed with it.
#[derive(Debug, Clone)]
pub struct Media {
  place: Place,
  /// The frame elements that contain it, outermost first; empty in the page itself.
  frames: Vec<Place>,
  /// Host of the document that holds it (`player.vimeo.com`), for the safety rules and the model.
  pub host: String,
  pub state: MediaState,
}

/// The media elements of a tab, with the frame sessions that reach them.
pub struct Found<'a> {
  pub media: Vec<Media>,
  /// Kept only for its `Drop`: closes the frame sessions.
  _sessions: FrameSessions<'a>,
}

/// CDP sessions opened on the frames of other sites, closed on drop: nothing stays attached between
/// two tool calls. Every [`find`] opens its own, so two overlapping ones do not close each other's.
struct FrameSessions<'a> {
  tab: &'a Tab,
  ids: Vec<String>,
}

impl Drop for FrameSessions<'_> {
  fn drop(&mut self) {
    for id in &self.ids {
      let _ = self.tab.client().notify("Target.detachFromTarget", json!({ "sessionId": id }), None);
    }
  }
}

/// Lists the media elements of the page and of its frames, in page order (the page first, then the
/// frames of other sites). The position in the list is the number the model uses.
///
/// Only the ones a user would notice are listed; when there are none, hidden ones are, because some
/// players keep the video hidden until it starts.
pub fn find(tab: &Tab) -> Result<Found<'_>, BrowserError> {
  let mut sessions = FrameSessions { tab, ids: Vec::new() };
  let mut media = Vec::new();
  let deadline = Instant::now() + FIND_BUDGET;
  scan(&mut sessions, tab.session_id(), &[], 0, deadline, &mut media)?;
  if media.iter().any(|m| m.state.relevant()) {
    media.retain(|m| m.state.relevant());
  }
  media.truncate(MAX_MEDIA);
  Ok(Found { media, _sessions: sessions })
}

/// Adds to `out` the media elements of the documents reachable from `session`, then those of the
/// frames of other sites inside them. `frames` are the frame elements leading to this session.
fn scan(
  sessions: &mut FrameSessions<'_>,
  session: &str,
  frames: &[Place],
  depth: usize,
  deadline: Instant,
  out: &mut Vec<Media>,
) -> Result<(), BrowserError> {
  let tab = sessions.tab;
  let snapshot =
    call(tab, session, "DOMSnapshot.captureSnapshot", json!({ "computedStyles": [] }))?;
  let nodes = media_nodes(&snapshot);
  let place = |node: i64| Place { session: session.to_string(), node };
  let chain = |inner: &[i64]| {
    let mut all = frames.to_vec();
    all.extend(inner.iter().map(|n| place(*n)));
    all
  };
  for node in &nodes.media {
    // An element that vanished meanwhile is skipped, not an error.
    let Ok(state) = read_state(tab, &place(node.id)) else { continue };
    out.push(Media {
      place: place(node.id),
      frames: chain(&node.frames),
      host: policy::host_of(&node.url),
      state,
    });
  }
  if nodes.remote_frames.is_empty() || depth >= MAX_FRAME_DEPTH {
    return Ok(());
  }

  // The browser lists the frames of every tab. Asking this session for the element that holds a
  // frame only succeeds for frames placed directly in its documents: the others are skipped.
  let targets = tab.client().call_with_timeout("Target.getTargets", json!({}), None, CALL_WAIT)?;
  let targets = targets["targetInfos"].as_array().map(Vec::as_slice).unwrap_or_default();
  for target in targets.iter().filter(|t| t["type"] == "iframe") {
    if Instant::now() >= deadline {
      break;
    }
    let frame_id = &target["targetId"];
    let Ok(owner) = call(tab, session, "DOM.getFrameOwner", json!({ "frameId": frame_id })) else {
      continue;
    };
    let owner = owner["backendNodeId"].as_i64();
    let Some(frame) = nodes.remote_frames.iter().find(|f| Some(f.id) == owner) else { continue };
    // Tracking and advertising frames are mostly tiny: do not spend time on them.
    let big_enough = run(tab, &place(frame.id), FRAME_POINT_JS, vec![json!(0), json!(0)], false)
      .is_ok_and(|b| {
        b["width"].as_f64() >= Some(MIN_WIDTH) && b["height"].as_f64() >= Some(MIN_HEIGHT)
      });
    if !big_enough {
      continue;
    }
    let attach = json!({ "targetId": frame_id, "flatten": true });
    let Ok(attached) =
      tab.client().call_with_timeout("Target.attachToTarget", attach, None, CALL_WAIT)
    else {
      continue;
    };
    let Some(child) = attached["sessionId"].as_str() else { continue };
    sessions.ids.push(child.to_string());
    let mut inner = frame.frames.clone();
    inner.push(frame.id);
    // One frame that does not answer must not hide the others.
    if let Err(e) = scan(sessions, child, &chain(&inner), depth + 1, deadline, out) {
      log::debug!("agent browser: frame not scanned for media: {e}");
    }
  }
  Ok(())
}

/// An element found in a `DOMSnapshot`.
#[derive(Debug, PartialEq)]
struct Node {
  /// `backendDOMNodeId`.
  id: i64,
  /// Frame elements that contain it within the same snapshot, outermost first.
  frames: Vec<i64>,
  /// Address of its document.
  url: String,
}

/// Result of [`media_nodes`].
#[derive(Debug, Default, PartialEq)]
struct Nodes {
  media: Vec<Node>,
  /// Frames whose document is not in the snapshot: other sites, in another process.
  remote_frames: Vec<Node>,
}

/// Finds the media elements and the frames in the result of `DOMSnapshot.captureSnapshot`.
///
/// `DOMSnapshot` is used, not `DOM.getDocument`: its lists are flat, while a deeply nested page as a
/// JSON tree passes the parser's nesting limit; and it includes closed shadow roots, where web
/// component players keep their `<video>`.
fn media_nodes(snapshot: &Value) -> Nodes {
  let strings = snapshot["strings"].as_array().map(Vec::as_slice).unwrap_or_default();
  let text = |index: &Value| {
    index.as_u64().and_then(|i| strings.get(i as usize)).and_then(Value::as_str).unwrap_or_default()
  };
  let documents = snapshot["documents"].as_array().map(Vec::as_slice).unwrap_or_default();
  let mut found = Nodes::default();
  // Documents still to read with the frames leading to them; a framed document is listed only by the
  // frame that holds it, so every document is read once.
  let mut queue = vec![(0usize, Vec::<i64>::new())];
  let mut read = vec![false; documents.len()];
  while let Some((index, frames)) = queue.pop() {
    let Some(document) = documents.get(index) else { continue };
    if std::mem::replace(&mut read[index], true) {
      continue;
    }
    let nodes = &document["nodes"];
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let framed: HashMap<u64, u64> = list(&nodes["contentDocumentIndex"]["index"])
      .iter()
      .zip(list(&nodes["contentDocumentIndex"]["value"]).iter())
      .filter_map(|(node, doc)| Some((node.as_u64()?, doc.as_u64()?)))
      .collect();
    let names = nodes["nodeName"].as_array().map(Vec::as_slice).unwrap_or_default();
    for (i, name) in names.iter().enumerate() {
      let name = text(name);
      let is_media = name.eq_ignore_ascii_case("VIDEO") || name.eq_ignore_ascii_case("AUDIO");
      let is_frame = name.eq_ignore_ascii_case("IFRAME") || name.eq_ignore_ascii_case("FRAME");
      if !is_media && !is_frame {
        continue;
      }
      let Some(id) = nodes["backendNodeId"][i].as_i64() else { continue };
      if is_frame && let Some(inner) = framed.get(&(i as u64)) {
        let mut chain = frames.clone();
        chain.push(id);
        queue.push((*inner as usize, chain));
        continue;
      }
      let node = Node { id, frames: frames.clone(), url: text(&document["documentURL"]).into() };
      if is_media { found.media.push(node) } else { found.remote_frames.push(node) }
    }
  }
  found
}

/// Outcome of [`play`].
#[derive(Debug, Clone, PartialEq)]
pub enum Playback {
  /// The position is moving.
  Playing(MediaState),
  /// Not paused, but the position does not move yet (slow network).
  Buffering(MediaState),
  /// It started, then the page paused it again.
  PausedByPage(MediaState),
  /// It did not start; the browser's or the player's reason when known.
  NotStarted(Option<String>),
}

/// Starts the media number `index` of `found` and waits until it really plays (module docs).
///
/// `may_click` judges the element a click on the player would hit; the click is skipped when it says
/// no. Playback continues after this returns. [`BrowserError::Stopped`] when the chat is stopped
/// meanwhile: nothing more is tried, and a video that already started goes on.
pub fn play(
  tab: &Tab,
  found: &Found<'_>,
  index: usize,
  may_click: &dyn Fn(&ElementInfo) -> bool,
  stopped: StopCheck,
) -> Result<Playback, BrowserError> {
  let media = &found.media[index];
  let mut reason = None;
  if !media.state.needs_player() {
    match ask_to_play(tab, media, &mut reason, stopped)? {
      Playback::NotStarted(_) => {}
      // The browser loads this one itself: it is slow, and a click could only pause it.
      Playback::Buffering(state) if !state.scripted => return Ok(Playback::Buffering(state)),
      // A scripted player that got no data: its script did not notice, the click below tells it.
      Playback::Buffering(_) => {}
      started => return Ok(started),
    }
  }

  // The click may replace the video element, so every round looks at the page again. The first round
  // uses what the caller already found.
  let mut again: Option<Found<'_>> = None;
  for _ in 0..MAX_CLICKS {
    let current = match &again {
      Some(found) => pick(found, index),
      None => Some(media),
    };
    let Some(current) = current else { break };
    // "Not paused" but still, after an earlier `play()`: a click would be taken as a pause.
    if !read_state(tab, &current.place)?.paused {
      pause(tab, current)?;
    }
    if !click_player(tab, current, may_click)? {
      break;
    }
    stop::sleep(LOAD_AFTER_CLICK, stopped)?;
    let after = find(tab)?;
    if let Some(now) = pick(&after, index) {
      match wait_until_playing(tab, &now.place, CLICK_WAIT, stopped)? {
        Playback::NotStarted(_) => {}
        started => return Ok(started),
      }
    }
    again = Some(after);
  }

  // Last resort for a player that cannot be clicked, or that ignores clicks on the picture.
  let last = match &again {
    Some(found) => pick(found, index),
    None => Some(media),
  };
  if let Some(last) = last
    && read_state(tab, &last.place)?.has_source
  {
    match ask_to_play(tab, last, &mut reason, stopped)? {
      // Still no data: report it as not started, and do not leave it falsely "playing".
      Playback::Buffering(state) if state.scripted && state.stalled() => {
        pause(tab, last)?;
      }
      Playback::NotStarted(_) => {}
      started => return Ok(started),
    }
  }
  Ok(Playback::NotStarted(reason))
}

/// The element to follow after a click: the one that plays, or the same number as before.
fn pick<'f>(found: &'f Found<'_>, index: usize) -> Option<&'f Media> {
  found.media.iter().find(|m| !m.state.paused).or_else(|| found.media.get(index))
}

/// Calls `play()` on the element and waits for the outcome. When it does not start, `reason` gets the
/// error of the media or of the browser.
fn ask_to_play(
  tab: &Tab,
  media: &Media,
  reason: &mut Option<String>,
  stopped: StopCheck,
) -> Result<Playback, BrowserError> {
  // `true`: counts as the user's gesture, or the browser refuses to start a video with sound.
  let refused = run(tab, &media.place, PLAY_JS, vec![], true)?.as_str().map(String::from);
  let outcome = wait_until_playing(tab, &media.place, START_WAIT, stopped)?;
  if matches!(outcome, Playback::NotStarted(_)) {
    *reason = read_state(tab, &media.place)?.error.or(refused);
  }
  Ok(outcome)
}

/// Pauses a media element and returns its state.
pub fn pause(tab: &Tab, media: &Media) -> Result<MediaState, BrowserError> {
  run(tab, &media.place, PAUSE_JS, vec![], true)?;
  read_state(tab, &media.place)
}

/// Watches the position for up to [`START_WAIT`]. Playing means it moved forward twice in a row, so a
/// single jump (a player restoring the last position) is not mistaken for playback. A media still
/// paused after `paused_wait` is given up earlier: nothing is starting it.
fn wait_until_playing(
  tab: &Tab,
  place: &Place,
  paused_wait: Duration,
  stopped: StopCheck,
) -> Result<Playback, BrowserError> {
  let started = Instant::now();
  let deadline = Instant::now() + START_WAIT;
  let mut last = read_state(tab, place)?;
  let mut moves = 0;
  while Instant::now() < deadline {
    stop::sleep(POLL, stopped)?;
    let state = read_state(tab, place)?;
    moves = if !state.paused && state.position > last.position { moves + 1 } else { 0 };
    last = state;
    if moves >= 2 {
      stop::sleep(STAY_WAIT, stopped)?;
      let state = read_state(tab, place)?;
      // A clip shorter than the wait may be over by now: it did play.
      let playing = !state.paused || state.ended;
      return Ok(if playing { Playback::Playing(state) } else { Playback::PausedByPage(state) });
    }
    // A media the browser cannot play will not start by waiting.
    if last.error.is_some() || (last.paused && started.elapsed() >= paused_wait) {
      break;
    }
  }
  let stuck = last.paused || !last.has_source || last.error.is_some();
  Ok(if stuck { Playback::NotStarted(None) } else { Playback::Buffering(last) })
}

/// Clicks the middle of the player with real mouse events. Returns false, without clicking, when
/// something that is not the player is in front of it, here or in a page that frames it, or when
/// `may_click` refuses the element under the pointer.
fn click_player(
  tab: &Tab,
  media: &Media,
  may_click: &dyn Fn(&ElementInfo) -> bool,
) -> Result<bool, BrowserError> {
  scroll_into_view(tab, media);
  let hit = run(tab, &media.place, &hit_js(), vec![], false)?;
  let element: ElementInfo = serde_json::from_value(hit["element"].clone())
    .map_err(|e| BrowserError::Protocol(format!("player element: {e}")))?;
  if hit["belongs"] != true || !may_click(&element) {
    return Ok(false);
  }
  let (Some(mut x), Some(mut y)) = (hit["x"].as_f64(), hit["y"].as_f64()) else {
    return Ok(false);
  };
  // From the innermost frame out: translate the point, and check each frame is not covered.
  for frame in media.frames.iter().rev() {
    let point = run(tab, frame, FRAME_POINT_JS, vec![json!(x), json!(y)], false)?;
    let (Some(px), Some(py)) = (point["x"].as_f64(), point["y"].as_f64()) else {
      return Ok(false);
    };
    if point["front"] != true {
      return Ok(false);
    }
    (x, y) = (px, py);
  }
  tab.click_at(x, y)?;
  Ok(true)
}

/// Box of the player in the page's viewport, scrolled into view: outlined on the agent screen before
/// acting. `None` when it cannot be computed (the outline is only a courtesy).
pub fn box_of(tab: &Tab, media: &Media) -> Option<Rect> {
  scroll_into_view(tab, media);
  let origin = "function () { const r = this.getBoundingClientRect(); return [r.left, r.top]; }";
  let corner = run(tab, &media.place, origin, vec![], false).ok()?;
  let (mut x, mut y) = (corner[0].as_f64()?, corner[1].as_f64()?);
  for frame in media.frames.iter().rev() {
    let point = run(tab, frame, FRAME_POINT_JS, vec![json!(x), json!(y)], false).ok()?;
    (x, y) = (point["x"].as_f64()?, point["y"].as_f64()?);
  }
  Some(Rect { x, y, width: media.state.width, height: media.state.height })
}

/// Scrolls the frames, outermost first, then the player itself. Best effort: a hidden element cannot
/// be scrolled to, and playing it does not need it.
fn scroll_into_view(tab: &Tab, media: &Media) {
  for place in media.frames.iter().chain([&media.place]) {
    let params = json!({ "backendNodeId": place.node });
    let _ = call(tab, &place.session, "DOM.scrollIntoViewIfNeeded", params);
  }
}

/// One line per media element for the model, numbered from 1 (the `number` of the `video` tool).
pub fn describe_all(media: &[Media], page_host: &str) -> Vec<String> {
  let line = |(i, m): (usize, &Media)| {
    let kind = if m.state.audio { "audio" } else { "video" };
    let frame = if m.host.is_empty() || m.host == page_host {
      String::new()
    } else {
      format!(" (player of {})", m.host)
    };
    format!("{kind} {}{frame}: {}", i + 1, describe_state(&m.state))
  };
  media.iter().enumerate().map(line).collect()
}

/// State in words: `paused at 3:59 of 12:52`.
pub fn describe_state(state: &MediaState) -> String {
  let what = match state {
    MediaState { error: Some(error), .. } => return format!("cannot be played ({error})"),
    MediaState { ended: true, .. } => "finished",
    // Before "playing": without a source, an element asked to play is not paused, yet plays nothing.
    MediaState { has_source: false, .. } => return "not loaded yet, loads when played".into(),
    // Not "playing": the model would believe it and wait for a video that stands still.
    state if state.stalled() => "not advancing, waiting for data",
    MediaState { paused: false, .. } => "playing",
    _ => "paused",
  };
  let length = state.duration.map(|d| format!(" of {}", clock(d))).unwrap_or_default();
  let muted = if state.muted { ", muted" } else { "" };
  format!("{what} at {}{length}{muted}", clock(state.position))
}

/// Seconds as `m:ss` or `h:mm:ss`, as players show them.
fn clock(seconds: f64) -> String {
  let total = seconds.max(0.0) as u64;
  let (h, m, s) = (total / 3600, total / 60 % 60, total % 60);
  if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
}

/// Which element the model means: its `number` (from 1) when given; otherwise, to pause, the one
/// that is playing; otherwise the biggest, which on a page with one real player and a few clips is
/// the one the user is talking about. `None` when the number does not exist or there is no media.
pub fn choose(media: &[Media], number: Option<u64>, to_pause: bool) -> Option<usize> {
  if let Some(number) = number {
    let index = usize::try_from(number).ok()?.checked_sub(1)?;
    return (index < media.len()).then_some(index);
  }
  let area = |m: &Media| m.state.width * m.state.height;
  let rank = |m: &Media| (to_pause && !m.state.paused, m.state.visible, area(m));
  // `max_by` keeps the last of equals: go backwards, so the first on the page wins.
  let best = media
    .iter()
    .enumerate()
    .rev()
    .max_by(|(_, a), (_, b)| rank(a).partial_cmp(&rank(b)).unwrap_or(std::cmp::Ordering::Equal));
  best.map(|(i, _)| i)
}

/// Reads the state of a media element.
fn read_state(tab: &Tab, place: &Place) -> Result<MediaState, BrowserError> {
  serde_json::from_value(run(tab, place, STATE_JS, vec![], false)?)
    .map_err(|e| BrowserError::Protocol(format!("media state: {e}")))
}

/// Sends a command to one of the tab's sessions (the page or a frame).
fn call(tab: &Tab, session: &str, method: &str, params: Value) -> Result<Value, BrowserError> {
  Ok(tab.client().call_with_timeout(method, params, Some(session), CALL_WAIT)?)
}

/// Runs one of our fixed scripts with the node as `this` and returns its value. `gesture` makes the
/// page see it as caused by the user.
fn run(
  tab: &Tab,
  place: &Place,
  function: &str,
  arguments: Vec<Value>,
  gesture: bool,
) -> Result<Value, BrowserError> {
  let object =
    call(tab, &place.session, "DOM.resolveNode", json!({ "backendNodeId": place.node }))?;
  let result = call(
    tab,
    &place.session,
    "Runtime.callFunctionOn",
    json!({
      "objectId": object.pointer("/object/objectId"),
      "functionDeclaration": function,
      "arguments": arguments.into_iter().map(|v| json!({ "value": v })).collect::<Vec<_>>(),
      "returnByValue": true,
      "awaitPromise": true,
      "userGesture": gesture,
    }),
  )?;
  if let Some(details) = result.get("exceptionDetails") {
    return Err(BrowserError::Script(details["text"].as_str().unwrap_or("exception").into()));
  }
  Ok(result.pointer("/result/value").cloned().unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A visible media element of the page with the given state.
  fn media(state: MediaState) -> Media {
    Media {
      place: Place { session: "s".into(), node: 1 },
      frames: vec![],
      host: "corsi.example".into(),
      state: MediaState { visible: true, has_source: true, ready: 4, ..state },
    }
  }

  /// Scenario: a page with a video, a same-site frame holding another video, and a frame of another
  /// site. Both videos are found with the frames leading to them; the other site's frame is reported
  /// as one to attach to.
  #[test]
  fn finds_media_in_page_and_frames() {
    let snapshot = json!({
      "strings": ["https://corsi.example/", "https://corsi.example/player", "DIV", "VIDEO", "IFRAME"],
      "documents": [
        { "documentURL": 0, "nodes": {
          "nodeName": [2, 3, 4, 4], "backendNodeId": [10, 11, 12, 13],
          "contentDocumentIndex": { "index": [2], "value": [1] } } },
        { "documentURL": 1, "nodes": { "nodeName": [2, 3], "backendNodeId": [20, 21] } },
      ],
    });
    let page = "https://corsi.example/".to_string();
    assert_eq!(
      media_nodes(&snapshot),
      Nodes {
        media: vec![
          Node { id: 11, frames: vec![], url: page.clone() },
          Node { id: 21, frames: vec![12], url: "https://corsi.example/player".into() },
        ],
        remote_frames: vec![Node { id: 13, frames: vec![], url: page }],
      }
    );
    assert_eq!(media_nodes(&json!({})), Nodes::default(), "an empty answer is not an error");
  }

  /// Scenario: the model reads the state the way a player shows it, with where the player comes from
  /// when it is another site.
  #[test]
  fn describes_state_in_words() {
    let lesson = media(MediaState {
      paused: true,
      position: 239.7,
      duration: Some(772.0),
      ..Default::default()
    });
    let live = Media {
      host: "player.example".into(),
      ..media(MediaState { muted: true, position: 3725.0, ..Default::default() })
    };
    assert_eq!(
      describe_all(&[lesson, live], "corsi.example"),
      [
        "video 1: paused at 3:59 of 12:52",
        "video 2 (player of player.example): playing at 1:02:05, muted",
      ]
    );
    let lazy = MediaState { paused: true, ..Default::default() };
    assert_eq!(describe_state(&lazy), "not loaded yet, loads when played");
  }

  /// Scenario: a Vimeo lesson just opened. Its stream has no data, so only the player's button can
  /// start it, and once `play()` was called on it the model must not read "playing". A plain file in
  /// the same condition is loaded by the browser and needs no click.
  #[test]
  fn tells_a_still_stream_from_a_playing_one() {
    let stream = MediaState { has_source: true, scripted: true, ..Default::default() };
    assert!(stream.needs_player());
    assert_eq!(describe_state(&stream), "not advancing, waiting for data at 0:00");
    assert!(!MediaState { ready: 4, ..stream.clone() }.needs_player(), "it has its data");
    assert!(!MediaState { scripted: false, ..stream.clone() }.needs_player(), "a plain file");
    assert!(!MediaState { paused: true, ..stream }.stalled(), "paused is not stuck");
  }

  /// Scenario: without a number the biggest player is meant, but pausing means the one that plays;
  /// a number that is not in the list matches nothing.
  #[test]
  fn chooses_the_player_the_user_means() {
    let sized = |width: f64, paused: bool| {
      media(MediaState { width, height: 100.0, paused, ..Default::default() })
    };
    let all = [sized(200.0, false), sized(800.0, true), sized(800.0, true)];
    assert_eq!(choose(&all, None, false), Some(1));
    assert_eq!(choose(&all, None, true), Some(0));
    assert_eq!(choose(&all, Some(3), false), Some(2));
    assert_eq!(choose(&all, Some(0), false), None);
    assert_eq!(choose(&all, Some(4), false), None);
    assert_eq!(choose(&[], None, false), None);
  }
}
