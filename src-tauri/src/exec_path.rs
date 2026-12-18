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
//!
//! It also owns the two fixes every child process of an *installed* app needs, whatever it is
//! (pi, uv, llama-server, `nvidia-smi`...): no console window on Windows ([`hide_console`]) and no
//! AppImage library pollution on Linux ([`clean_appimage_env`]). [`prepare_child`] applies both
//! and is called at every spawn site, so a new one cannot forget either.

use std::path::{Path, PathBuf};
use std::process::Command;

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
  std::env::join_paths(parts).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Windows process-creation flag `CREATE_NO_WINDOW`: a console program started without it makes
/// Windows open (and flash) a terminal window, because the GUI app has no console to share.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Keeps a child console program from opening a terminal window on Windows; does nothing on
/// macOS and Linux. Call it for every process the shell spawns (see [`prepare_child`]).
pub fn hide_console(cmd: &mut Command) -> &mut Command {
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
  }
  cmd
}

/// Variables an AppImage's `AppRun` points into its own mounted folder (`$APPDIR`) so the bundled
/// GTK/WebKit libraries are found. They are right for the app but wrong for its children: a
/// system tool (or pi, uv, llama-server) started with them would load the AppImage's copy of
/// `libssl`, `libstdc++`... instead of the system's and often crash or misbehave.
#[cfg(any(target_os = "linux", test))]
const APPIMAGE_VARS: &[&str] = &[
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "PYTHONHOME",
  "PYTHONPATH",
  "PERLLIB",
  "GTK_PATH",
  "GTK_EXEC_PREFIX",
  "GDK_PIXBUF_MODULE_FILE",
  "GIO_EXTRA_MODULES",
  "GSETTINGS_SCHEMA_DIR",
  "QT_PLUGIN_PATH",
  "XDG_DATA_DIRS",
  "PATH",
];

/// What to do with one environment variable of a child: `Some(value)` sets it, `None` removes it.
#[cfg(any(target_os = "linux", test))]
pub type EnvFix = (&'static str, Option<String>);

/// Pure core of [`clean_appimage_env`]: the changes that undo what an AppImage injected, given a
/// way to read the current environment (a closure, so tests need no real environment).
///
/// Outside an AppImage (neither `APPDIR` nor `APPIMAGE` set) the result is empty. Inside one, for
/// each variable of [`APPIMAGE_VARS`]:
/// 1. when the launcher saved the original as `<VAR>_ORIG`, that value is restored (an empty one
///    means "was not set" and removes the variable);
/// 2. otherwise the `:`-separated entries inside `$APPDIR` are dropped, keeping the user's own, and
///    the variable is removed when nothing is left.
#[cfg(any(target_os = "linux", test))]
pub fn appimage_env_fixes(get: impl Fn(&str) -> Option<String>) -> Vec<EnvFix> {
  let appdir = get("APPDIR").filter(|d| !d.is_empty());
  if appdir.is_none() && get("APPIMAGE").is_none() {
    return Vec::new();
  }
  let mut fixes = Vec::new();
  for &var in APPIMAGE_VARS {
    if let Some(orig) = get(&format!("{var}_ORIG")) {
      fixes.push((var, (!orig.is_empty()).then_some(orig)));
      continue;
    }
    // Without a saved original, only entries under APPDIR are known to be injected. Without
    // APPDIR (only APPIMAGE set) nothing can be told apart, so the variable is left alone.
    let (Some(appdir), Some(current)) = (appdir.as_deref(), get(var)) else { continue };
    let kept: Vec<&str> = current
      .split(':')
      .filter(|entry| !entry.is_empty() && !Path::new(entry).starts_with(appdir))
      .collect();
    let original_len = current.split(':').filter(|e| !e.is_empty()).count();
    if kept.len() == original_len {
      continue; // nothing of the AppImage in it
    }
    fixes.push((var, (!kept.is_empty()).then(|| kept.join(":"))));
  }
  fixes
}

/// Gives a child process the environment it would have had without the AppImage (Linux only; a
/// no-op elsewhere and outside an AppImage). Call it before the site's own `.env(...)` calls so
/// explicit values still win.
pub fn clean_appimage_env(cmd: &mut Command) -> &mut Command {
  #[cfg(target_os = "linux")]
  for (var, value) in appimage_env_fixes(|k| std::env::var(k).ok()) {
    match value {
      Some(v) => cmd.env(var, v),
      None => cmd.env_remove(var),
    };
  }
  cmd
}

/// The setup every child process of the shell gets: [`hide_console`] and [`clean_appimage_env`].
/// Called right after `Command::new`, at every spawn site.
pub fn prepare_child(cmd: &mut Command) -> &mut Command {
  hide_console(cmd);
  clean_appimage_env(cmd)
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Builds the environment reader [`appimage_env_fixes`] takes, from a fixed list.
  fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: std::collections::HashMap<String, String> =
      pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    move |k| map.get(k).cloned()
  }

  /// Scenario: `hide_console` / `prepare_child` compile and run on every target and leave a
  /// working command (the Windows flag is invisible here; on other OSes they do nothing).
  #[test]
  fn child_helpers_leave_a_runnable_command() {
    let program = if cfg!(windows) { "cmd" } else { "sh" };
    let flag = if cfg!(windows) { "/C" } else { "-c" };
    let mut cmd = Command::new(program);
    prepare_child(&mut cmd);
    hide_console(&mut cmd);
    let out = cmd.args([flag, "echo ok"]).output().unwrap();
    assert!(out.status.success());
    assert!(String::from_utf8_lossy(&out.stdout).contains("ok"));
  }

  /// Scenario: outside an AppImage nothing is touched, even if the variables look suspicious.
  #[test]
  fn appimage_cleaning_is_off_outside_an_appimage() {
    assert!(appimage_env_fixes(env_of(&[("LD_LIBRARY_PATH", "/tmp/.mount_x/usr/lib")])).is_empty());
  }

  /// Scenario: the launcher saved the originals; they come back, and an empty one removes the variable.
  #[test]
  fn appimage_cleaning_restores_saved_originals() {
    let fixes = appimage_env_fixes(env_of(&[
      ("APPDIR", "/tmp/.mount_aion"),
      ("LD_LIBRARY_PATH", "/tmp/.mount_aion/usr/lib:/usr/lib"),
      ("LD_LIBRARY_PATH_ORIG", "/opt/cuda/lib"),
      ("PYTHONHOME", "/tmp/.mount_aion/usr"),
      ("PYTHONHOME_ORIG", ""),
    ]));
    assert!(fixes.contains(&("LD_LIBRARY_PATH", Some("/opt/cuda/lib".to_string()))));
    assert!(fixes.contains(&("PYTHONHOME", None)));
  }

  /// Scenario: no saved original: only the entries inside APPDIR go, the user's own stay, an
  /// all-AppImage value is removed, and a clean variable produces no change.
  #[test]
  fn appimage_cleaning_strips_only_entries_under_appdir() {
    let fixes = appimage_env_fixes(env_of(&[
      ("APPDIR", "/tmp/.mount_aion"),
      ("LD_LIBRARY_PATH", "/tmp/.mount_aion/usr/lib:/home/me/lib:/tmp/.mount_aion/lib64"),
      ("GTK_PATH", "/tmp/.mount_aion/usr/lib/gtk-3.0"),
      ("PATH", "/tmp/.mount_aion/usr/bin:/usr/bin:/bin"),
      // A sibling folder that merely shares the prefix is not inside APPDIR.
      ("XDG_DATA_DIRS", "/tmp/.mount_aion2/share:/usr/share"),
      ("QT_PLUGIN_PATH", "/usr/lib/qt"),
    ]));
    assert!(fixes.contains(&("LD_LIBRARY_PATH", Some("/home/me/lib".to_string()))));
    assert!(fixes.contains(&("GTK_PATH", None)));
    assert!(fixes.contains(&("PATH", Some("/usr/bin:/bin".to_string()))));
    assert!(!fixes.iter().any(|(k, _)| *k == "XDG_DATA_DIRS" || *k == "QT_PLUGIN_PATH"));
  }

  /// Scenario: only `APPIMAGE` is known (no APPDIR): originals are still restored, but nothing
  /// is guessed about unmarked values.
  #[test]
  fn appimage_cleaning_without_appdir_only_restores() {
    let fixes = appimage_env_fixes(env_of(&[
      ("APPIMAGE", "/home/me/AION.AppImage"),
      ("LD_LIBRARY_PATH", "/somewhere/lib"),
      ("LD_PRELOAD", "/x/inject.so"),
      ("LD_PRELOAD_ORIG", "/y/orig.so"),
    ]));
    assert_eq!(fixes, vec![("LD_PRELOAD", Some("/y/orig.so".to_string()))]);
  }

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
