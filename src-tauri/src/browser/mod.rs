//! Agent browser: an installed Chrome/Edge driven by the shell over CDP.
//!
//! Plan: `docs/piano-browser-integrato.md` (Hermes model: dedicated profile, agent screen, vault,
//! optional link to the user's Chrome). This is the first vertical slice of phase 1:
//! - [`launcher`]: find the installed browser (Chrome → Edge → Brave → Chromium) and start it with
//!   the CDP pipe on fds 3/4, inside a kill-on-close Job Object on Windows;
//! - [`cdp`]: the CDP client over that pipe (no TCP port);
//! - [`tab`] and [`snapshot`]: tabs, compact accessibility snapshot with references, real clicks;
//! - [`media`]: videos of the page and of its frames (state, play, pause);
//! - [`session`]: which tabs belong to which chat;
//! - [`stop`]: how every wait of the above ends when the user stops the chat.
//!
//! The shell is the only owner of the browser, as it is of pi; pi will reach it through the tool
//! bridge (not written yet). The only UI entry point for now is the temporary test command in
//! [`commands`] (hard-coded "Browser" button in the chat header).

pub mod bridge;
pub mod cdp;
pub mod commands;
pub mod control;
pub mod files;
pub mod launcher;
pub mod managed;
pub mod mcp;
pub mod media;
pub mod policy;
pub mod screen;
pub mod session;
pub mod snapshot;
pub mod stop;
pub mod tab;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{Value, json};

use cdp::{CdpClient, CdpError};
use launcher::{BrowserInstall, BrowserProcess, LaunchOptions, WindowMode};
use tab::Tab;

/// How long the browser has to answer its first CDP command after start. A cold start of Edge
/// answered in ~0.8 s in the phase 0 spike; the margin covers slow disks and antivirus scans.
/// No answer at all usually means remote debugging is disabled by enterprise policy.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);

/// Grace period for a clean `Browser.close` before the process is killed.
const CLOSE_GRACE: Duration = Duration::from_secs(5);

/// Errors of the agent browser, phrased so the tool layer can turn them into messages the model
/// (or the user) can act on.
#[derive(Debug)]
pub enum BrowserError {
  /// No supported browser installed.
  NotInstalled,
  /// The process could not be started.
  Launch(std::io::Error),
  /// The browser started but did not speak CDP (policy `RemoteDebuggingAllowed=false`, or the
  /// profile is already in use by another instance that took over and exited).
  NoDebugging(String),
  Cdp(CdpError),
  /// Unexpected shape of a CDP result.
  Protocol(String),
  Navigation(String),
  /// Reference not present in the latest snapshot: the model must take a new snapshot.
  UnknownRef(String),
  NotClickable(String),
  Script(String),
  /// The safety rules refuse the action (`policy.rs`); the text tells the model why and what to do.
  Policy(String),
  /// The action cannot be done on this element (e.g. picking an option that does not exist).
  Action(String),
  /// The user stopped the chat while the action was waiting (`stop.rs`).
  Stopped,
}

impl std::fmt::Display for BrowserError {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    match self {
      BrowserError::NotInstalled => {
        write!(f, "no supported browser installed (Chrome, Edge, Brave, Chromium)")
      }
      BrowserError::Launch(e) => write!(f, "cannot start the browser: {e}"),
      BrowserError::NoDebugging(e) => write!(f, "the browser does not accept remote control: {e}"),
      BrowserError::Cdp(e) => write!(f, "{e}"),
      BrowserError::Protocol(e) => write!(f, "unexpected browser reply: {e}"),
      BrowserError::Navigation(e) => write!(f, "navigation failed: {e}"),
      BrowserError::UnknownRef(r) => {
        write!(f, "unknown element reference {r}: take a new snapshot and use its references")
      }
      BrowserError::NotClickable(e) => write!(f, "element cannot be clicked: {e}"),
      BrowserError::Script(e) => write!(f, "script error: {e}"),
      BrowserError::Policy(e) => write!(f, "not allowed: {e}"),
      BrowserError::Action(e) => write!(f, "{e}"),
      BrowserError::Stopped => write!(f, "{}", stop::STOPPED),
    }
  }
}

impl std::error::Error for BrowserError {}

impl From<CdpError> for BrowserError {
  fn from(e: CdpError) -> Self {
    match e {
      // One "stopped" for the callers, wherever the wait was.
      CdpError::Stopped => BrowserError::Stopped,
      e => BrowserError::Cdp(e),
    }
  }
}

/// Parameters of `Emulation.setUserAgentOverride` that make a headless browser look like the same
/// Chrome with a window: the user agent with "HeadlessChrome" put back to "Chrome", and the client
/// hints (brands, full versions, platform...) read from the browser itself.
///
/// The hints must be passed: overriding the user agent alone, as `--user-agent` does, empties
/// `navigator.userAgentData.getHighEntropyValues().fullVersionList` (measured on Chrome 159), an
/// inconsistency sign-in pages check. They are read from a throw-away `chrome://version` tab, so
/// they are always exactly this browser's (`about:blank` is not a secure context and has no
/// `navigator.userAgentData`).
fn headless_user_agent(client: &CdpClient, user_agent: &str) -> Result<Value, BrowserError> {
  let tab = Tab::open(client, "chrome://version/")?;
  let hints = tab.evaluate(
    "navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'model', \
     'platformVersion', 'fullVersionList', 'wow64', 'formFactors']).then((h) => ({ ...h, \
     brands: navigator.userAgentData.brands, mobile: navigator.userAgentData.mobile, \
     platform: navigator.userAgentData.platform }))",
  );
  let _ = client.call("Target.closeTarget", json!({ "targetId": tab.target_id() }), None);
  let hints = hints?;
  let mut metadata = json!({});
  for key in [
    "brands",
    "fullVersionList",
    "platform",
    "platformVersion",
    "architecture",
    "model",
    "mobile",
    "bitness",
    "wow64",
    "formFactors",
  ] {
    if let Some(value) = hints.get(key) {
      metadata[key] = value.clone();
    }
  }
  Ok(json!({
    "userAgent": user_agent.replace("HeadlessChrome", "Chrome"),
    "userAgentMetadata": metadata,
  }))
}

/// A running agent browser: the process plus its CDP connection.
///
/// Dropping it kills the browser; prefer [`Browser::close`] for a clean exit (it lets the browser
/// flush cookies and session state to the profile).
pub struct Browser {
  install: BrowserInstall,
  /// Product string from `Browser.getVersion`, e.g. "Chrome/158.0.7400.0".
  product: String,
  client: CdpClient,
  process: Mutex<BrowserProcess>,
}

impl Browser {
  /// Starts `install` with the given profile folder and window mode, and waits until it answers
  /// over CDP. Blocking (up to [`STARTUP_TIMEOUT`]): call from a worker thread.
  pub fn launch(
    install: &BrowserInstall,
    user_data_dir: PathBuf,
    window: WindowMode,
  ) -> Result<Browser, BrowserError> {
    let opts = LaunchOptions {
      executable: install.executable.clone(),
      user_data_dir,
      window,
      window_size: (1280, 800),
    };
    let mut process = launcher::launch(&opts).map_err(BrowserError::Launch)?;
    let (writer, reader) = process.take_pipes().expect("pipes are taken only once");
    let client = CdpClient::new(reader, writer);
    let version = client
      .call_with_timeout("Browser.getVersion", json!({}), None, STARTUP_TIMEOUT)
      .map_err(|e| {
        // Not usable: do not leave a half-started browser behind.
        process.kill();
        BrowserError::NoDebugging(e.to_string())
      })?;
    let product = version.get("product").and_then(Value::as_str).unwrap_or_default().to_string();
    let user_agent = version.get("userAgent").and_then(Value::as_str).unwrap_or_default();
    if window == WindowMode::Headless && user_agent.contains("HeadlessChrome") {
      match headless_user_agent(&client, user_agent) {
        Ok(params) => client.set_user_agent_override(params),
        // Pages will see "HeadlessChrome": worse for sign-ins, but the browser still works.
        Err(e) => log::warn!("agent browser: cannot correct the headless user agent: {e}"),
      }
    }
    let product = product.replace("HeadlessChrome", "Chrome");
    // A browser without a visible window cannot show Chrome's file picker: `files.rs` shows ours.
    client.set_intercept_file_chooser(window != WindowMode::Visible);
    log::info!("agent browser ready: {} ({product}, {window:?})", install.kind.display_name());
    Ok(Browser { install: install.clone(), product, client, process: Mutex::new(process) })
  }

  /// Which installed browser is running.
  pub fn install(&self) -> &BrowserInstall {
    &self.install
  }

  /// Browser product and version as reported over CDP.
  pub fn product(&self) -> &str {
    &self.product
  }

  /// OS process id of the browser (diagnostics, tests).
  pub fn pid(&self) -> u32 {
    self.process.lock().unwrap_or_else(|e| e.into_inner()).pid()
  }

  /// The CDP connection (browser-level commands).
  pub fn client(&self) -> &CdpClient {
    &self.client
  }

  /// Opens a new tab at `url` and waits for it to load.
  pub fn open_tab(&self, url: &str) -> Result<Tab, BrowserError> {
    Tab::open(&self.client, url)
  }

  /// Target ids of the pages open now. Right after the launch: the browser's own blank tab, closed once
  /// a tab of ours is open (a window without tabs would close). Best effort: a leftover is harmless.
  pub fn page_targets(&self) -> Vec<String> {
    let Ok(targets) = self.client.call("Target.getTargets", json!({}), None) else {
      return Vec::new();
    };
    let pages = targets["targetInfos"].as_array().into_iter().flatten();
    pages
      .filter(|t| t["type"] == "page")
      .filter_map(|t| t["targetId"].as_str().map(String::from))
      .collect()
  }

  /// Closes pages by target id. Errors are ignored: they may be gone already.
  pub fn close_targets(&self, targets: &[String]) {
    for target in targets {
      let _ = self.client.call("Target.closeTarget", json!({ "targetId": target }), None);
    }
  }

  /// Asks the browser to exit cleanly, then kills it if it is still running after [`CLOSE_GRACE`].
  pub fn close(self) {
    // The reply may never come (the pipe closes as the browser exits): a short timeout is enough.
    let _ = self.client.call_with_timeout("Browser.close", json!({}), None, Duration::from_secs(2));
    let mut process = self.process.lock().unwrap_or_else(|e| e.into_inner());
    if !process.wait_timeout(CLOSE_GRACE) {
      log::warn!("agent browser did not exit in time, killing it");
      process.kill();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// End-to-end probe on a real machine (ignored by default: needs an installed browser and opens a
  /// real, off-screen browser window). Run with:
  /// `cargo test browser::tests::real_browser_probe -- --ignored --nocapture`
  ///
  /// Covers the first vertical slice: discovery (Chrome preferred), launch with a throw-away
  /// profile over the CDP pipe, a new tab on a local page, compact accessibility snapshot, and a
  /// real mouse click resolved from a snapshot reference, verified through the page's own handler.
  #[test]
  #[ignore = "launches the real installed browser"]
  fn real_browser_probe() {
    let install = launcher::find_browser().expect("no supported browser installed");
    println!("browser: {:?} at {}", install.kind, install.executable.display());

    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let started = std::time::Instant::now();
    let browser = Browser::launch(&install, profile.clone(), WindowMode::Offscreen).unwrap();
    println!("CDP over pipe ready in {:?}: {}", started.elapsed(), browser.product());

    // Local page (no network): the button's handler changes the title, which proves the click
    // was delivered as a real input event and reached the page.
    let html = "<!doctype html><title>Prova</title><h1>Pagina di prova</h1>\
      <ul><li><a href='#a'>Primo link</a></li></ul>\
      <label>Nome <input id=n value='Mario'></label>\
      <button onclick=\"document.title='CLICCATO'\">Invia ordine</button>";
    let url = format!("data:text/html;charset=utf-8,{}", percent_encode(html));
    let tab = browser.open_tab(&url).unwrap();

    // Sites must see a normal Chrome: `navigator.webdriver` false (launcher.rs, AutomationControlled).
    let webdriver = tab.evaluate("navigator.webdriver").unwrap();
    assert_eq!(webdriver, serde_json::json!(false), "pages see an automated browser");

    let snap = tab.snapshot().unwrap();
    println!("snapshot:\n{}", snap.text);
    let button_ref = snap
      .text
      .lines()
      .find(|l| l.contains("button \"Invia ordine\""))
      .and_then(|l| l.split("[ref=").nth(1))
      .and_then(|r| r.split(']').next())
      .expect("button not in snapshot")
      .to_string();

    tab.click(&button_ref).unwrap();
    // The click handler runs synchronously with the mouse release, but give the renderer a beat.
    std::thread::sleep(Duration::from_millis(200));
    let title = tab.evaluate("document.title").unwrap();
    println!("title after click on {button_ref}: {title}");
    assert_eq!(title, "CLICCATO");

    tab.close();
    browser.close();
    // The profile is only deletable once the browser has released its files.
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// Real probe (ignored by default: launches the installed browser): several tabs of one headless
  /// browser are driven at the same time, although only one of them can be "in front". This is what
  /// lets one browser serve several chats (`session.rs`).
  ///
  /// Four threads click, type into and photograph a tab each; then one tab opens a popup, which covers
  /// it. Every page counts what it receives: a click lost or landed on another tab, a page that stops
  /// painting or a slow answer fails the test. Run with:
  /// `cargo test --lib browser::tests::real_parallel_tabs_probe -- --ignored --nocapture`
  #[test]
  #[ignore = "launches the real installed browser"]
  fn real_parallel_tabs_probe() {
    use std::io::{Read, Write};
    use std::time::Instant;
    const TABS: usize = 4;
    const ROUNDS: usize = 20;
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    std::thread::spawn(move || {
      for mut conn in server.incoming().flatten() {
        // One thread per connection: Chrome opens spare ones that send nothing.
        std::thread::spawn(move || {
          let _ = conn.read(&mut [0u8; 2048]);
          let body = "<!doctype html><title>P</title><button onclick='clicks++'>Conta</button>\
            <input aria-label=Campo><a href=/popup target=_blank>Apri</a>\
            <script>clicks=0;frames=0;(function f(){frames++;requestAnimationFrame(f)})()</script>";
          let _ = write!(
            conn,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
          );
        });
      }
    });
    let reference = |tab: &Tab, name: &str| -> String {
      let text = tab.snapshot().unwrap().text;
      let line = text
        .lines()
        .find(|l| l.contains(&format!("\"{name}\"")) && !l.trim_start().starts_with("- text "))
        .unwrap_or_else(|| panic!("{name} not in: {text}"));
      line.split("[ref=").nth(1).unwrap().split(']').next().unwrap().to_string()
    };

    let install = launcher::find_browser().expect("no supported browser installed");
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let browser = Browser::launch(&install, profile.clone(), WindowMode::Headless).unwrap();
    let tabs: Vec<Tab> =
      (0..TABS).map(|_| browser.open_tab(&format!("{base}/")).unwrap()).collect();
    std::thread::scope(|s| {
      for (n, tab) in tabs.iter().enumerate() {
        let reference = &reference;
        s.spawn(move || {
          let start = Instant::now();
          for i in 0..ROUNDS {
            tab.click(&reference(tab, "Conta")).unwrap();
            tab.type_text(&reference(tab, "Campo"), &format!("tab{n}-{i}")).unwrap();
            tab.screenshot().unwrap();
          }
          let took = start.elapsed();
          let seen = tab.evaluate("[clicks, document.querySelector('input').value]").unwrap();
          let before = tab.evaluate("frames").unwrap().as_f64().unwrap();
          std::thread::sleep(Duration::from_secs(1));
          let painted = tab.evaluate("frames").unwrap().as_f64().unwrap() - before;
          println!("tab {n}: {seen} in {took:?}, {painted} frames/s");
          assert_eq!(seen, json!([ROUNDS, format!("tab{n}-{}", ROUNDS - 1)]), "only its own input");
          assert!(painted > 20.0, "tab {n} stopped painting: {painted}");
          assert!(took < Duration::from_secs(30), "tab {n} was slow: {took:?}");
        });
      }
    });

    // A popup comes to the front of the window: its opener still answers at once.
    tabs[0].click(&reference(&tabs[0], "Apri")).unwrap();
    std::thread::sleep(Duration::from_secs(1));
    let start = Instant::now();
    tabs[0].click(&reference(&tabs[0], "Conta")).unwrap();
    let took = start.elapsed();
    println!("opener behind its popup: click in {took:?}");
    assert_eq!(tabs[0].evaluate("clicks").unwrap(), json!(ROUNDS + 1));
    assert!(took < Duration::from_secs(1), "the covered tab was slow: {took:?}");
    browser.close();
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// Windows Job Object check on a real machine (ignored by default): when the shell dies abruptly
  /// (simulated by `TerminateProcess` on a child test process that owns the browser, i.e. no
  /// destructor runs), the kill-on-close job must take the browser down with it. Run with:
  /// `cargo test browser::tests::real_browser_dies_with_shell -- --ignored --nocapture`
  #[cfg(windows)]
  #[test]
  #[ignore = "launches the real installed browser"]
  fn real_browser_dies_with_shell() {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};

    const CHILD_ENV: &str = "AION_BROWSER_JOB_PROBE_PROFILE";
    // Child role: start the browser, report its pid, then wait to be killed.
    if let Some(profile) = std::env::var_os(CHILD_ENV) {
      let install = launcher::find_browser().expect("no supported browser installed");
      let browser = Browser::launch(&install, profile.into(), WindowMode::Offscreen).unwrap();
      println!("BROWSER_PID={}", browser.pid());
      std::io::stdout().flush().unwrap();
      std::thread::sleep(Duration::from_secs(60));
      return;
    }

    // Parent role: run this same test in a child process playing the shell.
    let profile = std::env::temp_dir().join(format!("aion-browser-probe-{}", uuid::Uuid::new_v4()));
    let mut shell = Command::new(std::env::current_exe().unwrap())
      .args(["browser::tests::real_browser_dies_with_shell", "--exact", "--ignored", "--nocapture"])
      .env(CHILD_ENV, &profile)
      .stdout(Stdio::piped())
      .spawn()
      .unwrap();
    let pid: u32 = BufReader::new(shell.stdout.take().unwrap())
      .lines()
      .map_while(Result::ok)
      .find_map(|l| l.strip_prefix("BROWSER_PID=").map(|p| p.trim().parse().unwrap()))
      .expect("child did not report the browser pid");
    assert!(process_alive(pid), "browser should be running before the shell dies");

    shell.kill().unwrap(); // TerminateProcess: no Drop, like a crash
    shell.wait().unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while process_alive(pid) && std::time::Instant::now() < deadline {
      std::thread::sleep(Duration::from_millis(100));
    }
    assert!(!process_alive(pid), "browser {pid} survived the shell");
    println!("browser {pid} exited with the shell");
    let _ = std::fs::remove_dir_all(&profile);
  }

  /// True if a process with this pid is still running (Windows).
  #[cfg(windows)]
  fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
      OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    // SAFETY: plain query on a pid; the handle is closed right away.
    unsafe {
      let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
      if h.is_null() {
        return false;
      }
      let alive = WaitForSingleObject(h, 0) == WAIT_TIMEOUT;
      CloseHandle(h);
      alive
    }
  }

  /// Minimal percent-encoding for the `data:` URL of the probe page.
  fn percent_encode(s: &str) -> String {
    s.bytes()
      .map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
          (b as char).to_string()
        }
        _ => format!("%{b:02X}"),
      })
      .collect()
  }
}
