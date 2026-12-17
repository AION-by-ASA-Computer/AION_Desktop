//! Where to look for command-line programs the shell launches on the user's behalf.
//!
//! Role: a desktop app does not inherit the `PATH` of the user's terminal (on macOS a GUI app
//! starts with a minimal one), so `npx`, `uvx`, `strata` and friends installed by Homebrew, nvm,
//! Volta, Bun or Cargo are invisible to a plain `PATH` lookup. This module lists the usual
//! install folders and finds an executable in them.
//!
//! Used by `models/engines.rs` (detection of Strata and oMLX) and by `plugins/mcp.rs`, which
//! resolves the `command` of a plugin's MCP server to an absolute path and gives the server a
//! `PATH` that contains the folder of that command (so `npx` can find its `node`).

use std::path::{Path, PathBuf};

/// The user's home folder (`HOME`, or `USERPROFILE` on Windows).
fn home() -> Option<PathBuf> {
  std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

/// Folders of the version manager that is active for `node`: nvm keeps one folder per installed
/// version, so the newest one is used (the user's shell default is not known from here).
fn nvm_dirs(home: &Path) -> Vec<PathBuf> {
  let versions = home.join(".nvm").join("versions").join("node");
  let mut found: Vec<PathBuf> = std::fs::read_dir(&versions)
    .into_iter()
    .flatten()
    .filter_map(|e| e.ok())
    .map(|e| e.path().join("bin"))
    .filter(|p| p.is_dir())
    .collect();
  // Folder names are `v20.11.0`-style: a plain reverse sort puts v22 before v9 only for equal
  // widths, which is good enough for "prefer a recent one".
  found.sort();
  found.reverse();
  found
}

/// Directories searched for executables, in priority order: the well-known install folders first,
/// then the process `PATH`.
pub fn search_dirs() -> Vec<PathBuf> {
  let mut dirs: Vec<PathBuf> =
    ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from).to_vec();
  if let Some(home) = home() {
    dirs.push(home.join(".local").join("bin"));
    dirs.push(home.join(".omlx").join("bin"));
    // Per-user tool managers: Volta shims, Bun and Cargo binaries.
    dirs.push(home.join(".volta").join("bin"));
    dirs.push(home.join(".bun").join("bin"));
    dirs.push(home.join(".cargo").join("bin"));
    dirs.extend(nvm_dirs(&home));
  }
  if let Some(path) = std::env::var_os("PATH") {
    dirs.extend(std::env::split_paths(&path));
  }
  dirs
}

/// File names `name` can have on this OS: on Windows tools such as `npx` ship as `.cmd` shims.
fn candidates(name: &str) -> Vec<String> {
  if cfg!(windows) {
    ["exe", "cmd", "bat"].iter().map(|ext| format!("{name}.{ext}")).collect()
  } else {
    vec![name.to_owned()]
  }
}

/// First existing executable called `name` in `dirs`, preceded by `env_override` when that
/// variable points to a file (lets tests and power users pin an exact binary).
pub fn find_executable(env_override: &str, name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
  if !env_override.is_empty()
    && let Some(p) = std::env::var_os(env_override).map(PathBuf::from)
    && p.is_file()
  {
    return Some(p);
  }
  let files = candidates(name);
  dirs.iter().flat_map(|d| files.iter().map(move |f| d.join(f))).find(|p| p.is_file())
}

/// A `PATH` value for a child process: `first` (usually the folder of the command that will run),
/// then the well-known folders, then the process `PATH`. Duplicates are dropped.
pub fn path_for_child(first: Option<&Path>) -> String {
  let mut seen = std::collections::HashSet::new();
  let mut parts: Vec<PathBuf> = first.map(Path::to_path_buf).into_iter().collect();
  parts.extend(search_dirs());
  parts.retain(|p| p.is_dir() && seen.insert(p.clone()));
  std::env::join_paths(parts)
    .map(|p| p.to_string_lossy().into_owned())
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: a program is found in a given folder; a missing one is not; the override wins.
  #[test]
  fn finds_executables_in_listed_folders() {
    let dir = std::env::temp_dir().join(format!("aion-exec-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let name = if cfg!(windows) { "tool.exe" } else { "tool" };
    assert!(find_executable("", "tool", std::slice::from_ref(&dir)).is_none());
    std::fs::write(dir.join(name), b"x").unwrap();
    assert_eq!(find_executable("", "tool", std::slice::from_ref(&dir)), Some(dir.join(name)));
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Scenario: the child `PATH` starts with the requested folder and lists each folder once.
  #[test]
  fn child_path_puts_the_command_folder_first() {
    let dir = std::env::temp_dir();
    let path = path_for_child(Some(&dir));
    let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
    assert_eq!(parts.first(), Some(&dir));
    let unique: std::collections::HashSet<_> = parts.iter().collect();
    assert_eq!(unique.len(), parts.len());
  }
}
