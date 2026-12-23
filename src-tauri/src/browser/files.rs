//! File transfers of the agent browser: uploads and downloads.
//!
//! The agent browser runs headless (see `commands.rs`), so Chrome has no window to show its own
//! file picker or download bar in. This module stands in for them, for the whole browser (the
//! panel may be closed while the agent works):
//!
//! - **Uploads.** Every page session intercepts the file chooser (`Page.setInterceptFileChooserDialog`,
//!   set in `Tab::attach` when the browser has no visible window). When a page opens it, because
//!   the agent or the user clicked "Carica documento", the shell opens the **system file picker**
//!   over AION, like a normal browser would, and hands the chosen files to the page
//!   (`DOM.setFileInputFiles`). Only the user ever chooses files: the model has no tool to pick a
//!   path, and learns only the names of what the user chose.
//! - **Downloads.** Files end up in the user's Downloads folder (Windows `FOLDERID_Downloads`,
//!   macOS `~/Downloads`, read by Tauri) under the site's name. Chrome downloads them first into a
//!   staging folder of AION, named by download id (`allowAndName`), and the shell moves each
//!   finished file to Downloads with a free name ("nota (1).txt"): with plain `allow` Chrome
//!   *overwrites* a file of the same name (measured on Chrome 159), which could destroy a file
//!   of the user. Half-downloaded files never appear in Downloads either. The panel shows
//!   progress and "Mostra nella cartella"; the agent is told where the file was saved.
//!
//! What the agent should know (files chosen, picker closed, download finished) is queued as
//! "news" and appended to the result of its next browser tool call (`mcp.rs`). News and waits belong to
//! the chat of the tab ([`Session`]): the agents of the other chats neither read them nor wait.
//!
//! The picker and the UI notifications need the Tauri app; `lib.rs` plugs them in with
//! [`configure`], tests plug in fakes.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::json;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use super::cdp::{CdpClient, CdpEvent};
use super::session::{Session, Tabs};

/// How long a page may take to list its frames: a busy one must not hold up the other downloads.
const FRAME_TREE_WAIT: Duration = Duration::from_secs(1);

/// How many files the page's chooser accepts (`multiple` attribute of the file input).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickMode {
  One,
  Many,
}

/// Opens the system file picker and returns the chosen files; `None` when the user closed it.
/// Blocking: runs on its own thread.
pub type Picker = Arc<dyn Fn(PickMode) -> Option<Vec<PathBuf>> + Send + Sync>;

/// Receives every change of a download, for the panel.
pub type Notifier = Arc<dyn Fn(&Download) + Send + Sync>;

/// One download, as the panel shows it (`browser://download` event).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Download {
  /// Chrome's download id (`guid`); also what "Mostra nella cartella" sends back.
  pub id: String,
  /// File name, as saved.
  pub name: String,
  /// Where the file is saved; empty until it is complete.
  pub path: String,
  /// `progress`, `completed` or `canceled`.
  pub state: String,
  pub received: u64,
  /// 0 when the server did not say the size.
  pub total: u64,
  /// The chat of the tab it came from; `None` when unknown (every panel then shows it).
  pub session: Option<Session>,
}

/// What `lib.rs` (or a test) plugs in.
#[derive(Default)]
struct Hooks {
  picker: Option<Picker>,
  notify: Option<Notifier>,
  download_dir: Option<PathBuf>,
}

/// Transfer state shared by the watcher threads and the MCP server.
#[derive(Default)]
struct State {
  /// System file pickers open or waiting for their turn, by chat (its agent waits while one is).
  pickers_open: HashMap<Session, u32>,
  /// Sentences for the agent of each chat, appended to its next tool result.
  news: HashMap<Session, Vec<String>>,
  /// Downloads of this run of the app, by id.
  downloads: HashMap<String, Download>,
}

impl State {
  /// Queues a sentence for the agent of a chat; without a chat there is nobody to tell.
  fn tell(&mut self, session: Option<&Session>, sentence: String) {
    if let Some(session) = session {
      self.news.entry(session.clone()).or_default().push(sentence);
    }
  }
}

/// Held while a system file picker is on screen: with two, the user could not tell which chat asks.
static PICKER_TURN: Mutex<()> = Mutex::new(());

static HOOKS: Mutex<Option<Hooks>> = Mutex::new(None);
static STATE: Mutex<Option<State>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Runs `f` on the shared state (created on first use).
fn with_state<R>(f: impl FnOnce(&mut State) -> R) -> R {
  f(lock(&STATE).get_or_insert_with(State::default))
}

/// Plugs in the system file picker, the download notifications and the Downloads folder. Called
/// once at startup by `lib.rs`; a later call replaces the previous hooks (tests).
pub fn configure(picker: Picker, notify: Notifier, download_dir: Option<PathBuf>) {
  *lock(&HOOKS) = Some(Hooks { picker: Some(picker), notify: Some(notify), download_dir });
}

/// The folder downloads go to: the one [`configure`] got, else `Downloads` in the home folder.
pub fn download_dir() -> PathBuf {
  if let Some(dir) = lock(&HOOKS).as_ref().and_then(|h| h.download_dir.clone()) {
    return dir;
  }
  let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
    .map(PathBuf::from)
    .unwrap_or_else(std::env::temp_dir);
  home.join("Downloads")
}

/// Prepares a freshly launched browser: downloads into `staging` (a folder of AION, see the
/// module docs) with progress events, and a thread that handles file choosers and downloads
/// until the browser closes. `tabs` tells which chat each page belongs to.
pub fn prepare(client: &CdpClient, staging: &Path, tabs: Arc<Tabs>) {
  // Chrome refuses a folder that does not exist.
  let _ = std::fs::create_dir_all(staging);
  let dir = staging.to_path_buf();
  let behavior = json!({
    "behavior": "allowAndName",
    "downloadPath": staging.to_string_lossy(),
    "eventsEnabled": true,
  });
  if let Err(e) = client.call("Browser.setDownloadBehavior", behavior, None) {
    log::warn!("agent browser: cannot set the download folder: {e}");
  }
  let events = client.subscribe();
  let client = client.clone();
  thread::Builder::new()
    .name("browser-files".into())
    .spawn(move || {
      loop {
        match events.recv_timeout(Duration::from_secs(1)) {
          Ok(event) => handle(&client, &dir, &tabs, event),
          Err(RecvTimeoutError::Timeout) => {}
          // The browser closed.
          Err(RecvTimeoutError::Disconnected) => return,
        }
      }
    })
    .expect("failed to spawn the browser files thread");
}

/// Handles one browser event: file choosers and download progress; everything else is ignored.
/// `staging` is where Chrome writes downloads (one file per download id).
fn handle(client: &CdpClient, staging: &Path, tabs: &Tabs, event: CdpEvent) {
  let params = &event.params;
  match event.method.as_str() {
    "Page.fileChooserOpened" => {
      let mode = if params["mode"] == "selectMultiple" { PickMode::Many } else { PickMode::One };
      let node = params["backendNodeId"].as_u64();
      let session = event.session_id.clone();
      let client = client.clone();
      let chat = session.as_deref().and_then(|s| tabs.owner_of_cdp_session(s));
      // The picker blocks until the user is done: never on this thread, which must keep reading.
      with_state(|s| {
        if let Some(chat) = &chat {
          *s.pickers_open.entry(chat.clone()).or_default() += 1;
        }
      });
      thread::spawn(move || {
        let note = {
          let _turn = lock(&PICKER_TURN);
          pick_and_set(&client, session.as_deref(), node, mode)
        };
        with_state(|s| {
          if let Some(open) = chat.as_ref().and_then(|c| s.pickers_open.get_mut(c)) {
            *open -= 1;
          }
          s.tell(chat.as_ref(), note);
        });
      });
    }
    "Browser.downloadWillBegin" => {
      // Only a plain name: the site chooses it, it must not point to another folder.
      let name = params["suggestedFilename"]
        .as_str()
        .and_then(|n| Path::new(n).file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "download".into());
      let download = Download {
        id: params["guid"].as_str().unwrap_or_default().to_string(),
        path: String::new(),
        name,
        state: "progress".into(),
        received: 0,
        total: 0,
        session: owner_of_frame(tabs, params["frameId"].as_str().unwrap_or_default()),
      };
      with_state(|s| {
        let sentence = format!(
          "A download started: \"{}\", saving to the user's Downloads folder.",
          download.name
        );
        s.tell(download.session.as_ref(), sentence);
        s.downloads.insert(download.id.clone(), download.clone());
      });
      notify(&download);
    }
    "Browser.downloadProgress" => {
      let id = params["guid"].as_str().unwrap_or_default();
      let state = match params["state"].as_str().unwrap_or("inProgress") {
        "inProgress" => "progress",
        other => other,
      };
      // Chrome wrote the file as `<staging>/<id>`: move it to Downloads under a free name. Done
      // outside the state lock (a copy across volumes can take a while).
      let staged = staging.join(id);
      let moved = match state {
        "completed" => {
          let name = with_state(|s| s.downloads.get(id).map(|d| d.name.clone()));
          name.map(|name| move_to_downloads(&staged, &download_dir(), &name))
        }
        "canceled" => {
          let _ = std::fs::remove_file(&staged);
          None
        }
        _ => None,
      };
      let updated = with_state(|s| {
        let download = s.downloads.get_mut(id)?;
        download.received = params["receivedBytes"].as_f64().unwrap_or(0.0) as u64;
        download.total = params["totalBytes"].as_f64().unwrap_or(0.0) as u64;
        download.state = state.to_string();
        match moved {
          Some(Ok(path)) => {
            download.name =
              path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            download.path = path.to_string_lossy().into_owned();
          }
          Some(Err(e)) => {
            log::warn!("agent browser: cannot move a download to the Downloads folder: {e}");
            download.state = "canceled".into();
          }
          None => {}
        }
        let download = download.clone();
        let sentence = match download.state.as_str() {
          "completed" => {
            format!("The download \"{}\" finished: saved as {}.", download.name, download.path)
          }
          "canceled" => {
            format!("The download \"{}\" was canceled (by the browser or the site).", download.name)
          }
          _ => return Some(download),
        };
        s.tell(download.session.as_ref(), sentence);
        Some(download)
      });
      if let Some(download) = updated {
        notify(&download);
      }
    }
    _ => {}
  }
}

/// The chat whose page started a download. `frame` is the frame that caused it: the id of the tab itself
/// for the main frame, else one of its inner frames.
fn owner_of_frame(tabs: &Tabs, frame: &str) -> Option<Session> {
  fn holds(tree: &serde_json::Value, frame: &str) -> bool {
    tree["frame"]["id"] == frame
      || tree["childFrames"].as_array().is_some_and(|c| c.iter().any(|t| holds(t, frame)))
  }
  if let Some(session) = tabs.owner(frame) {
    return Some(session);
  }
  let open = tabs.all_open();
  let inside = open.iter().find(|(_, tab)| {
    let tree = tab.call_with_timeout("Page.getFrameTree", json!({}), FRAME_TREE_WAIT);
    tree.is_ok_and(|t| holds(&t["frameTree"], frame))
  });
  if let Some((session, _)) = inside {
    return Some(session.clone());
  }
  // A link that opens a new tab only to download: that tab may be recorded a moment later.
  thread::sleep(Duration::from_millis(200));
  tabs.owner(frame).or_else(|| {
    // Frames of other sites are in no tree: with a single chat in the browser it can only be that one.
    let first = open.first()?.0.clone();
    open.iter().all(|(s, _)| *s == first).then_some(first)
  })
}

/// Moves the finished download `staged` into `dir` as `name`, or "name (1).ext", "name (2).ext"...
/// when taken: an existing file is never replaced. Returns the final path.
fn move_to_downloads(staged: &Path, dir: &Path, name: &str) -> std::io::Result<PathBuf> {
  std::fs::create_dir_all(dir)?;
  let (stem, ext) = match name.rsplit_once('.') {
    Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
    _ => (name, String::new()),
  };
  for n in 0..1000 {
    let candidate = if n == 0 { dir.join(name) } else { dir.join(format!("{stem} ({n}){ext}")) };
    // `create_new` claims the name atomically: two downloads finishing together, or a file the
    // user saves meanwhile, cannot be overwritten.
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
      Ok(_) => {}
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
      Err(e) => return Err(e),
    }
    // Rename replaces the empty placeholder; across volumes (Downloads on another drive) copy.
    if std::fs::rename(staged, &candidate).is_err() {
      std::fs::copy(staged, &candidate)?;
      let _ = std::fs::remove_file(staged);
    }
    return Ok(candidate);
  }
  Err(std::io::Error::other("no free file name"))
}

/// Opens the system picker and gives the chosen files to the page's file input. Returns the
/// sentence for the agent.
fn pick_and_set(
  client: &CdpClient,
  session: Option<&str>,
  node: Option<u64>,
  mode: PickMode,
) -> String {
  let picker = lock(&HOOKS).as_ref().and_then(|h| h.picker.clone());
  let Some(picker) = picker else {
    return "The page asked for a file to upload, but no file picker is available.".into();
  };
  let chosen = picker(mode).unwrap_or_default();
  if chosen.is_empty() {
    return "The page opened a file picker for an upload; the user closed it without choosing a file."
      .into();
  }
  let Some(node) = node else {
    return "The user chose a file, but the page's upload field is gone.".into();
  };
  let files: Vec<String> = chosen.iter().map(|p| p.to_string_lossy().into_owned()).collect();
  let set =
    client.call("DOM.setFileInputFiles", json!({ "files": files, "backendNodeId": node }), session);
  let names: Vec<String> = chosen
    .iter()
    .map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
    .collect();
  match set {
    Ok(_) => format!(
      "The user chose {} file(s) for the upload: {}. The page has them now; a site often needs one more \
       click (\"Carica\", \"Invia\") to send them.",
      names.len(),
      names.join(", ")
    ),
    Err(e) => {
      log::warn!("agent browser: cannot give the chosen files to the page: {e}");
      "The user chose a file, but the page did not accept it.".into()
    }
  }
}

/// Sends a download change to the panel.
fn notify(download: &Download) {
  let notify = lock(&HOOKS).as_ref().and_then(|h| h.notify.clone());
  if let Some(notify) = notify {
    notify(download);
  }
}

/// True while a page of this chat has a system file picker open: its agent waits for the user before
/// acting again.
pub fn picker_open(session: &Session) -> bool {
  with_state(|s| s.pickers_open.get(session).is_some_and(|n| *n > 0))
}

/// Takes the sentences for the agent of a chat queued since the last call.
pub fn take_news(session: &Session) -> Vec<String> {
  with_state(|s| s.news.remove(session).unwrap_or_default())
}

/// Saved path of a finished download of this run, for "Mostra nella cartella". Only ids of
/// downloads the browser reported are accepted: the WebView never names a path.
pub fn downloaded_path(id: &str) -> Option<PathBuf> {
  with_state(|s| {
    s.downloads.get(id).filter(|d| d.state == "completed").map(|d| PathBuf::from(&d.path))
  })
}

/// Plugs the real app in (called once by `lib.rs` at startup): the system file picker over the
/// main window, `browser://download` events for the panel, and the user's Downloads folder.
pub fn install(app: &AppHandle) {
  let picker_app = app.clone();
  let picker: Picker = Arc::new(move |mode| {
    let mut dialog = picker_app.dialog().file();
    // Modal over AION, as a browser's picker is over its window.
    if let Some(window) = picker_app.get_webview_window("main") {
      dialog = dialog.set_parent(&window);
    }
    let chosen = match mode {
      PickMode::One => dialog.blocking_pick_file().map(|p| vec![p]),
      PickMode::Many => dialog.blocking_pick_files(),
    }?;
    Some(chosen.into_iter().filter_map(|p| p.into_path().ok()).collect())
  });
  let events_app = app.clone();
  let notify: Notifier = Arc::new(move |download| {
    let _ = events_app.emit("browser://download", download);
  });
  configure(picker, notify, app.path().download_dir().ok());
}

/// Downloads of this run of the app, for a panel that opens after they started.
#[tauri::command]
pub fn browser_downloads_get() -> Vec<Download> {
  with_state(|s| s.downloads.values().cloned().collect())
}

/// "Mostra nella cartella": opens the file manager on finished download `id`. The WebView names
/// a download id, never a path ([`downloaded_path`]).
#[tauri::command]
pub fn browser_download_reveal(app: AppHandle, id: String) -> Result<(), String> {
  let path = downloaded_path(&id).ok_or("unknown download")?;
  app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Clears what one test left behind (shared statics).
#[cfg(test)]
pub(crate) fn reset_for_test() {
  *lock(&STATE) = None;
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::browser::Browser;
  use crate::browser::cdp::tests::fake_browser;
  use crate::browser::launcher::{self, WindowMode};
  use serde_json::Value;
  use std::time::Instant;

  /// Scenario: a download starts, then completes while Downloads already has a file of that
  /// name: the user's file is kept, the new one is saved as "fattura (1).pdf"; the panel gets
  /// each change, the agent one sentence for the start and one for the end, and "Mostra nella
  /// cartella" works only once it is completed.
  #[test]
  fn download_events_become_news_and_panel_updates() {
    reset_for_test();
    let seen = Arc::new(Mutex::new(Vec::<Download>::new()));
    let sink = seen.clone();
    let root = std::env::temp_dir().join(format!("aion-files-unit-{}", uuid::Uuid::new_v4()));
    let (dir, staging) = (root.join("Downloads"), root.join("staging"));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::create_dir_all(&staging).unwrap();
    // The user already has a file with that name: it must survive.
    std::fs::write(dir.join("fattura.pdf"), "mia").unwrap();
    std::fs::write(staging.join("g1"), "nuova").unwrap();
    configure(
      Arc::new(|_| None),
      Arc::new(move |d| lock(&sink).push(d.clone())),
      Some(dir.clone()),
    );
    let client = fake_browser(|_| vec![]);
    let (tabs, chat, other) = (Tabs::default(), Session::new("a"), Session::new("b"));
    tabs.own("T1", &chat);
    let event =
      |method: &str, params: Value| CdpEvent { method: method.into(), params, session_id: None };
    handle(
      &client,
      &staging,
      &tabs,
      event(
        "Browser.downloadWillBegin",
        json!({ "guid": "g1", "suggestedFilename": "fattura.pdf", "frameId": "T1" }),
      ),
    );
    assert_eq!(downloaded_path("g1"), None, "not finished yet");
    let final_path = dir.join("fattura (1).pdf");
    handle(
      &client,
      &staging,
      &tabs,
      event(
        "Browser.downloadProgress",
        json!({ "guid": "g1", "state": "completed", "receivedBytes": 5.0, "totalBytes": 5.0 }),
      ),
    );
    assert_eq!(std::fs::read_to_string(dir.join("fattura.pdf")).unwrap(), "mia");
    assert_eq!(std::fs::read_to_string(&final_path).unwrap(), "nuova");
    assert!(!staging.join("g1").exists());
    let seen = lock(&seen).clone();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].name, "fattura (1).pdf");
    assert_eq!(seen[1].state, "completed");
    assert_eq!(downloaded_path("g1"), Some(final_path));
    assert_eq!(downloaded_path("unknown"), None);
    assert!(take_news(&other).is_empty(), "news of another chat");
    let news = take_news(&chat);
    assert_eq!(news.len(), 2, "{news:?}");
    assert!(news[1].contains("fattura (1).pdf"));
    assert!(take_news(&chat).is_empty(), "news are given once");
    let _ = std::fs::remove_dir_all(&root);
  }

  /// Scenario (real browser, headless): the page's "Carica documento" opens the system picker
  /// (a fake here) and the chosen file reaches the page's input; a link with `download` saves
  /// the file twice in the download folder, the second time under a new name.
  #[test]
  #[ignore = "launches a real browser"]
  fn real_upload_download_probe() {
    reset_for_test();
    let work = std::env::temp_dir().join(format!("aion-files-probe-{}", uuid::Uuid::new_v4()));
    let downloads = work.join("Downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    let upload = work.join("preventivo.txt");
    std::fs::write(&upload, "contenuto del preventivo").unwrap();
    let modes = Arc::new(Mutex::new(Vec::new()));
    let (picked, chosen) = (modes.clone(), upload.clone());
    configure(
      Arc::new(move |mode| {
        lock(&picked).push(mode);
        Some(vec![chosen.clone()])
      }),
      Arc::new(|_| {}),
      Some(downloads.clone()),
    );

    let install = launcher::find_browser().expect("no supported browser installed");
    let browser = Browser::launch(&install, work.join("profile"), WindowMode::Headless).unwrap();
    let (tabs, chat) = (Arc::new(Tabs::default()), Session::new("a"));
    prepare(browser.client(), &work.join("staging"), tabs.clone());
    let html = "<!doctype html><title>Upload</title>\
      <input type=file id=f onchange=\"document.title='FILE '+this.files[0].name+' '+this.files[0].size\">\
      <p><a id=d href='data:text/plain;charset=utf-8,ciao' download='nota.txt'>Scarica nota</a></p>";
    let page = work.join("upload.html");
    std::fs::write(&page, html).unwrap();
    let url = format!("file:///{}", page.to_string_lossy().replace('\\', "/"));
    let tab = Arc::new(browser.open_tab(&url).unwrap());
    tabs.own(tab.target_id(), &chat);
    tabs.with(&chat, |g| g.add(tab.clone(), &url, None));

    // Real clicks: a file chooser needs a user gesture.
    let click = |id: &str| {
      let at = tab
        .evaluate(&format!(
          "(() => {{ const r = document.getElementById('{id}').getBoundingClientRect(); \
           return [r.x + r.width / 2, r.y + r.height / 2] }})()"
        ))
        .unwrap();
      for kind in ["mousePressed", "mouseReleased"] {
        tab
          .call(
            "Input.dispatchMouseEvent",
            json!({ "type": kind, "x": at[0], "y": at[1], "button": "left", "clickCount": 1 }),
          )
          .unwrap();
      }
    };

    click("f");
    let t0 = Instant::now();
    while !tab.evaluate("document.title").unwrap().as_str().unwrap().starts_with("FILE") {
      assert!(t0.elapsed() < Duration::from_secs(10), "the chosen file never reached the page");
      thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(tab.evaluate("document.title").unwrap(), "FILE preventivo.txt 24");
    assert_eq!(*lock(&modes), vec![PickMode::One]);
    assert!(!picker_open(&chat));
    let news = take_news(&chat);
    assert!(news.iter().any(|n| n.contains("preventivo.txt")), "{news:?}");

    // Download twice: the second copy must not overwrite the first.
    for _ in 0..2 {
      click("d");
      thread::sleep(Duration::from_millis(800));
    }
    let t0 = Instant::now();
    let mut names = Vec::new();
    while t0.elapsed() < Duration::from_secs(10) {
      names = std::fs::read_dir(&downloads)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| !n.ends_with(".crdownload") && !n.ends_with(".tmp"))
        .collect();
      if names.len() == 2 {
        break;
      }
      thread::sleep(Duration::from_millis(200));
    }
    names.sort();
    println!("downloaded: {names:?}");
    assert_eq!(names.len(), 2, "{names:?}");
    assert_eq!(names, ["nota (1).txt", "nota.txt"]);
    assert_eq!(std::fs::read_to_string(downloads.join("nota.txt")).unwrap(), "ciao");
    let news = take_news(&chat);
    println!("news: {news:?}");
    assert_eq!(news.iter().filter(|n| n.contains("finished")).count(), 2, "{news:?}");

    browser.close();
    let _ = std::fs::remove_dir_all(&work);
  }
}
