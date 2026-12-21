//! The Python environment of one chat (`sessions/<dir>/.venv/`) and the environment of its `bash`.
//!
//! Role: the agent's scripts run in the chat's own `.venv`, created LAZILY on the chat's first
//! `bash` or `sandbox_install` (an empty venv takes ~0.4 s, Fase 0), never when a chat is opened.
//! A `.pth` file in its `site-packages` appends the shared environment's `site-packages` AFTER the
//! chat's own: scripts import the base set without reinstalling it, and a package installed in the
//! chat wins over the shared one. The `.venv` lives in the chat folder, outside `workspace/`, so it
//! is hidden from the file panel and deleted with the chat. See `docs/piano-sandbox-agente.md`,
//! point 3 of "Ambienti Python" and section "2. Ambiente di bash".
//!
//! The `.venv` uses uv's default link mode (hardlink on Windows/Linux): the worst case, a script
//! editing a library file of its chat, corrupts the uv cache and the other chats with that package
//! but never the shared environment (installed by copy); remedy `uv cache clean <pkg>`. Accepted
//! by the plan ("Limiti noti").
//!
//! Used by: `permissions/gate.rs` (environment of `bash`), [`super::packages`] (install target),
//! [`super::PythonEnvs::prepare_at_startup`] (temporary folders).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;

use super::{PYTHON_VERSION, PythonEnvs, site_packages, venv_bin, venv_python};
use crate::layout;

/// Name of the file that links a chat `.venv` to the shared environment. The leading underscore
/// keeps it ahead of other `.pth` files, which Python processes in alphabetical order.
const SHARED_PTH: &str = "_aion_shared.pth";

/// Longest the creation of a chat `.venv` may take: instant once CPython is downloaded, but the
/// very first one of the app may have to download it (~30 MB).
const VENV_TIMEOUT: Duration = Duration::from_secs(600);

/// Serializes the creation of `.venv` folders: two `bash` calls of one message run in parallel and
/// would otherwise both create the same environment.
static CREATING: Mutex<()> = Mutex::new(());

/// Creates the chat's `.venv` if it is missing (or broken) and links it to the shared environment.
/// Returns its folder. Blocking: call it off the async runtime.
pub fn ensure_venv(envs: &PythonEnvs, session_dir: &str) -> Result<PathBuf, String> {
  let venv = layout::venv_dir(&envs.data, session_dir).map_err(|e| e.message)?;
  let _guard = CREATING.lock().map_err(|_| "venv lock poisoned".to_string())?;
  if !venv_python(&venv).is_file() {
    let mut cmd = envs.uv_command().ok_or("uv is not available")?;
    // `--clear`: a half-created folder (app closed during the first creation) is replaced.
    cmd.args(["venv", "--quiet", "--no-project", "--clear", "--python", PYTHON_VERSION]).arg(&venv);
    match super::run(cmd, VENV_TIMEOUT) {
      Ok(out) if out.code == 0 => {}
      Ok(out) => return Err(format!("uv venv failed: {}", out.tail(1000))),
      Err(e) => return Err(format!("uv venv: {e}")),
    }
  }
  link_shared(&venv, &envs.shared.site_packages())?;
  Ok(venv)
}

/// Writes (or refreshes) the `.pth` that appends `shared_site` to the chat's `sys.path`. Python
/// ignores a `.pth` line naming a folder that does not exist yet, so the link can be made while the
/// shared environment is still installing.
fn link_shared(venv: &Path, shared_site: &Path) -> Result<(), String> {
  let site = site_packages(venv).ok_or("the chat environment has no site-packages")?;
  let pth = site.join(SHARED_PTH);
  let line = format!("{}\n", shared_site.display());
  if std::fs::read_to_string(&pth).ok().as_deref() != Some(line.as_str()) {
    std::fs::write(&pth, line).map_err(|e| e.to_string())?;
  }
  Ok(())
}

/// Variables the extension adds to, or overrides in, what `bash` inherits for the active chat.
/// Everything else of the user's environment is kept (git, npm and the user's projects need it):
/// the goal is order, not isolation. Serialized as the `env` of a reply on the permissions channel.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BashEnv {
  /// Variables to set, overriding the inherited value.
  pub set: Vec<(String, String)>,
  /// Folders to put at the front of `PATH`, in this order.
  pub path_prepend: Vec<String>,
}

/// The environment of the active chat's `bash`, creating what it needs: the temporary and cache
/// folders always, the `.venv` when uv is available. A `.venv` that cannot be created is logged and
/// left out (the command still runs, with the system's Python if any): a broken Python must never
/// block the agent's other commands.
///
/// Deliberately NOT set (they would break the user's projects attached to the chat):
/// `UV_PROJECT_ENVIRONMENT` (a `uv sync` there would install into the chat's `.venv`),
/// `UV_NO_CONFIG` (the projects' uv settings), `HOME`/`USERPROFILE` or an empty environment (git
/// loses `.gitconfig` and its credential manager, Windows programs need `APPDATA`...), and
/// `MSYS_NO_PATHCONV=1` (Fase 0: it breaks `python /c/...`, `git -C /c/...` and `/tmp`).
pub fn bash_env(envs: &PythonEnvs, session_dir: &str) -> Result<BashEnv, String> {
  let err = |e: crate::store::StoreError| e.message;
  let tmp = layout::tmp_dir(&envs.data, session_dir).map_err(err)?;
  let mpl = layout::cache_dir(&envs.data, session_dir).map_err(err)?.join("matplotlib");
  for dir in [&tmp, &mpl] {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  let text = |p: &Path| p.display().to_string();
  let mut env = BashEnv::default();
  let mut set = |k: &str, v: String| env.set.push((k.to_string(), v));
  // Temporary files of scripts (and Git Bash's `/tmp`, mounted on `TMP`) land in the chat.
  for name in ["TMP", "TEMP", "TMPDIR"] {
    set(name, text(&tmp));
  }
  set("MPLCONFIGDIR", text(&mpl));
  // uv run by the agent shares the app's cache and CPython instead of downloading its own.
  set("UV_CACHE_DIR", text(&layout::uv_cache_dir(&envs.data)));
  set("UV_PYTHON_INSTALL_DIR", text(&layout::uv_python_dir(&envs.data)));
  // Never the user's `~/.local` packages; `pip` refuses to run outside a virtual environment, so
  // it can never install into the system Python; no `.pyc` written next to the scripts or into
  // the read-only shared environment (it ships precompiled); UTF-8 output on every Windows locale.
  set("PYTHONNOUSERSITE", "1".into());
  set("PIP_REQUIRE_VIRTUALENV", "true".into());
  set("PYTHONDONTWRITEBYTECODE", "1".into());
  set("PYTHONIOENCODING", "utf-8".into());
  if envs.uv.is_some() {
    match ensure_venv(envs, session_dir) {
      Ok(venv) => {
        set("VIRTUAL_ENV", text(&venv));
        env.path_prepend.push(text(&venv_bin(&venv)));
      }
      Err(e) => log::warn!("chat Python environment not available: {e}"),
    }
  }
  if let Some(dir) = envs.uv.as_deref().and_then(Path::parent) {
    env.path_prepend.push(text(dir));
  }
  Ok(env)
}

/// Empties the temporary folder of every chat. Called at startup, when no command can be running.
/// Reserved folders and links are skipped; failures only cost disk space, so they are only logged.
pub fn clean_tmp_folders(data: &Path) {
  let Ok(entries) = std::fs::read_dir(layout::sessions_root(data)) else { return };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    if !entry.file_type().is_ok_and(|t| t.is_dir()) {
      continue;
    }
    let Ok(tmp) = layout::tmp_dir(data, &name) else { continue };
    // Never follow a link planted in the workspace: only a real folder is removed.
    if std::fs::symlink_metadata(&tmp).is_ok_and(|m| m.is_dir())
      && let Err(e) = std::fs::remove_dir_all(&tmp)
    {
      log::warn!("cannot empty the temporary folder of chat {name}: {e}");
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  /// Scenario: without uv, `bash` still gets its temporary folders and the Python variables, but
  /// no `VIRTUAL_ENV` and nothing added to `PATH`; the folders are created inside the chat.
  #[test]
  fn bash_env_without_uv_keeps_order_but_no_venv() {
    let d = Tmp::new("session-nouv");
    let envs = PythonEnvs::with_uv(d.0.clone(), None);
    let env = bash_env(&envs, "c1").unwrap();
    let get = |k: &str| env.set.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    let tmp = layout::tmp_dir(&d.0, "c1").unwrap();
    assert_eq!(get("TMP"), Some(tmp.display().to_string()));
    assert_eq!(get("TMPDIR"), get("TEMP"));
    assert_eq!(get("PYTHONNOUSERSITE").as_deref(), Some("1"));
    assert_eq!(get("PIP_REQUIRE_VIRTUALENV").as_deref(), Some("true"));
    assert_eq!(get("VIRTUAL_ENV"), None);
    assert!(env.path_prepend.is_empty());
    assert!(tmp.is_dir() && layout::cache_dir(&d.0, "c1").unwrap().join("matplotlib").is_dir());
    // The variables that would break the user's projects are never set.
    for name in
      ["UV_PROJECT_ENVIRONMENT", "UV_NO_CONFIG", "HOME", "USERPROFILE", "MSYS_NO_PATHCONV"]
    {
      assert_eq!(get(name), None, "{name}");
    }
    assert!(bash_env(&envs, "..").is_err(), "an unsafe folder id builds no path");
  }

  /// Scenario: the `.pth` names the shared `site-packages` and is rewritten only when it changes.
  #[test]
  fn the_pth_links_the_shared_environment() {
    let d = Tmp::new("session-pth");
    let venv = d.0.join(".venv");
    let site = if cfg!(windows) {
      "Lib/site-packages".to_string()
    } else {
      "lib/python3.12/site-packages".into()
    };
    write(&venv, &format!("{site}/keep.txt"), "");
    let shared = d.0.join("shared/site-packages");
    link_shared(&venv, &shared).unwrap();
    let pth = site_packages(&venv).unwrap().join(SHARED_PTH);
    assert_eq!(std::fs::read_to_string(&pth).unwrap(), format!("{}\n", shared.display()));
    link_shared(&venv, &d.0.join("other")).unwrap();
    assert!(std::fs::read_to_string(&pth).unwrap().contains("other"));
  }

  /// Scenario: the startup cleanup empties every chat's `.tmp` and touches nothing else.
  #[test]
  fn startup_empties_only_the_tmp_folders() {
    let d = Tmp::new("session-tmp");
    write(&d.0, "sessions/c1/workspace/.tmp/x.bin", "x");
    write(&d.0, "sessions/c1/workspace/report.docx", "keep");
    write(&d.0, "sessions/c2/uploads/u/a.txt", "keep");
    clean_tmp_folders(&d.0);
    assert!(!d.0.join("sessions/c1/workspace/.tmp").exists());
    assert!(d.0.join("sessions/c1/workspace/report.docx").is_file());
    assert!(d.0.join("sessions/c2/uploads/u/a.txt").is_file());
  }

  /// Scenario (real uv): the chat `.venv` is created with uv's CPython, its `sys.prefix` is the
  /// chat folder, and a package of the shared environment is importable through the `.pth`.
  /// Run by hand after `shared::tests::real_installation` logic: needs uv and the network.
  #[test]
  #[ignore = "needs uv and the network, downloads ~330 MB"]
  fn real_venv_sees_the_shared_environment() {
    let d = Tmp::new("session-real");
    let envs = PythonEnvs::new(d.0.clone(), None);
    super::super::shared::SharedEnv::ensure_started(&envs);
    envs.shared.wait_ready(Duration::from_secs(1800)).unwrap();
    let venv = ensure_venv(&envs, "c1").unwrap();
    let mut cmd = std::process::Command::new(venv_python(&venv));
    cmd.args(["-c", "import sys, pandas, docx; print(sys.prefix)"]);
    let out = super::super::run(cmd, Duration::from_secs(120)).unwrap();
    assert_eq!(out.code, 0, "{}", out.stderr);
    let prefix = std::path::PathBuf::from(out.stdout.trim());
    assert_eq!(prefix.canonicalize().unwrap(), venv.canonicalize().unwrap());
    super::super::shared::make_writable(envs.shared.dir());
  }
}
