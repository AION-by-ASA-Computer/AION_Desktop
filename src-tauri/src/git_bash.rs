//! Detects Git Bash on Windows, so the UI can tell the user when pi's `bash` tool cannot work.
//!
//! Role: pi's `bash` tool needs a bash on Windows, and the one it looks for is the one that ships
//! with Git for Windows. Many users do not have it. Chat itself works without it (only commands
//! the agent wants to run in a shell fail), so the answer is shown as a non-blocking notice, with a
//! download link, instead of stopping the app. Decisions behind this module:
//! - Git is not bundled: its license is GPL, and the product is closed source (CLAUDE.md).
//! - pi's bash tool is not switched to PowerShell: the permission rules (`permissions/bash.rs`)
//!   analyse bash syntax only, so another shell would run commands they cannot check.
//!
//! The detection mirrors where pi looks (Git for Windows' default folders, then `PATH`). The logic
//! is pure functions over folder lists so it is tested on any OS; only [`git_bash_status`] reads
//! the real environment, and only on Windows (elsewhere nothing is required).
//!
//! Used by: the `git_bash_status` command, called once at startup by the UI (`GitBashNotice`).

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::exec_path;

/// Official download page of Git for Windows (the one the notice links to). The same host is the
/// only one the WebView may open (`capabilities/default.json`).
pub const DOWNLOAD_URL: &str = "https://git-scm.com/download/win";

/// Answer of the `git_bash_status` command.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct GitBashStatus {
  /// This OS needs Git Bash for pi's `bash` tool (only Windows does). When false the UI shows nothing.
  pub required: bool,
  /// A usable bash was found.
  pub found: bool,
  /// Where it was found, for the diagnostics.
  pub path: Option<String>,
  /// Where to download Git for Windows.
  pub download_url: &'static str,
}

/// Where Git for Windows puts its bash below an install root (`C:\Program Files`, ...): the
/// `bin` launcher pi prefers, then the real one under `usr\bin`.
fn bash_in_root(root: &Path) -> [PathBuf; 2] {
  [
    root.join("Git").join("bin").join("bash.exe"),
    root.join("Git").join("usr").join("bin").join("bash.exe"),
  ]
}

/// True for the `bash.exe` that Windows itself provides to start WSL (`System32`, or the
/// `WindowsApps` alias). It is not Git Bash: it runs commands inside a Linux distribution, where
/// Windows paths and programs do not exist, so it must not count as "Git Bash is installed".
fn is_wsl_launcher(path: &Path) -> bool {
  path.components().any(|c| {
    let part = c.as_os_str().to_string_lossy().to_ascii_lowercase();
    part == "system32" || part == "windowsapps"
  })
}

/// Finds a bash the way pi does: first the default Git for Windows folders below each of `roots`,
/// then a `bash.exe` in any of `path_dirs`, skipping the WSL launcher.
pub fn find_git_bash(roots: &[PathBuf], path_dirs: &[PathBuf]) -> Option<PathBuf> {
  let in_roots = roots.iter().flat_map(|r| bash_in_root(r));
  let on_path = path_dirs.iter().map(|d| d.join("bash.exe")).filter(|p| !is_wsl_launcher(p));
  in_roots.chain(on_path).find(|p| p.is_file())
}

/// The install roots to look in, read from the Windows environment: both `Program Files` folders
/// (Git's default, for all users) and `%LOCALAPPDATA%\Programs` (its per-user install).
fn install_roots() -> Vec<PathBuf> {
  let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
  ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
    .iter()
    .filter_map(|n| var(n))
    .chain(var("LOCALAPPDATA").map(|p| p.join("Programs")))
    .collect()
}

/// Builds the answer: `required` decides whether anything is looked up at all.
fn status_with(required: bool, detect: impl FnOnce() -> Option<PathBuf>) -> GitBashStatus {
  let path = if required { detect() } else { None };
  GitBashStatus {
    required,
    found: path.is_some(),
    path: path.map(|p| p.display().to_string()),
    download_url: DOWNLOAD_URL,
  }
}

/// Command `git_bash_status`: is the bash that pi's `bash` tool needs available?
///
/// Cheap (a handful of `stat` calls) but `PATH` can contain slow network folders, so it runs on the
/// blocking pool. Called by the UI once at startup and again when the user clicks "check again".
#[tauri::command]
pub async fn git_bash_status() -> GitBashStatus {
  let required = cfg!(windows);
  tauri::async_runtime::spawn_blocking(move || {
    status_with(required, || find_git_bash(&install_roots(), &exec_path::search_dirs()))
  })
  .await
  .unwrap_or_else(|_| status_with(false, || None))
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A scratch folder that is removed at the end of the test.
  struct Scratch(PathBuf);
  impl Scratch {
    fn new(tag: &str) -> Self {
      let dir = std::env::temp_dir().join(format!("aion-gitbash-{tag}-{}", uuid::Uuid::new_v4()));
      std::fs::create_dir_all(&dir).unwrap();
      Self(dir)
    }
    /// Creates an empty file (and its folders) below the scratch folder.
    fn file(&self, rel: &str) -> PathBuf {
      let p = self.0.join(rel);
      std::fs::create_dir_all(p.parent().unwrap()).unwrap();
      std::fs::write(&p, b"x").unwrap();
      p
    }
  }
  impl Drop for Scratch {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  /// Scenario: Git for Windows in a `Program Files`-style root is found, `bin` before `usr\bin`.
  #[test]
  fn finds_bash_in_a_default_git_folder() {
    let s = Scratch::new("root");
    let usr = s.file("pf/Git/usr/bin/bash.exe");
    assert_eq!(find_git_bash(&[s.0.join("pf")], &[]), Some(usr));
    let bin = s.file("pf/Git/bin/bash.exe");
    assert_eq!(find_git_bash(&[s.0.join("pf")], &[]), Some(bin));
  }

  /// Scenario: no known folder has it but a `PATH` folder does (portable Git, Scoop...).
  #[test]
  fn finds_bash_on_the_path() {
    let s = Scratch::new("path");
    let bash = s.file("tools/bin/bash.exe");
    assert_eq!(find_git_bash(&[s.0.join("nowhere")], &[s.0.join("tools/bin")]), Some(bash));
  }

  /// Scenario: nothing installed gives `None`.
  #[test]
  fn reports_missing_bash() {
    let s = Scratch::new("none");
    assert_eq!(find_git_bash(&[s.0.join("pf")], &[s.0.join("bin")]), None);
  }

  /// Scenario: the WSL launcher in `System32` is not Git Bash, even though it is named `bash.exe`.
  #[test]
  fn ignores_the_wsl_launcher() {
    let s = Scratch::new("wsl");
    s.file("Windows/System32/bash.exe");
    s.file("Users/me/AppData/Local/Microsoft/WindowsApps/bash.exe");
    let dirs =
      [s.0.join("Windows/System32"), s.0.join("Users/me/AppData/Local/Microsoft/WindowsApps")];
    assert_eq!(find_git_bash(&[], &dirs), None);
  }

  /// Scenario: where nothing is required (macOS, Linux) no lookup happens and the answer says so;
  /// where it is required the result of the lookup is reported with the download link.
  #[test]
  fn status_reflects_whether_bash_is_required() {
    let not_needed = status_with(false, || panic!("must not look anything up"));
    assert_eq!(
      not_needed,
      GitBashStatus { required: false, found: false, path: None, download_url: DOWNLOAD_URL }
    );
    let missing = status_with(true, || None);
    assert!(missing.required && !missing.found && missing.path.is_none());
    let found = status_with(true, || Some(PathBuf::from("C:/Git/bin/bash.exe")));
    assert!(found.required && found.found && found.path.is_some());
  }
}
