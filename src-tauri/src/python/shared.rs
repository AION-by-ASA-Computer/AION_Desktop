//! The shared Python environment: the "Office & Data" base packages every chat can import.
//!
//! Role: `<data>/python/shared-env/` holds the base set once for the whole app, so Word, Excel,
//! PowerPoint, PDF and charts work in every chat offline and without waiting. A chat's `.venv` sees
//! it through a `.pth` file (`session.rs`) and never writes into it. See
//! `docs/piano-sandbox-agente.md`, "1. Ambienti Python con uv", point 2, and the Fase 0 results.
//!
//! How it is kept safe from accidents (not from a determined script, which the plan accepts):
//!
//! * installed with `--link-mode copy`: uv's default on Windows and Linux is `hardlink`, which would
//!   make these files the very same files as the uv cache and as any chat `.venv` with the same
//!   package (Fase 0 confirmed it with `fsutil hardlink list`), so a script writing into a library
//!   of its chat would change the app's environment too;
//! * `--compile-bytecode`: the files are read-only and `bash` runs with `PYTHONDONTWRITEBYTECODE=1`,
//!   so Python could never cache the bytecode and would recompile every module at every import;
//! * every file marked read-only from Rust after EVERY installation (uv overwrites read-only files
//!   and leaves new ones writable; `attrib` would take ~6.5 s, a direct call is instant);
//! * an integrity check over the files listed in the wheels' `RECORD`: sizes only at startup
//!   (~0.26 s on ~5,900 files), the full hash afterwards in the background. A mismatch rebuilds it.
//!
//! The environment is created on FIRST USE (the first chat turn, see [`SharedEnv::ensure_started`]),
//! never at startup, so a user who never needs it never downloads ~330 MB. After an app update that
//! changes [`BASE_PACKAGES`] or the Python version the marker no longer matches and it is rebuilt.
//!
//! Used by: [`super::PythonEnvs`] (startup check), `permissions/gate.rs` (start on activation),
//! [`super::packages`] (waits for it and reads its constraints).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use base64::Engine;
use sha2::{Digest, Sha256};

use super::{PYTHON_VERSION, PythonEnvs, run, site_packages, venv_python};
use crate::layout;

/// The base set, all under permissive licences (MIT / BSD / Apache-2.0 / HPND) as required for a
/// closed-source product (CLAUDE.md). pymupdf is deliberately NOT here: it stays confined to the
/// PDF extractor (`extract.rs`), its only allowed use.
pub const BASE_PACKAGES: &[&str] = &[
  "openpyxl",
  "python-docx",
  "python-pptx",
  "pypdfium2",
  "markitdown",
  "Pillow",
  "matplotlib",
  "pandas",
];

/// File in the environment written last by a successful installation: its content says which
/// base set and Python it was built for. No marker, or another content, means "rebuild".
const MARKER: &str = "aion-shared-env.txt";

/// Longest the creation of the empty environment may take: the first one downloads CPython.
const VENV_TIMEOUT: Duration = Duration::from_secs(600);
/// Longest the installation of the base set may take (~30-37 s on a good line in Fase 0, ~330 MB).
const INSTALL_TIMEOUT: Duration = Duration::from_secs(1800);

/// What the marker must contain for this version of the app.
fn marker_text() -> String {
  format!("python={PYTHON_VERSION}\npackages={}\n", BASE_PACKAGES.join(","))
}

/// Where the shared environment stands.
#[derive(Debug, Clone, PartialEq)]
pub enum Status {
  /// Not checked or not created yet: it is created on first use.
  Absent,
  /// Being created or repaired.
  Installing,
  /// Complete and verified (sizes).
  Ready,
  /// The last attempt failed, with the reason; the next use tries again.
  Failed(String),
}

/// The shared environment and its state. One per app (inside [`PythonEnvs`]).
pub struct SharedEnv {
  dir: PathBuf,
  status: Mutex<Status>,
  /// Wakes the callers of [`SharedEnv::wait_ready`].
  changed: Condvar,
}

impl SharedEnv {
  pub fn new(data: &Path) -> Self {
    SharedEnv {
      dir: layout::shared_env_dir(data),
      status: Mutex::new(Status::Absent),
      changed: Condvar::new(),
    }
  }

  /// The environment's folder.
  // Read by the tests now and by the diagnostics of Fase 3 (docs/piano-sandbox-agente.md, 3.3).
  #[allow(dead_code)]
  pub fn dir(&self) -> &Path {
    &self.dir
  }

  /// The environment's `site-packages`, the folder a chat's `.pth` points to. Known even before
  /// the environment exists (it is created where uv always creates it), so a chat `.venv` made
  /// while the base set is still installing sees it as soon as it is there.
  pub fn site_packages(&self) -> PathBuf {
    site_packages(&self.dir).unwrap_or_else(|| {
      if cfg!(windows) {
        self.dir.join("Lib").join("site-packages")
      } else {
        self.dir.join("lib").join(format!("python{PYTHON_VERSION}")).join("site-packages")
      }
    })
  }

  /// Where the environment stands (tests now, the diagnostics of Fase 3 later).
  #[allow(dead_code)]
  pub fn status(&self) -> Status {
    self.status.lock().map(|s| s.clone()).unwrap_or(Status::Failed("state lock poisoned".into()))
  }

  fn set(&self, status: Status) {
    if let Ok(mut s) = self.status.lock() {
      *s = status;
    }
    self.changed.notify_all();
  }

  /// Moves `Absent`/`Failed` to `Installing` atomically; false when another caller already did.
  fn claim(&self) -> bool {
    let Ok(mut s) = self.status.lock() else { return false };
    if matches!(*s, Status::Absent | Status::Failed(_)) {
      *s = Status::Installing;
      true
    } else {
      false
    }
  }

  /// Makes sure the environment is ready or being prepared, without waiting: an existing complete
  /// environment becomes `Ready` at once, otherwise the installation starts on its own thread.
  /// Called at every chat activation (cheap once ready) and before `sandbox_install`.
  pub fn ensure_started(envs: &Arc<PythonEnvs>) {
    if !envs.shared.claim() {
      return;
    }
    // A complete environment left by a previous run (checked by sizes, as at startup).
    if envs.shared.is_current() && verify(&envs.shared.dir, false).is_ok() {
      envs.shared.set(Status::Ready);
      return;
    }
    let envs = envs.clone();
    std::thread::spawn(move || install(&envs));
  }

  /// Blocks until the environment is ready, failed, or `timeout` passed. `Err` carries the reason.
  pub fn wait_ready(&self, timeout: Duration) -> Result<(), String> {
    let guard = self.status.lock().map_err(|_| "state lock poisoned".to_string())?;
    let (guard, _) = self
      .changed
      .wait_timeout_while(guard, timeout, |s| matches!(s, Status::Installing | Status::Absent))
      .map_err(|_| "state lock poisoned".to_string())?;
    match &*guard {
      Status::Ready => Ok(()),
      Status::Failed(why) => Err(why.clone()),
      _ => Err("the base Python environment is still being prepared, try again in a minute".into()),
    }
  }

  /// True when the marker says the environment was completed for this base set and Python.
  fn is_current(&self) -> bool {
    std::fs::read_to_string(self.dir.join(MARKER)).is_ok_and(|t| t == marker_text())
  }
}

/// Startup: an existing environment is checked by sizes (fast) and then, in this background
/// thread, by hash; anything wrong or outdated is rebuilt. A missing one is left for first use.
pub fn check_at_startup(envs: &Arc<PythonEnvs>) {
  let shared = &envs.shared;
  if !shared.dir.exists() || !shared.claim() {
    return;
  }
  if !shared.is_current() {
    log::info!("shared Python environment outdated or incomplete: rebuilding it");
    return install(envs);
  }
  if let Err(e) = verify(&shared.dir, false) {
    log::warn!("shared Python environment damaged ({e}): rebuilding it");
    return install(envs);
  }
  shared.set(Status::Ready);
  // The full hash takes seconds: done after the environment is already usable.
  if let Err(e) = verify(&shared.dir, true) {
    log::warn!("shared Python environment changed ({e}): rebuilding it");
    if shared.claim_ready() {
      install(envs);
    }
  }
}

impl SharedEnv {
  /// Moves `Ready` to `Installing` (the background hash found a change).
  fn claim_ready(&self) -> bool {
    let Ok(mut s) = self.status.lock() else { return false };
    if *s == Status::Ready {
      *s = Status::Installing;
      true
    } else {
      false
    }
  }
}

/// (Re)creates the environment from scratch and records the outcome in the state. The caller has
/// already moved the state to `Installing`.
fn install(envs: &PythonEnvs) {
  let started = std::time::Instant::now();
  match try_install(envs) {
    Ok(()) => {
      log::info!("shared Python environment ready in {:.1} s", started.elapsed().as_secs_f32());
      envs.shared.set(Status::Ready);
    }
    Err(e) => {
      log::error!("cannot prepare the shared Python environment: {e}");
      envs.shared.set(Status::Failed(e));
    }
  }
}

fn try_install(envs: &PythonEnvs) -> Result<(), String> {
  let dir = &envs.shared.dir;
  let constraints = layout::shared_constraints_file(&envs.data);
  // From scratch: the old files are read-only, so they are made writable before removal.
  if dir.exists() {
    make_writable(dir);
    std::fs::remove_dir_all(dir).map_err(|e| format!("cannot remove the old environment: {e}"))?;
  }
  let _ = std::fs::remove_file(&constraints);
  std::fs::create_dir_all(layout::python_root(&envs.data)).map_err(|e| e.to_string())?;

  // 1. Empty environment with uv's own CPython (downloaded once into `uv-python/`).
  let mut venv = envs.uv_command().ok_or("uv is not available")?;
  venv.args(["venv", "--quiet", "--no-project", "--python", PYTHON_VERSION]).arg(dir);
  check(super::run(venv, VENV_TIMEOUT), "uv venv")?;

  // 2. The base set, copied (not hard-linked) and precompiled; wheels only, no `setup.py` runs.
  let mut pip = envs.uv_command().ok_or("uv is not available")?;
  pip.args(["pip", "install", "--quiet", "--python"]).arg(venv_python(dir));
  pip.args(["--link-mode", "copy", "--compile-bytecode", "--only-binary", ":all:"]);
  pip.args(BASE_PACKAGES);
  check(super::run(pip, INSTALL_TIMEOUT), "uv pip install")?;

  // 3. The exact versions, used as constraints when a chat installs more (`packages.rs`).
  let mut freeze = envs.uv_command().ok_or("uv is not available")?;
  freeze.args(["pip", "freeze", "--python"]).arg(venv_python(dir));
  let frozen = check(run(freeze, VENV_TIMEOUT), "uv pip freeze")?;
  std::fs::write(&constraints, frozen.stdout).map_err(|e| e.to_string())?;

  // 4. Read-only, then the marker that says "complete" (written last on purpose).
  set_read_only(dir);
  std::fs::write(dir.join(MARKER), marker_text()).map_err(|e| e.to_string())?;
  Ok(())
}

/// Turns a run into its output when it succeeded, or into a short reason.
fn check(
  result: Result<super::Output, super::RunError>,
  what: &str,
) -> Result<super::Output, String> {
  match result {
    Ok(out) if out.code == 0 => Ok(out),
    Ok(out) => Err(format!("{what} failed: {}", out.tail(2000))),
    Err(e) => Err(format!("{what}: {e}")),
  }
}

/// Every regular file below `dir` (links are not followed).
fn files_below(dir: &Path) -> Vec<PathBuf> {
  let mut out = Vec::new();
  let mut stack = vec![dir.to_path_buf()];
  while let Some(d) = stack.pop() {
    let Ok(entries) = std::fs::read_dir(&d) else { continue };
    for entry in entries.flatten() {
      let Ok(kind) = entry.file_type() else { continue };
      if kind.is_dir() {
        stack.push(entry.path());
      } else if kind.is_file() {
        out.push(entry.path());
      }
    }
  }
  out
}

/// Marks every file below `dir` read-only: `FILE_ATTRIBUTE_READONLY` on Windows, no write bit on
/// macOS/Linux. Folders are left alone (on Windows the attribute means nothing for them).
pub fn set_read_only(dir: &Path) {
  for file in files_below(dir) {
    if let Ok(meta) = std::fs::metadata(&file) {
      let mut perms = meta.permissions();
      perms.set_readonly(true);
      let _ = std::fs::set_permissions(&file, perms);
    }
  }
}

/// Undoes [`set_read_only`] so the folder can be deleted (Windows refuses to delete a read-only
/// file). Only the owner's write bit is restored on macOS/Linux, never "writable by everyone".
pub fn make_writable(dir: &Path) {
  for file in files_below(dir) {
    let Ok(meta) = std::fs::metadata(&file) else { continue };
    #[cfg(unix)]
    let perms = {
      use std::os::unix::fs::PermissionsExt;
      std::fs::Permissions::from_mode(meta.permissions().mode() | 0o200)
    };
    #[cfg(not(unix))]
    let perms = {
      let mut p = meta.permissions();
      #[allow(clippy::permissions_set_readonly_false)]
      p.set_readonly(false);
      p
    };
    let _ = std::fs::set_permissions(&file, perms);
  }
}

/// One line of a wheel's `RECORD`: `path,sha256=<urlsafe base64>,size`. The path may itself contain
/// commas (then it is quoted), so the two last fields are taken from the right.
fn parse_record_line(line: &str) -> Option<(String, Option<String>, Option<u64>)> {
  let mut parts = line.rsplitn(3, ',');
  let size = parts.next()?.trim();
  let hash = parts.next()?.trim();
  let path = parts.next()?.trim().trim_matches('"').to_string();
  if path.is_empty() {
    return None;
  }
  let hash = hash.strip_prefix("sha256=").map(str::to_string);
  Some((path, hash, size.parse().ok()))
}

/// Checks the files listed in every `RECORD` of the environment: sizes, and with `full` also the
/// SHA-256. Files without a recorded size (the `RECORD` itself, generated files) are skipped.
/// Returns the first problem found.
pub fn verify(dir: &Path, full: bool) -> Result<(), String> {
  let site = site_packages(dir).ok_or("no site-packages")?;
  let mut records = 0;
  for entry in std::fs::read_dir(&site).map_err(|e| e.to_string())?.flatten() {
    let record = entry.path().join("RECORD");
    if !entry.file_name().to_string_lossy().ends_with(".dist-info") || !record.is_file() {
      continue;
    }
    records += 1;
    let text = std::fs::read_to_string(&record).map_err(|e| e.to_string())?;
    for line in text.lines() {
      let Some((rel, hash, Some(size))) = parse_record_line(line) else { continue };
      // Paths are relative to site-packages; console scripts point above it (`../../Scripts/x`).
      let file = site.join(&rel);
      let meta = std::fs::metadata(&file).map_err(|_| format!("missing {rel}"))?;
      if meta.len() != size {
        return Err(format!("{rel} has another size"));
      }
      if full && let Some(expected) = hash {
        let bytes = std::fs::read(&file).map_err(|e| format!("{rel}: {e}"))?;
        let digest =
          base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes));
        if digest != expected {
          return Err(format!("{rel} has another content"));
        }
      }
    }
  }
  if records == 0 { Err("no installed package".into()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  /// A fake environment with one package whose RECORD lists `pkg/a.py` ("hello", 5 bytes).
  fn fake_env(d: &Tmp) -> PathBuf {
    let env = d.0.join("shared-env");
    let site = if cfg!(windows) {
      "Lib/site-packages".to_string()
    } else {
      format!("lib/python{PYTHON_VERSION}/site-packages")
    };
    write(&env, &format!("{site}/pkg/a.py"), "hello");
    let hash = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(b"hello"));
    let record = format!("pkg/a.py,sha256={hash},5\npkg-1.0.dist-info/RECORD,,\n");
    write(&env, &format!("{site}/pkg-1.0.dist-info/RECORD"), &record);
    env
  }

  /// Scenario: the integrity check accepts an intact environment, finds a file of another size
  /// at startup, and a same-size change only with the full hash.
  #[test]
  fn verify_checks_sizes_then_hashes() {
    let d = Tmp::new("shared-verify");
    let env = fake_env(&d);
    assert_eq!(verify(&env, true), Ok(()));
    let file = site_packages(&env).unwrap().join("pkg/a.py");
    std::fs::write(&file, "HELLO").unwrap();
    assert_eq!(verify(&env, false), Ok(()), "same size passes the quick check");
    assert!(verify(&env, true).unwrap_err().contains("another content"));
    std::fs::write(&file, "hello world").unwrap();
    assert!(verify(&env, false).unwrap_err().contains("another size"));
    std::fs::remove_file(&file).unwrap();
    assert!(verify(&env, false).unwrap_err().contains("missing"));
    assert!(verify(&d.0.join("nothing"), false).is_err());
  }

  /// Scenario: RECORD lines with a quoted path containing commas, or without hash and size, parse.
  #[test]
  fn record_lines_parse_from_the_right() {
    assert_eq!(
      parse_record_line("\"a,b.py\",sha256=xyz,12"),
      Some(("a,b.py".into(), Some("xyz".into()), Some(12)))
    );
    assert_eq!(
      parse_record_line("x.dist-info/RECORD,,"),
      Some(("x.dist-info/RECORD".into(), None, None))
    );
    assert_eq!(parse_record_line("garbage"), None);
  }

  /// Scenario: read-only files refuse an accidental write and deletion; `make_writable` lets the
  /// app remove the folder for a rebuild.
  #[test]
  fn read_only_protects_from_accidents_and_can_be_undone() {
    let d = Tmp::new("shared-readonly");
    let env = fake_env(&d);
    set_read_only(&env);
    let file = site_packages(&env).unwrap().join("pkg/a.py");
    assert!(std::fs::metadata(&file).unwrap().permissions().readonly());
    assert!(std::fs::write(&file, "x").is_err(), "a read-only file refuses writes");
    make_writable(&env);
    assert!(!std::fs::metadata(&file).unwrap().permissions().readonly());
    std::fs::remove_dir_all(&env).unwrap();
  }

  /// Scenario: the state starts absent, a waiter sees a failure with its reason, and only one
  /// caller can claim the installation.
  #[test]
  fn status_is_claimed_once_and_waited_on() {
    let d = Tmp::new("shared-status");
    let env = SharedEnv::new(&d.0);
    assert_eq!(env.status(), Status::Absent);
    assert!(env.claim());
    assert!(!env.claim(), "a second caller does not start another installation");
    let started = std::time::Instant::now();
    assert!(
      env.wait_ready(Duration::from_millis(30)).unwrap_err().contains("still being prepared")
    );
    assert!(started.elapsed() >= Duration::from_millis(30));
    env.set(Status::Failed("no network".into()));
    assert_eq!(env.wait_ready(Duration::from_secs(1)), Err("no network".into()));
    assert!(env.claim(), "a failure can be retried");
    env.set(Status::Ready);
    assert_eq!(env.wait_ready(Duration::from_secs(1)), Ok(()));
  }

  /// Scenario: without uv the installation fails with a clear reason instead of hanging.
  #[test]
  fn without_uv_the_installation_fails_cleanly() {
    let d = Tmp::new("shared-nouv");
    let envs = Arc::new(PythonEnvs::with_uv(d.0.clone(), None));
    SharedEnv::ensure_started(&envs);
    let err = envs.shared.wait_ready(Duration::from_secs(10)).unwrap_err();
    assert!(err.contains("uv is not available"), "{err}");
  }

  /// Scenario: the real installation with uv (network, ~330 MB): the environment is complete,
  /// read-only, verified by hash and its constraints list pandas. Run by hand:
  /// `cargo test shared::tests::real -- --ignored --nocapture`.
  #[test]
  #[ignore = "needs uv and the network, downloads ~330 MB"]
  fn real_installation() {
    let d = Tmp::new("shared-real");
    let envs = super::super::PythonEnvs::new(d.0.clone(), None);
    SharedEnv::ensure_started(&envs);
    envs.shared.wait_ready(INSTALL_TIMEOUT).unwrap();
    assert_eq!(verify(envs.shared.dir(), true), Ok(()));
    let constraints = std::fs::read_to_string(layout::shared_constraints_file(&d.0)).unwrap();
    assert!(constraints.lines().any(|l| l.starts_with("pandas==")), "{constraints}");
    let numpy = envs.shared.site_packages().join("numpy").join("__init__.py");
    assert!(std::fs::metadata(numpy).unwrap().permissions().readonly());
    make_writable(envs.shared.dir());
  }
}
