//! Python runtime of the agent: one `uv`, one CPython, the shared base environment and the
//! environment of each chat. See `docs/piano-sandbox-agente.md`, Fase 1.
//!
//! Role: the agent writes and runs Python scripts in its `workspace/`. Instead of scattering
//! packages in the user's system Python, every chat gets its own `.venv` (created lazily,
//! [`session`]) that also sees a read-only environment shared by all chats with the "Office & Data"
//! base set ([`shared`]). Extra packages go only into the chat's `.venv`, through the
//! `sandbox_install` tool ([`packages`]). This is order, not isolation: an approved script can still
//! do whatever the user can (see `permissions/mod.rs`).
//!
//! This module owns the `uv` discovery shared with the PDF extractor (`extract.rs`) and the
//! folders uv keeps its state in (`<app data>/python/`, see `layout.rs`), so the managed CPython and
//! the wheels are downloaded once for the whole app.
//!
//! Used by: `lib.rs` (managed [`PythonEnvs`], startup checks), `permissions/gate.rs` (environment of
//! `bash`, `sandbox_install`), `extract.rs` (uv discovery and folders).

pub mod packages;
pub mod proxy;
pub mod session;
pub mod shared;

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::exec_path;
use crate::layout;

/// CPython version of every environment of the app. Fixed so the shared environment and the chats'
/// `.venv` always agree on the ABI (a wheel built for 3.12 is not importable from 3.13).
pub const PYTHON_VERSION: &str = "3.12";

/// The uv bundled with the app, if this installation has one: `<resource dir>/uv/uv[.exe]`
/// (staged by `build/fetch-sidecars.mjs`). Absent in debug builds, which use the system uv.
pub fn bundled_uv(resource_dir: &Path) -> Option<PathBuf> {
  let path = resource_dir.join("uv").join(if cfg!(windows) { "uv.exe" } else { "uv" });
  path.is_file().then_some(path)
}

/// The uv executables to try, best first: the bundled one (version known and tested), then
/// `AION_UV_BIN` or a uv found in `dirs` (a GUI app has a reduced `PATH`, see `exec_path`).
pub fn uv_candidates(bundled: Option<PathBuf>, dirs: &[PathBuf]) -> Vec<PathBuf> {
  let mut found: Vec<PathBuf> = bundled.into_iter().collect();
  if let Some(system) = exec_path::find_executable("AION_UV_BIN", "uv", dirs)
    && !found.contains(&system)
  {
    found.push(system);
  }
  found
}

/// Points a uv command at the app's own state: the wheel cache and the managed CPython live under
/// `<data>/python/`, never in the user's home, so the app owns (and can clean) what it downloads.
/// `--native-tls` everywhere uv talks to the network: corporate proxies with TLS inspection put
/// their certificate in the OS store only (architecture doc, "Proxy aziendali").
pub fn apply_uv_state(cmd: &mut Command, data: &Path) {
  cmd.env("UV_CACHE_DIR", layout::uv_cache_dir(data));
  cmd.env("UV_PYTHON_INSTALL_DIR", layout::uv_python_dir(data));
  cmd.env("UV_NATIVE_TLS", "1");
  // No `UV_NO_CONFIG`: a company may point uv at its own package index in the user's `uv.toml`.
  // The shell's runs name the target environment explicitly (`--python`, `--no-project`), so a
  // `pyproject.toml` nearby is never picked up anyway.
  // Nothing interactive can ever answer from a GUI app.
  cmd.env("UV_NO_PROGRESS", "1");
  // A proxy configured automatically in Windows (PAC script, WPAD), which uv cannot read by itself.
  for (name, value) in proxy::env() {
    cmd.env(name, value);
  }
}

/// What a finished uv (or Python) run printed.
#[derive(Debug)]
pub struct Output {
  pub code: i32,
  pub stdout: String,
  pub stderr: String,
}

impl Output {
  /// The end of stderr (or stdout when stderr is empty), short enough for a log line or for the
  /// model: uv prints the useful part of an error (the conflict, the missing wheel) last.
  pub fn tail(&self, max: usize) -> String {
    let text = if self.stderr.trim().is_empty() { &self.stdout } else { &self.stderr };
    let text = text.trim();
    if text.len() <= max {
      return text.to_string();
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
      start += 1;
    }
    format!("…{}", &text[start..])
  }
}

/// Why a run produced no [`Output`].
#[derive(Debug, PartialEq)]
pub enum RunError {
  /// The program could not be started (missing, not executable).
  Spawn(String),
  /// It ran longer than allowed and was killed.
  TimedOut,
}

impl std::fmt::Display for RunError {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    match self {
      RunError::Spawn(e) => write!(f, "cannot start: {e}"),
      RunError::TimedOut => write!(f, "timed out"),
    }
  }
}

/// Runs `cmd` to completion (killed after `timeout`), capturing both streams.
///
/// The streams are drained on their own threads: uv can print more than a pipe buffer holds
/// (a long resolution), and a full pipe would block it forever.
pub fn run(mut cmd: Command, timeout: Duration) -> Result<Output, RunError> {
  cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
  let mut child = cmd.spawn().map_err(|e| RunError::Spawn(e.to_string()))?;
  let drain = |stream: Option<Box<dyn Read + Send>>| {
    std::thread::spawn(move || {
      let mut text = Vec::new();
      if let Some(mut s) = stream {
        let _ = s.read_to_end(&mut text);
      }
      String::from_utf8_lossy(&text).into_owned()
    })
  };
  let out = drain(child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
  let err = drain(child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
  let began = Instant::now();
  let code = loop {
    match child.try_wait() {
      Ok(Some(status)) => break status.code().unwrap_or(-1),
      Ok(None) if began.elapsed() > timeout => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(RunError::TimedOut);
      }
      Ok(None) => std::thread::sleep(Duration::from_millis(50)),
      Err(e) => return Err(RunError::Spawn(e.to_string())),
    }
  };
  Ok(Output {
    code,
    stdout: out.join().unwrap_or_default(),
    stderr: err.join().unwrap_or_default(),
  })
}

/// `site-packages` of a virtual environment: `Lib/site-packages` on Windows,
/// `lib/python3.X/site-packages` elsewhere (the first one found, there is only one per venv).
pub fn site_packages(venv: &Path) -> Option<PathBuf> {
  if cfg!(windows) {
    let dir = venv.join("Lib").join("site-packages");
    return dir.is_dir().then_some(dir);
  }
  std::fs::read_dir(venv.join("lib"))
    .ok()?
    .flatten()
    .map(|e| e.path().join("site-packages"))
    .find(|p| p.is_dir())
}

/// Folder of a virtual environment's executables: `Scripts` on Windows, `bin` elsewhere.
pub fn venv_bin(venv: &Path) -> PathBuf {
  venv.join(if cfg!(windows) { "Scripts" } else { "bin" })
}

/// The Python interpreter of a virtual environment.
pub fn venv_python(venv: &Path) -> PathBuf {
  venv_bin(venv).join(if cfg!(windows) { "python.exe" } else { "python" })
}

/// Everything the shell needs to manage the Python environments, shared by the gate (one per pi
/// process) and the startup checks. Managed by Tauri as `Arc<PythonEnvs>`.
pub struct PythonEnvs {
  /// The app data folder.
  pub data: PathBuf,
  /// The uv to use, if any was found (bundled first). Without one the agent's `bash` still works,
  /// only without a chat environment.
  pub uv: Option<PathBuf>,
  /// The shared base environment and its installation state.
  pub shared: shared::SharedEnv,
}

impl PythonEnvs {
  /// Finds uv (bundled in `resource_dir`, then on the machine) for the data folder `data`.
  pub fn new(data: PathBuf, resource_dir: Option<&Path>) -> Arc<Self> {
    let bundled = resource_dir.and_then(bundled_uv);
    let uv = uv_candidates(bundled, &exec_path::search_dirs()).into_iter().next();
    if uv.is_none() {
      log::warn!("no uv found: the agent's scripts run without a chat Python environment");
    }
    Arc::new(Self::with_uv(data, uv))
  }

  /// Same as [`PythonEnvs::new`] with a known uv (or none): used by the tests.
  pub fn with_uv(data: PathBuf, uv: Option<PathBuf>) -> Self {
    let shared = shared::SharedEnv::new(&data);
    PythonEnvs { data, uv, shared }
  }

  /// A uv command with the app's state folders, or `None` when the machine has no uv.
  pub fn uv_command(&self) -> Option<Command> {
    let uv = self.uv.as_ref()?;
    let mut cmd = Command::new(uv);
    exec_path::prepare_child(&mut cmd);
    apply_uv_state(&mut cmd, &self.data);
    Some(cmd)
  }

  /// Startup work, off the main thread: checks the shared environment if it exists (and repairs
  /// it in the background), empties the chats' temporary folders and drops the uv cache of the
  /// previous layout. Never creates the shared environment: that happens on first use.
  pub fn prepare_at_startup(self: &Arc<Self>) {
    let this = self.clone();
    std::thread::spawn(move || {
      session::clean_tmp_folders(&this.data);
      remove_legacy_uv_state(&this.data);
      shared::check_at_startup(&this);
    });
  }
}

/// Before the `python/` folder, the PDF extractor kept uv's cache and CPython in `<data>/extract/`.
/// They are now shared under `<data>/python/`: the old copies are only wasted space (hundreds of
/// MB), and the "cache is warm" marker must go with them so the next extraction gets the long
/// first-use timeout again (`Extractor::ready_marker`).
fn remove_legacy_uv_state(data: &Path) {
  let old = data.join("extract");
  for dir in ["uv-cache", "uv-python"] {
    let path = old.join(dir);
    if path.is_dir() {
      // uv marks some cache files read-only; clear that first or Windows refuses the removal.
      shared::make_writable(&path);
      if let Err(e) = std::fs::remove_dir_all(&path) {
        log::warn!("cannot remove the old uv folder {}: {e}", path.display());
      }
      let _ = std::fs::remove_file(old.join(crate::extract::PDF.ready_marker));
    }
  }
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;

  /// A scratch folder holding fake executables, one per name given.
  pub fn fake_bin_dir(tag: &str, names: &[&str]) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aion-python-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    for n in names {
      std::fs::write(dir.join(n), "").unwrap();
    }
    dir
  }

  pub fn uv_name() -> &'static str {
    if cfg!(windows) { "uv.exe" } else { "uv" }
  }

  /// Scenario: when the app ships a uv it is tried first, ahead of one found on the machine, but
  /// the system uv stays available as a second attempt.
  #[test]
  fn bundled_uv_is_tried_first() {
    let res = fake_bin_dir("res", &[]);
    std::fs::create_dir_all(res.join("uv")).unwrap();
    std::fs::write(res.join("uv").join(uv_name()), "").unwrap();
    let system = fake_bin_dir("sys", &[uv_name()]);
    let bundled = bundled_uv(&res).expect("bundled uv is found");
    let list = uv_candidates(Some(bundled.clone()), std::slice::from_ref(&system));
    assert_eq!(list, vec![bundled, system.join(uv_name())]);
    let _ = std::fs::remove_dir_all(&res);
    let _ = std::fs::remove_dir_all(&system);
  }

  /// Scenario: no bundled uv (a debug build, or a damaged install): a uv from the usual install
  /// folders is used; with none anywhere the list is empty.
  #[test]
  fn falls_back_to_a_system_uv_then_to_nothing() {
    let res = fake_bin_dir("nores", &[]);
    assert_eq!(bundled_uv(&res), None, "an empty resource folder has no uv");
    let system = fake_bin_dir("sys2", &[uv_name()]);
    assert_eq!(uv_candidates(None, std::slice::from_ref(&system)), vec![system.join(uv_name())]);
    let empty = fake_bin_dir("empty", &[]);
    assert!(uv_candidates(None, std::slice::from_ref(&empty)).is_empty());
    for d in [&res, &system, &empty] {
      let _ = std::fs::remove_dir_all(d);
    }
  }

  /// Scenario: the same uv found twice (bundled and on the search path) is not tried twice.
  #[test]
  fn the_same_uv_is_not_listed_twice() {
    let system = fake_bin_dir("dup", &[uv_name()]);
    let path = system.join(uv_name());
    assert_eq!(uv_candidates(Some(path.clone()), std::slice::from_ref(&system)), vec![path]);
    let _ = std::fs::remove_dir_all(&system);
  }

  /// Scenario: every uv run of the shell keeps its state under `<data>/python/` and ignores the
  /// managed CPython.
  #[test]
  fn uv_runs_use_the_app_state_folders() {
    let envs = PythonEnvs::with_uv(PathBuf::from("/data"), Some(PathBuf::from("/bin/uv")));
    let cmd = envs.uv_command().unwrap();
    let env =
      |k: &str| cmd.get_envs().find(|(name, _)| *name == k).and_then(|(_, v)| v.map(PathBuf::from));
    assert_eq!(env("UV_CACHE_DIR"), Some(layout::uv_cache_dir(Path::new("/data"))));
    assert_eq!(env("UV_PYTHON_INSTALL_DIR"), Some(layout::uv_python_dir(Path::new("/data"))));
    assert!(PythonEnvs::with_uv(PathBuf::from("/data"), None).uv_command().is_none());
  }

  /// Scenario: an error tail keeps the end of uv's message (where the cause is) and never splits
  /// a character.
  #[test]
  fn output_tail_keeps_the_end() {
    let out = Output { code: 1, stdout: "ignored".into(), stderr: "aaaa è bbbb".into() };
    assert_eq!(out.tail(100), "aaaa è bbbb");
    assert_eq!(out.tail(4), "…bbbb");
    assert!(out.tail(6).ends_with("bbbb"));
    let quiet = Output { code: 1, stdout: "only stdout".into(), stderr: " ".into() };
    assert_eq!(quiet.tail(100), "only stdout");
  }

  /// Scenario: a run captures the exit code and both streams; a missing program is a spawn error.
  #[test]
  fn run_captures_output_and_reports_missing_programs() {
    let mut cmd = if cfg!(windows) {
      let mut c = Command::new("cmd");
      c.args(["/C", "echo out & echo err 1>&2 & exit 3"]);
      c
    } else {
      let mut c = Command::new("sh");
      c.args(["-c", "echo out; echo err >&2; exit 3"]);
      c
    };
    exec_path::hide_console(&mut cmd);
    let out = run(cmd, Duration::from_secs(30)).unwrap();
    assert_eq!(out.code, 3);
    assert!(out.stdout.contains("out") && out.stderr.contains("err"), "{out:?}");
    let missing = run(Command::new("/no/such/program"), Duration::from_secs(5));
    assert!(matches!(missing, Err(RunError::Spawn(_))));
  }
}
