//! One browser tab driven by the shell: navigation, snapshot, the page actions of the agent
//! (click, type, select, keys, scroll, wait) and evaluation.
//!
//! A [`Tab`] owns a flattened CDP session attached to one page target (`Target.attachToTarget`
//! with `flatten: true`): every page-level command is sent with that `sessionId`. It also keeps the
//! reference map of its latest snapshot, so a `click` on e3 acts on the element the model saw.
//!
//! These are the building blocks of the agent tools (`navigate`, `snapshot`,
//! `click`, ...); the tool layer (`bridge.rs`) runs the safety rules (`policy.rs`) before
//! calling them. Actions use real input events (mouse, keyboard, `Input.insertText`), not scripts
//! that set values, so pages behave as with a person; the few page scripts here are fixed strings
//! written by us, never text from the model.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::BrowserError;
use super::cdp::{CdpClient, CdpError, CdpEvent, wait_for_event};
use super::control::PageSample;
use super::policy::ElementInfo;
use super::snapshot::{Snapshot, build_snapshot};
use super::stop::{self, StopCheck};

/// After an action, how long the page must stay without a main-frame load before it counts as
/// settled (a click that navigates starts loading within a few hundred milliseconds).
const SETTLE_QUIET: Duration = Duration::from_millis(400);
/// Longest wait for a page to finish loading after an action; past it the agent gets the page as it
/// is (it can wait more with the `wait` tool).
const SETTLE_MAX: Duration = Duration::from_secs(10);
/// How long an input event may wait for the page to handle it (see [`Tab::input`]).
const INPUT_WAIT: Duration = Duration::from_secs(2);
/// Longest `wait` the model may ask for.
pub const WAIT_MAX: Duration = Duration::from_secs(15);

/// Page script (fixed, ours) run on an element to describe it for the safety rules: returns an
/// [`ElementInfo`]. `this` is the element.
pub(super) const ELEMENT_INFO_JS: &str = r#"function () {
  // A click on a label inside a control (e.g. the text of a button, picked from a text line of
  // the snapshot) acts on the control: describe the control, so the safety rules see it.
  const el = this && this.nodeType === 1
    ? (this.closest('a[href], button, input, select, textarea, [role=button], [role=link], [role=menuitem], [role=option], [role=tab]') || this)
    : null;
  if (!el) return {};
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') || '').toLowerCase();
  const form = el.form || el.closest('form');
  // A <label> that wraps its control also contains the control's text (a select's options):
  // keep only the label's own text.
  const labelEl = el.labels && el.labels[0];
  const label = labelEl ? ([...labelEl.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim()
    || labelEl.innerText) : '';
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const aria = clean(el.getAttribute('aria-label'));
  const raw = aria || (tag === 'input' || tag === 'textarea' || tag === 'select' ? label : '')
    || el.innerText || (tag === 'input' && ['submit', 'button'].includes(type) ? el.value : '')
    || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder') || el.getAttribute('name') || '';
  // A page can name a control for screen readers differently from what it shows ("Filtra" on an
  // "Elimina account" button, a prompt-injection trick): keep both, so the rules see either.
  const shown = tag === 'input' || tag === 'textarea' || tag === 'select' ? '' : clean(el.innerText);
  const differs = aria && shown && !aria.toLowerCase().includes(shown.toLowerCase())
    && !shown.toLowerCase().includes(aria.toLowerCase());
  const text = clean(differs ? `${aria} / ${shown}` : raw).slice(0, 100);
  // Fields that ask for a secret without saying so with `type=password` (a PIN, an OTP, a
  // "password" text field): the agent never types those either, the user does (handoff).
  const hints = [el.getAttribute('name'), el.id, el.getAttribute('placeholder'), label, aria].join(' ').toLowerCase();
  const secretField = tag === 'input' && ['', 'text', 'tel', 'number'].includes(type)
    && /passw|parola d.ordine|\bpin\b|\botp\b|codice di verifica|codice di sicurezza|verification code|one-time code|security code/.test(hints);
  const submits = !!form && ((tag === 'button' && (type === '' || type === 'submit'))
    || (tag === 'input' && (type === 'submit' || type === 'image')));
  const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();
  return {
    tag, inputType: type, role, text,
    href: tag === 'a' ? (el.getAttribute('href') === null ? '' : el.href) : '',
    inForm: !!form,
    formMethod: form ? (form.getAttribute('method') || 'get').toLowerCase() : '',
    submits,
    password: type === 'password' || auto.includes('password') || auto === 'one-time-code' || secretField,
    search: type === 'search' || role === 'searchbox' || !!el.closest('search, [role=search]'),
    multiline: tag === 'textarea' || el.getAttribute('aria-multiline') === 'true',
  };
}"#;

/// Page script (fixed, ours) run on the click target with the element under the pointer: may the
/// click go ahead? See [`Tab::check_in_front`].
const IN_FRONT_JS: &str = r#"function (hit) {
  const el = hit && (hit.nodeType === 1 ? hit : hit.parentElement);
  if (!el) return { ok: true };
  // Content of a frame: the top page's hit test stops at the frame element.
  if (el.ownerDocument !== this.ownerDocument && /^(IFRAME|FRAME)$/.test(el.tagName)) return { ok: true };
  if (this === el || this.contains(el)) return { ok: true };
  const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [role=button], [role=link], '
    + '[role=menuitem], [role=option], [role=tab], [role=checkbox], [role=radio], [role=switch]';
  const control = this.closest(INTERACTIVE);
  if (control && control === el.closest(INTERACTIVE)) return { ok: true };
  // A styled control whose label sits on top of it (custom checkboxes): the label acts on it.
  if (this.labels && [...this.labels].some((l) => l.contains(el))) return { ok: true };
  const what = String(el.getAttribute('aria-label') || el.innerText || el.tagName.toLowerCase())
    .replace(/\s+/g, ' ').trim().slice(0, 60);
  return { ok: false, what };
}"#;

/// Page script (fixed, ours) that picks an option of a `<select>` by its visible text (exact, then
/// by value, then by contained text) and fires the events a user's choice fires. Returns
/// `{chosen}` or `{options}` (the available texts) when nothing matches.
const SELECT_OPTION_JS: &str = r#"function (choice) {
  if (this.tagName !== 'SELECT') return { notSelect: true };
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = norm(choice);
  const options = [...this.options];
  const text = (o) => norm(o.label || o.text);
  const option = options.find((o) => text(o) === wanted) || options.find((o) => norm(o.value) === wanted)
    || options.find((o) => text(o).includes(wanted));
  if (!option) return { options: options.map((o) => (o.label || o.text).trim()).slice(0, 50) };
  this.focus();
  this.value = option.value;
  option.selected = true;
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return { chosen: (option.label || option.text).trim() };
}"#;

/// Page script (fixed, ours) that selects the current content of a text field or editable area, so
/// the next `Input.insertText` replaces it instead of appending.
const SELECT_CONTENT_JS: &str = r#"function () {
  if (typeof this.select === 'function') { try { this.select(); return; } catch (e) {} }
  if (this.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(this);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
}"#;

/// Page script (fixed, ours) describing what the page asks of the user, for the handoff
/// (`control.rs`): visible password / one-time-code fields and CAPTCHAs. Returns a [`PageSample`].
const PAGE_SAMPLE_JS: &str = r#"(() => {
  const visible = (el) => el.getClientRects().length > 0
    && (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  const any = (selector) => [...document.querySelectorAll(selector)].some(visible);
  const otpName = /otp|2fa|totp|mfa|one.?time|verification.?code|security.?code|codice/i;
  const otp = any('input[autocomplete="one-time-code"]')
    || [...document.querySelectorAll('input:not([type=hidden]):not([type=password])')]
      .some((el) => visible(el) && otpName.test(`${el.name} ${el.id} ${el.getAttribute('aria-label') || ''}`));
  return {
    url: location.href,
    loading: document.readyState === 'loading',
    password: any('input[type=password]'),
    otp,
    captcha: any('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile'),
  };
})()"#;

/// Longest wait for [`Tab::sample`]: a page blocked by a JavaScript dialog does not answer, and the
/// handoff poll must not stall on it.
const SAMPLE_WAIT: Duration = Duration::from_secs(2);

/// A box on the page, in CSS pixels of the viewport (the coordinates of input events and of the
/// screen stream), used to show the user what the agent acts on.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Rect {
  pub x: f64,
  pub y: f64,
  pub width: f64,
  pub height: f64,
}

/// What happened on the page right after an action ([`Tab::settle`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settled {
  /// The page URL changed (new page, or a single-page app route): old references are invalid.
  pub navigated: bool,
  /// A JavaScript dialog opened (`alert`, `confirm`, ...); the page waits for the user to answer it
  /// in the Browser panel. Holds its message.
  pub dialog: Option<String>,
  /// The page was still loading when the wait ended.
  pub still_loading: bool,
}

/// A JavaScript dialog open on the page, as the agent saw it open ([`Tab::settle`]).
#[derive(Debug, Clone, PartialEq)]
pub struct OpenDialog {
  /// `alert`, `confirm`, `prompt` or `beforeunload`.
  pub kind: String,
  pub message: String,
}

/// JPEG quality of [`Tab::screenshot`]: readable text at a fraction of the PNG size (a model
/// request carries the image as base64).
const SCREENSHOT_QUALITY: u8 = 70;

/// How a screenshot may take: the page renders off screen, but a busy page answers late.
const SCREENSHOT_WAIT: Duration = Duration::from_secs(10);

/// How long a navigation may take to reach the `load` lifecycle event.
pub const NAVIGATION_TIMEOUT: Duration = Duration::from_secs(30);

/// A page target with its CDP session.
pub struct Tab {
  client: CdpClient,
  target_id: String,
  session_id: String,
  /// References of the latest snapshot (`e1` → backendDOMNodeId).
  refs: Mutex<HashMap<String, i64>>,
  /// The JavaScript dialog an agent action opened and nobody answered yet: what the `dialog`
  /// tool answers, and what the safety rules judge.
  dialog: Mutex<Option<OpenDialog>>,
}

impl Tab {
  /// Opens a new tab on `about:blank`, attaches to it and enables the domains the tools use, then
  /// navigates to `url` (unless it is `about:blank`).
  pub fn open(client: &CdpClient, url: &str) -> Result<Tab, BrowserError> {
    let tab = Tab::open_blank(client, false)?;
    if url != "about:blank" {
      tab.navigate(url)?;
    }
    Ok(tab)
  }

  /// Opens a new tab on `about:blank`, ready to use. `behind`: do not bring it to the front of the
  /// window, for a browser whose window the user is looking at.
  pub fn open_blank(client: &CdpClient, behind: bool) -> Result<Tab, BrowserError> {
    let params = json!({ "url": "about:blank", "background": behind });
    let created = client.call("Target.createTarget", params, None)?;
    Tab::attach(client, str_field(&created, "targetId")?)
  }

  /// Attaches to an existing page target (e.g. a popup or a `target=_blank` tab the page opened)
  /// with a flattened session and enables the domains the shell relies on.
  pub fn attach(client: &CdpClient, target_id: String) -> Result<Tab, BrowserError> {
    let attached = client.call(
      "Target.attachToTarget",
      json!({ "targetId": target_id, "flatten": true }),
      None,
    )?;
    let session_id = str_field(&attached, "sessionId")?;
    let tab = Tab {
      client: client.clone(),
      target_id,
      session_id,
      refs: Mutex::new(HashMap::new()),
      dialog: Mutex::new(None),
    };
    // Headless browsers: pages must see the normal Chrome user agent (see `Browser::launch`). Set
    // before anything loads in a tab we open; a popup the page opened may have sent its first
    // request already, with the headless name.
    if let Some(user_agent) = client.user_agent_override() {
      tab.call("Emulation.setUserAgentOverride", user_agent)?;
    }
    // Several tabs work at the same time and at most one is in front. Without this Chrome treats the
    // others as hidden: they stop painting, and every click waits for a frame that never comes (2 s
    // each, measured on Chrome 159). With it each page behaves as the focused one (carets and `:focus`
    // too), also when a popup covers it. See `real_parallel_tabs_probe`.
    tab.call("Emulation.setFocusEmulationEnabled", json!({ "enabled": true }))?;
    tab.call("Page.enable", json!({}))?;
    // Lifecycle events carry the loaderId, which lets `navigate` wait for *its* load and not for a
    // late `load` of the previous document.
    tab.call("Page.setLifecycleEventsEnabled", json!({ "enabled": true }))?;
    // Inspector events report a crashed renderer (`Inspector.targetCrashed`), shown by the screen.
    tab.call("Inspector.enable", json!({}))?;
    // No window, no Chrome file picker: the shell shows the system one (`files.rs`).
    if client.intercepts_file_chooser() {
      tab.call("Page.setInterceptFileChooserDialog", json!({ "enabled": true }))?;
    }
    Ok(tab)
  }

  /// CDP target id of the tab (used to close it or to bring it to front).
  pub fn target_id(&self) -> &str {
    &self.target_id
  }

  /// Flattened CDP session id: page events carry it (the agent screen filters frames with it).
  pub fn session_id(&self) -> &str {
    &self.session_id
  }

  /// The browser connection, for commands on the sessions of the page's frames (`media.rs`).
  pub(super) fn client(&self) -> &CdpClient {
    &self.client
  }

  /// Sends a page-level command on this tab's session. Crate-internal: the agent screen uses it for
  /// screencast and input; raw CDP is never exposed to the UI or the model.
  pub(crate) fn call(&self, method: &str, params: Value) -> Result<Value, BrowserError> {
    Ok(self.client.call(method, params, Some(&self.session_id))?)
  }

  /// Sends a page-level command and waits at most `timeout` for the answer.
  pub(crate) fn call_with_timeout(
    &self,
    method: &str,
    params: Value,
    timeout: std::time::Duration,
  ) -> Result<Value, BrowserError> {
    Ok(self.client.call_with_timeout(method, params, Some(&self.session_id), timeout)?)
  }

  /// Sends a page-level command without waiting for the answer (see [`CdpClient::notify`]).
  pub(crate) fn notify(&self, method: &str, params: Value) -> Result<(), BrowserError> {
    Ok(self.client.notify(method, params, Some(&self.session_id))?)
  }

  /// Starts a navigation and returns as soon as the browser accepted it, without waiting for
  /// `load`: for the address bar, where the user watches the page arrive (ad-heavy sites can take
  /// tens of seconds to fire `load` while being usable much earlier).
  pub fn navigate_started(&self, url: &str) -> Result<(), BrowserError> {
    let result = self.call("Page.navigate", json!({ "url": url }))?;
    if let Some(error) = result.get("errorText").and_then(Value::as_str) {
      return Err(BrowserError::Navigation(format!("{url}: {error}")));
    }
    self.refs.lock().unwrap_or_else(|e| e.into_inner()).clear();
    Ok(())
  }

  /// Asks the browser to open `url` without waiting for anything: Chrome answers a navigation only when
  /// the site does. For the first page of a tab, opened while the whole browser is locked. Commands
  /// sent later are handled after it, so a navigation of the agent replaces this one.
  pub fn navigate_detached(&self, url: &str) -> Result<(), BrowserError> {
    self.notify("Page.navigate", json!({ "url": url }))
  }

  /// True when the document has finished loading; false also when the page does not answer quickly.
  pub fn is_loaded(&self) -> bool {
    let params = json!({ "expression": "document.readyState", "returnByValue": true });
    self
      .call_with_timeout("Runtime.evaluate", params, SAMPLE_WAIT)
      .is_ok_and(|r| r["result"]["value"] == "complete")
  }

  /// Answers the JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) open on the
  /// page: `accept` = OK / leave, otherwise Cancel / stay. `prompt_text` fills a `prompt()`.
  pub fn handle_dialog(&self, accept: bool, prompt_text: Option<&str>) -> Result<(), BrowserError> {
    let mut params = json!({ "accept": accept });
    if let Some(text) = prompt_text {
      params["promptText"] = json!(text);
    }
    // Whatever the outcome, the dialog the agent saw is gone (answered here, by the user in the
    // panel, or closed by the page): a stale one must not be judged or answered again.
    self.dialog.lock().unwrap_or_else(|e| e.into_inner()).take();
    self.call("Page.handleJavaScriptDialog", params)?;
    Ok(())
  }

  /// The tab's URL as the browser knows it, without asking the page (which a dialog blocks).
  pub fn url_from_target(&self) -> Option<String> {
    let info =
      self.client.call("Target.getTargetInfo", json!({ "targetId": self.target_id }), None).ok()?;
    info["targetInfo"]["url"].as_str().map(String::from)
  }

  /// The JavaScript dialog an agent action opened, if it is still unanswered.
  pub fn open_dialog(&self) -> Option<OpenDialog> {
    self.dialog.lock().unwrap_or_else(|e| e.into_inner()).clone()
  }

  /// A JPEG of what the tab shows (the viewport), base64-encoded, for models that see images.
  pub fn screenshot(&self) -> Result<String, BrowserError> {
    let shot = self.client.call_with_timeout(
      "Page.captureScreenshot",
      json!({ "format": "jpeg", "quality": SCREENSHOT_QUALITY }),
      Some(&self.session_id),
      SCREENSHOT_WAIT,
    )?;
    str_field(&shot, "data")
  }

  /// Moves through the tab history by `delta` entries (-1 back, +1 forward). No-op at either end.
  pub fn go_history(&self, delta: i64) -> Result<(), BrowserError> {
    let history = self.call("Page.getNavigationHistory", json!({}))?;
    let current = history["currentIndex"].as_i64().unwrap_or(0);
    let entries = history["entries"].as_array().map(Vec::as_slice).unwrap_or_default();
    let target = usize::try_from(current + delta).ok().and_then(|i| entries.get(i));
    if let Some(entry_id) = target.and_then(|e| e["id"].as_i64()) {
      self.call("Page.navigateToHistoryEntry", json!({ "entryId": entry_id }))?;
    }
    Ok(())
  }

  /// Reloads the page (like F5).
  pub fn reload(&self) -> Result<(), BrowserError> {
    self.call("Page.reload", json!({}))?;
    Ok(())
  }

  /// Moves/resizes the OS window that contains this tab (`bounds`: CDP `Browser.Bounds`, e.g.
  /// `{left, top, width, height}`). Used to bring the off-screen window on screen and back.
  pub fn set_window_bounds(&self, bounds: Value) -> Result<(), BrowserError> {
    let window = self.client.call(
      "Browser.getWindowForTarget",
      json!({ "targetId": self.target_id }),
      None,
    )?;
    let window_id = window["windowId"].clone();
    // A window must be in the "normal" state before its bounds can change.
    self.client.call(
      "Browser.setWindowBounds",
      json!({ "windowId": window_id, "bounds": { "windowState": "normal" } }),
      None,
    )?;
    self.client.call(
      "Browser.setWindowBounds",
      json!({ "windowId": window_id, "bounds": bounds }),
      None,
    )?;
    Ok(())
  }

  /// Navigates to `url` and waits for the `load` event of the new document.
  ///
  /// Fails with [`BrowserError::Navigation`] when the browser reports a network error (DNS,
  /// refused connection, ...). Same-document navigations (only the `#fragment` changes) return as
  /// soon as the browser accepts them, as they produce no new loader.
  pub fn navigate(&self, url: &str) -> Result<(), BrowserError> {
    self.navigate_unless_stopped(url, &stop::never)
  }

  /// [`Tab::navigate`] for the agent: ends with [`BrowserError::Stopped`] when the chat is stopped.
  ///
  /// A site that has not answered yet is given up, or its page would replace the current one after
  /// the Stop; a page that is already arriving goes on loading, so the user sees it whole.
  pub fn navigate_unless_stopped(&self, url: &str, stopped: StopCheck) -> Result<(), BrowserError> {
    // Subscribe before navigating, or the load event may arrive before we listen.
    let events = self.client.subscribe();
    let result = self
      .client
      .call_unless_stopped(
        "Page.navigate",
        json!({ "url": url }),
        Some(&self.session_id),
        NAVIGATION_TIMEOUT,
        stopped,
      )
      .inspect_err(|e| {
        if *e == CdpError::Stopped {
          let _ = self.notify("Page.stopLoading", json!({}));
        }
      })?;
    if let Some(error) = result.get("errorText").and_then(Value::as_str) {
      return Err(BrowserError::Navigation(format!("{url}: {error}")));
    }
    let Some(loader_id) = result.get("loaderId").and_then(Value::as_str) else {
      return Ok(());
    };
    // References of the previous document are meaningless now, also when the wait below is cut short.
    self.refs.lock().unwrap_or_else(|e| e.into_inner()).clear();
    wait_for_event(&events, NAVIGATION_TIMEOUT, stopped, |e| {
      e.method == "Page.lifecycleEvent"
        && e.session_id.as_deref() == Some(self.session_id.as_str())
        && e.params["name"] == "load"
        && e.params["loaderId"] == loader_id
    })?;
    Ok(())
  }

  /// Takes a compact accessibility snapshot (see [`super::snapshot`]) and remembers its references
  /// for the next actions on this tab.
  pub fn snapshot(&self) -> Result<Snapshot, BrowserError> {
    let tree = self.call("Accessibility.getFullAXTree", json!({}))?;
    let nodes = tree.get("nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let snapshot = build_snapshot(nodes);
    *self.refs.lock().unwrap_or_else(|e| e.into_inner()) = snapshot.refs.clone();
    Ok(snapshot)
  }

  /// Clicks the element `reference` (`e3`) of the latest snapshot with real mouse events, as a
  /// user would: scroll it into view, take the centre of its box, then move/press/release.
  ///
  /// Real input events (not `element.click()`) are used on purpose: pages see trusted events, and
  /// overlays that would intercept a user's click intercept ours too. Limitation of this first
  /// version: elements inside cross-origin iframes need the frame offset and are not handled yet.
  pub fn click(&self, reference: &str) -> Result<(), BrowserError> {
    let backend_node_id = self.resolve_element(reference)?;
    self.call("DOM.scrollIntoViewIfNeeded", json!({ "backendNodeId": backend_node_id }))?;
    let (x, y) = self.center_of(backend_node_id)?;
    self.check_in_front(reference, backend_node_id, x, y)?;
    self.click_at(x, y)
  }

  /// Moves the mouse to a point of the viewport and clicks. The caller has checked what is there
  /// (the safety rules and [`Tab::check_in_front`], or `media.rs` for a player inside a frame).
  pub(super) fn click_at(&self, x: f64, y: f64) -> Result<(), BrowserError> {
    for (kind, buttons) in [("mouseMoved", 0), ("mousePressed", 1), ("mouseReleased", 0)] {
      self.input(
        "Input.dispatchMouseEvent",
        json!({ "type": kind, "x": x, "y": y, "button": "left", "buttons": buttons, "clickCount": 1 }),
      )?;
    }
    Ok(())
  }

  /// Refuses a click whose point is covered by another element: a real click goes to whatever is
  /// in front, so a transparent overlay could take a click the safety rules judged on the element
  /// below (clickjacking, a prompt-injection trick), and a cookie banner would swallow it. Passes
  /// when the element under the pointer is the target, inside it, part of the same control, or one
  /// of its labels.
  fn check_in_front(
    &self,
    reference: &str,
    backend_node_id: i64,
    x: f64,
    y: f64,
  ) -> Result<(), BrowserError> {
    let Ok(hit) = self.call(
      "DOM.getNodeForLocation",
      json!({ "x": x.round() as i64, "y": y.round() as i64, "includeUserAgentShadowDOM": false,
              "ignorePointerEventsNone": true }),
    ) else {
      // No answer (e.g. the point is outside the viewport): the click itself will tell.
      return Ok(());
    };
    let Some(hit_id) = hit["backendNodeId"].as_i64() else { return Ok(()) };
    if hit_id == backend_node_id {
      return Ok(());
    }
    let resolve = |id: i64| {
      self
        .call("DOM.resolveNode", json!({ "backendNodeId": id }))
        .ok()
        .and_then(|o| o.pointer("/object/objectId").and_then(Value::as_str).map(String::from))
    };
    let (Some(target), Some(front)) = (resolve(backend_node_id), resolve(hit_id)) else {
      return Err(BrowserError::UnknownRef(reference.to_string()));
    };
    let verdict = self.call(
      "Runtime.callFunctionOn",
      json!({
        "objectId": target,
        "functionDeclaration": IN_FRONT_JS,
        "arguments": [{ "objectId": front }],
        "returnByValue": true,
      }),
    )?;
    let value = verdict.pointer("/result/value").cloned().unwrap_or(Value::Null);
    if value["ok"].as_bool().unwrap_or(true) {
      return Ok(());
    }
    Err(BrowserError::NotClickable(format!(
      "another element is in front of it («{}»): a banner, popup or overlay. Close it or scroll, \
       then take a new snapshot",
      value["what"].as_str().unwrap_or_default()
    )))
  }

  /// Sends one input event. Chrome answers an input event only once the page has handled it, and a
  /// handler that opens `alert()` blocks until someone answers the dialog: past [`INPUT_WAIT`] the
  /// event is taken as delivered (the dialog is then reported by [`Tab::settle`]) instead of
  /// failing the action or hanging the agent.
  fn input(&self, method: &str, params: Value) -> Result<(), BrowserError> {
    match self.call_with_timeout(method, params, INPUT_WAIT) {
      Ok(_) | Err(BrowserError::Cdp(CdpError::Timeout { .. })) => Ok(()),
      Err(e) => Err(e),
    }
  }

  /// Scrolls the element `reference` into view and returns its box (border box, viewport CSS
  /// pixels), to highlight it on the agent screen before acting on it.
  pub fn box_of(&self, reference: &str) -> Result<Rect, BrowserError> {
    let backend_node_id = self.resolve_element(reference)?;
    self.call("DOM.scrollIntoViewIfNeeded", json!({ "backendNodeId": backend_node_id }))?;
    let model = self.call("DOM.getBoxModel", json!({ "backendNodeId": backend_node_id }))?;
    let quad: Vec<f64> = model
      .pointer("/model/border")
      .and_then(Value::as_array)
      .map(|q| q.iter().filter_map(Value::as_f64).collect())
      .unwrap_or_default();
    if quad.len() != 8 {
      return Err(BrowserError::NotClickable("element has no box".into()));
    }
    let xs = [quad[0], quad[2], quad[4], quad[6]];
    let ys = [quad[1], quad[3], quad[5], quad[7]];
    let (x, y) =
      (xs.iter().copied().fold(f64::MAX, f64::min), ys.iter().copied().fold(f64::MAX, f64::min));
    let right = xs.iter().copied().fold(f64::MIN, f64::max);
    let bottom = ys.iter().copied().fold(f64::MIN, f64::max);
    Ok(Rect { x, y, width: right - x, height: bottom - y })
  }

  /// What the page currently asks of the user (sign-in form, 2FA, CAPTCHA), for the handoff. `None`
  /// when the page does not answer quickly (loading, or blocked by a dialog).
  pub fn sample(&self) -> Option<PageSample> {
    let result = self
      .call_with_timeout(
        "Runtime.evaluate",
        json!({ "expression": PAGE_SAMPLE_JS, "returnByValue": true }),
        SAMPLE_WAIT,
      )
      .ok()?;
    serde_json::from_value(result.pointer("/result/value")?.clone()).ok()
  }

  /// Describes the element `reference` for the safety rules (tag, label, form, password, ...).
  pub fn element_info(&self, reference: &str) -> Result<ElementInfo, BrowserError> {
    let backend_node_id = self.resolve_element(reference)?;
    let value = self.call_on(reference, backend_node_id, ELEMENT_INFO_JS, vec![])?;
    serde_json::from_value(value).map_err(|e| BrowserError::Protocol(format!("element info: {e}")))
  }

  /// Describes the focused element (what a key press acts on), if any.
  pub fn focused_info(&self) -> Result<Option<ElementInfo>, BrowserError> {
    let value = self.evaluate(&format!(
      "(() => {{ const el = document.activeElement; \
       return el && el !== document.body ? ({ELEMENT_INFO_JS}).call(el) : null; }})()"
    ))?;
    if value.is_null() {
      return Ok(None);
    }
    serde_json::from_value(value)
      .map(Some)
      .map_err(|e| BrowserError::Protocol(format!("element info: {e}")))
  }

  /// Types `text` into the field `reference`, replacing what it contains, like a user who selects
  /// the field's text and types (or pastes). `Input.insertText` is used rather than one key event
  /// per character: it handles accents and any script, and pages see a normal `input` event.
  pub fn type_text(&self, reference: &str, text: &str) -> Result<(), BrowserError> {
    let backend_node_id = self.resolve_element(reference)?;
    self.call("DOM.scrollIntoViewIfNeeded", json!({ "backendNodeId": backend_node_id }))?;
    self
      .call("DOM.focus", json!({ "backendNodeId": backend_node_id }))
      .map_err(|e| BrowserError::Action(format!("this element cannot receive text: {e}")))?;
    self.call_on(reference, backend_node_id, SELECT_CONTENT_JS, vec![])?;
    if text.is_empty() {
      // Clearing a field: delete the selected content.
      self.press("Backspace")?;
    } else {
      self.input("Input.insertText", json!({ "text": text }))?;
    }
    Ok(())
  }

  /// Picks the option `choice` (its visible text or value) of the `<select>` `reference`. Returns
  /// the text of the chosen option. Custom drop-downs built from other elements are opened and
  /// picked with clicks instead.
  pub fn select_option(&self, reference: &str, choice: &str) -> Result<String, BrowserError> {
    let backend_node_id = self.resolve_element(reference)?;
    let answer = self.call_on(reference, backend_node_id, SELECT_OPTION_JS, vec![json!(choice)])?;
    if answer["notSelect"] == true {
      return Err(BrowserError::Action(
        "this element is not a drop-down list (<select>): open it with the click tool and click the option"
          .into(),
      ));
    }
    if let Some(chosen) = answer["chosen"].as_str() {
      return Ok(chosen.to_string());
    }
    let options: Vec<&str> =
      answer["options"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    Err(BrowserError::Action(format!(
      "no option matches \"{choice}\"; the options are: {}",
      options.join(" | ")
    )))
  }

  /// Presses one key on the focused element (key down, then up). `key` is a DOM key name from
  /// [`key_definition`]; others are refused with the list of supported keys.
  pub fn press(&self, key: &str) -> Result<(), BrowserError> {
    let Some((name, code, key_code, text)) = key_definition(key) else {
      return Err(BrowserError::Action(format!(
        "unsupported key \"{key}\"; use one of: {}",
        KEYS.iter().map(|k| k.0).collect::<Vec<_>>().join(", ")
      )));
    };
    let mut down = json!({
      "type": if text.is_empty() { "rawKeyDown" } else { "keyDown" },
      "key": name, "code": code, "windowsVirtualKeyCode": key_code, "nativeVirtualKeyCode": key_code,
    });
    if !text.is_empty() {
      // The text makes Chrome fire `keypress`/insert it: that is what submits a form on Enter.
      down["text"] = json!(text);
      down["unmodifiedText"] = json!(text);
    }
    self.input("Input.dispatchKeyEvent", down)?;
    self.input(
      "Input.dispatchKeyEvent",
      json!({ "type": "keyUp", "key": name, "code": code, "windowsVirtualKeyCode": key_code,
              "nativeVirtualKeyCode": key_code }),
    )?;
    Ok(())
  }

  /// Scrolls the page by most of a screen (`down` or up) with a mouse wheel event in the middle of
  /// the viewport, so scroll containers and lazy loading react as to a user.
  pub fn scroll(&self, down: bool) -> Result<(), BrowserError> {
    let size = self.evaluate("[innerWidth, innerHeight]")?;
    let (w, h) = (size[0].as_f64().unwrap_or(800.0), size[1].as_f64().unwrap_or(600.0));
    let delta = (h * 0.8).round() * if down { 1.0 } else { -1.0 };
    self.input(
      "Input.dispatchMouseEvent",
      json!({ "type": "mouseWheel", "x": w / 2.0, "y": h / 2.0, "deltaX": 0, "deltaY": delta }),
    )?;
    Ok(())
  }

  /// Waits until `text` appears in the page text, up to `timeout`. Returns whether it appeared;
  /// [`BrowserError::Stopped`] when the chat is stopped meanwhile.
  pub fn wait_for_text(
    &self,
    text: &str,
    timeout: Duration,
    stopped: StopCheck,
  ) -> Result<bool, BrowserError> {
    let deadline = Instant::now() + timeout.min(WAIT_MAX);
    let needle = serde_json::to_string(&text.to_lowercase()).unwrap_or_default();
    let probe =
      format!("(document.body ? document.body.innerText.toLowerCase() : '').includes({needle})");
    loop {
      if self.evaluate(&probe)? == json!(true) {
        return Ok(true);
      }
      if Instant::now() >= deadline {
        return Ok(false);
      }
      stop::sleep(Duration::from_millis(250), stopped)?;
    }
  }

  /// Page events of this tab, to pass to [`Tab::settle`]. Subscribe *before* the action, or a
  /// quick navigation or dialog may be missed.
  pub fn subscribe(&self) -> Receiver<CdpEvent> {
    self.client.subscribe()
  }

  /// Waits for the page to settle after an action: a navigation it started finishes loading (up to
  /// [`SETTLE_MAX`]), or nothing loads for [`SETTLE_QUIET`]. A JavaScript dialog ends the wait at
  /// once (the page is blocked until the user answers it). Clears the references when the URL
  /// changed, so a stale reference fails with a clear message instead of clicking a vanished node.
  /// [`BrowserError::Stopped`] when the chat is stopped meanwhile.
  pub fn settle(
    &self,
    events: &Receiver<CdpEvent>,
    url_before: &str,
    stopped: StopCheck,
  ) -> Result<Settled, BrowserError> {
    let start = Instant::now();
    let mut loading = false;
    let mut settled = Settled::default();
    loop {
      if stopped() {
        // Whether the page changed is not known: the next turn has to look at it again.
        self.refs.lock().unwrap_or_else(|e| e.into_inner()).clear();
        return Err(BrowserError::Stopped);
      }
      if let Ok(event) = events.recv_timeout(stop::STOP_POLL) {
        let ours = event.session_id.as_deref() == Some(self.session_id.as_str());
        let main_frame = event.params["frameId"] == self.target_id;
        match event.method.as_str() {
          "Page.frameStartedLoading" if ours && main_frame => loading = true,
          "Page.frameStoppedLoading" if ours && main_frame => loading = false,
          "Page.javascriptDialogOpening" if ours => {
            let message = event.params["message"].as_str().unwrap_or_default().to_string();
            let kind = event.params["type"].as_str().unwrap_or("alert").to_string();
            *self.dialog.lock().unwrap_or_else(|e| e.into_inner()) =
              Some(OpenDialog { kind, message: message.clone() });
            settled.dialog = Some(message);
            return Ok(settled);
          }
          _ => {}
        }
      }
      let elapsed = start.elapsed();
      if elapsed >= SETTLE_MAX {
        settled.still_loading = loading;
        break;
      }
      if !loading && elapsed >= SETTLE_QUIET {
        break;
      }
    }
    let url = self.evaluate("location.href").unwrap_or_default();
    if url.as_str().is_some_and(|u| u != url_before) {
      settled.navigated = true;
      self.refs.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
    Ok(settled)
  }

  /// Runs one of our fixed page scripts with the element `backend_node_id` as `this`. A node that
  /// no longer exists (the page changed since the snapshot) is reported as a stale reference.
  fn call_on(
    &self,
    reference: &str,
    backend_node_id: i64,
    function: &str,
    arguments: Vec<Value>,
  ) -> Result<Value, BrowserError> {
    let object = self
      .call("DOM.resolveNode", json!({ "backendNodeId": backend_node_id }))
      .map_err(|_| BrowserError::UnknownRef(reference.to_string()))?;
    let Some(object_id) = object.pointer("/object/objectId").and_then(Value::as_str) else {
      return Err(BrowserError::UnknownRef(reference.to_string()));
    };
    let result = self.call(
      "Runtime.callFunctionOn",
      json!({
        "objectId": object_id,
        "functionDeclaration": function,
        "arguments": arguments.into_iter().map(|v| json!({ "value": v })).collect::<Vec<_>>(),
        "returnByValue": true,
        "awaitPromise": true,
      }),
    )?;
    if let Some(details) = result.get("exceptionDetails") {
      return Err(BrowserError::Script(details["text"].as_str().unwrap_or("exception").into()));
    }
    Ok(result.pointer("/result/value").cloned().unwrap_or(Value::Null))
  }

  /// Centre of the element's content box, in CSS pixels of the viewport (`DOM.getBoxModel`
  /// returns quads as `[x1,y1, x2,y2, x3,y3, x4,y4]`, clockwise from top-left).
  fn center_of(&self, backend_node_id: i64) -> Result<(f64, f64), BrowserError> {
    let model = self.call("DOM.getBoxModel", json!({ "backendNodeId": backend_node_id }))?;
    let quad: Vec<f64> = model
      .pointer("/model/content")
      .and_then(Value::as_array)
      .map(|q| q.iter().filter_map(Value::as_f64).collect())
      .unwrap_or_default();
    if quad.len() != 8 {
      return Err(BrowserError::NotClickable("element has no box".into()));
    }
    let x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4.0;
    let y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4.0;
    Ok((x, y))
  }

  /// Like [`Tab::resolve`], but a reference to a text line (snapshot.rs gives text lines
  /// references) is mapped to the element that holds the text, and a `<label>` to the field it
  /// labels (as a click on a label does): that element is what gets clicked, typed into, described
  /// for the safety rules and outlined. Other elements are returned unchanged.
  fn resolve_element(&self, reference: &str) -> Result<i64, BrowserError> {
    let backend_node_id = self.resolve(reference)?;
    let stale = |_| BrowserError::UnknownRef(reference.to_string());
    let node =
      self.call("DOM.describeNode", json!({ "backendNodeId": backend_node_id })).map_err(stale)?;
    // 3 = TEXT_NODE; element names come upper-case.
    let is_text = node.pointer("/node/nodeType").and_then(Value::as_i64) == Some(3);
    if !is_text && node.pointer("/node/nodeName").and_then(Value::as_str) != Some("LABEL") {
      return Ok(backend_node_id);
    }
    let text =
      self.call("DOM.resolveNode", json!({ "backendNodeId": backend_node_id })).map_err(stale)?;
    let object_id = text.pointer("/object/objectId").and_then(Value::as_str).unwrap_or_default();
    let parent = self.call(
      "Runtime.callFunctionOn",
      json!({
        "objectId": object_id,
        // The element holding the text; for a <label>, the field it labels.
        "functionDeclaration": "function () { const el = this.nodeType === 3 ? this.parentElement : this; \
          const label = el && el.closest('label'); return (label && label.control) || el; }",
      }),
    )?;
    let Some(parent_id) = parent.pointer("/result/objectId").and_then(Value::as_str) else {
      return Err(BrowserError::NotClickable("this text is not inside an element".into()));
    };
    let element = self.call("DOM.describeNode", json!({ "objectId": parent_id }))?;
    element
      .pointer("/node/backendNodeId")
      .and_then(Value::as_i64)
      .ok_or_else(|| BrowserError::Protocol("parent element without id".into()))
  }

  /// Maps a snapshot reference to its DOM node, with an error the model can act on.
  fn resolve(&self, reference: &str) -> Result<i64, BrowserError> {
    self
      .refs
      .lock()
      .unwrap_or_else(|e| e.into_inner())
      .get(reference)
      .copied()
      .ok_or_else(|| BrowserError::UnknownRef(reference.to_string()))
  }

  /// Evaluates a JavaScript expression in the page and returns its JSON value. Internal use only
  /// (tests, page title/URL): the model never gets arbitrary script execution.
  pub fn evaluate(&self, expression: &str) -> Result<Value, BrowserError> {
    let result = self.call(
      "Runtime.evaluate",
      json!({ "expression": expression, "returnByValue": true, "awaitPromise": true }),
    )?;
    if let Some(details) = result.get("exceptionDetails") {
      return Err(BrowserError::Script(
        details["text"].as_str().unwrap_or("exception").to_string(),
      ));
    }
    Ok(result.pointer("/result/value").cloned().unwrap_or(Value::Null))
  }

  /// Makes this the visible tab of its window and raises the window (used while the user watches
  /// the real browser window, before the streamed agent screen exists).
  pub fn bring_to_front(&self) -> Result<(), BrowserError> {
    self.call("Page.bringToFront", json!({}))?;
    Ok(())
  }

  /// Closes the tab. Errors are ignored: the tab may already be gone.
  pub fn close(&self) {
    let _ = self.client.call("Target.closeTarget", json!({ "targetId": self.target_id }), None);
  }
}

/// Keys the agent can press: DOM key name, `code`, Windows virtual key code, and the text the key
/// types (empty for keys that type nothing). Enough for forms, menus and pages.
const KEYS: &[(&str, &str, i64, &str)] = &[
  ("Enter", "Enter", 13, "\r"),
  ("Tab", "Tab", 9, ""),
  ("Escape", "Escape", 27, ""),
  ("Backspace", "Backspace", 8, ""),
  ("Delete", "Delete", 46, ""),
  ("Space", "Space", 32, " "),
  ("ArrowUp", "ArrowUp", 38, ""),
  ("ArrowDown", "ArrowDown", 40, ""),
  ("ArrowLeft", "ArrowLeft", 37, ""),
  ("ArrowRight", "ArrowRight", 39, ""),
  ("PageUp", "PageUp", 33, ""),
  ("PageDown", "PageDown", 34, ""),
  ("Home", "Home", 36, ""),
  ("End", "End", 35, ""),
];

/// Definition of a supported key, matched case-insensitively (`enter`, `ESC` and `Esc` work too).
/// `Space` is sent with the DOM key name `" "`.
fn key_definition(key: &str) -> Option<(&'static str, &'static str, i64, &'static str)> {
  let wanted = match key.trim().to_ascii_lowercase().as_str() {
    "esc" => "escape".to_string(),
    "return" => "enter".to_string(),
    " " | "spacebar" => "space".to_string(),
    other => other.to_string(),
  };
  let (name, code, key_code, text) =
    KEYS.iter().copied().find(|(name, ..)| name.to_ascii_lowercase() == wanted)?;
  Some((if name == "Space" { " " } else { name }, code, key_code, text))
}

/// Reads a required string field of a CDP result.
fn str_field(v: &Value, field: &str) -> Result<String, BrowserError> {
  v.get(field)
    .and_then(Value::as_str)
    .map(str::to_string)
    .ok_or_else(|| BrowserError::Protocol(format!("missing {field} in CDP result")))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::browser::cdp::tests::fake_browser;
  use std::sync::Arc;

  /// Opening a tab attaches with `flatten: true`, and a click resolved from the snapshot sends
  /// the three mouse events at the centre of the element's box, on the tab's session.
  #[test]
  fn click_from_snapshot_reference() {
    let log = Arc::new(Mutex::new(Vec::<Value>::new()));
    let log_in = log.clone();
    let client = fake_browser(move |cmd| {
      log_in.lock().unwrap().push(cmd.clone());
      let result = match cmd["method"].as_str().unwrap() {
        "Target.createTarget" => json!({ "targetId": "T1" }),
        "Target.attachToTarget" => {
          assert_eq!(cmd["params"]["flatten"], true);
          json!({ "sessionId": "S1" })
        }
        "Accessibility.getFullAXTree" => json!({ "nodes": [
          { "nodeId": "1", "role": { "value": "RootWebArea" }, "childIds": ["2"] },
          { "nodeId": "2", "parentId": "1", "role": { "value": "button" },
            "name": { "value": "Invia" }, "backendDOMNodeId": 42 }
        ]}),
        "DOM.getBoxModel" => {
          assert_eq!(cmd["params"]["backendNodeId"], 42);
          json!({ "model": { "content": [10.0, 20.0, 30.0, 20.0, 30.0, 40.0, 10.0, 40.0] } })
        }
        _ => json!({}),
      };
      vec![json!({ "id": cmd["id"], "result": result })]
    });

    let tab = Tab::open(&client, "about:blank").unwrap();
    let snap = tab.snapshot().unwrap();
    assert_eq!(snap.text, "- button \"Invia\" [ref=e1]\n");
    tab.click("e1").unwrap();
    assert!(matches!(tab.click("e9"), Err(BrowserError::UnknownRef(_))));

    let log = log.lock().unwrap();
    let mouse: Vec<&Value> =
      log.iter().filter(|c| c["method"] == "Input.dispatchMouseEvent").collect();
    assert_eq!(mouse.len(), 3);
    assert_eq!(mouse[1]["params"]["type"], "mousePressed");
    assert_eq!(
      (mouse[1]["params"]["x"].as_f64(), mouse[1]["params"]["y"].as_f64()),
      (Some(20.0), Some(30.0))
    );
    assert!(mouse.iter().all(|c| c["sessionId"] == "S1"));
  }
}
