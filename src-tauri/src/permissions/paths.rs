//! Paths of the permission engine: what file a tool call really touches, and whether it is special.
//!
//! Role: [`super::decide`] must judge the file that will be opened, not the text the model wrote.
//! The two functions that resolve a path mirror the two ways it gets opened:
//!
//! * [`resolve_for_pi`]: pi's own tools (`read`, `write`, ...) expand `~` and a leading `@`, then
//!   collapse `..` **in the text** (Node's `path.resolve`) before opening the file;
//! * [`resolve_for_shell`]: commands run by `bash` hand the text to the OS, which follows a link
//!   **before** applying the `..` after it. `link/../x` is therefore not the same file in the two cases.
//!
//! Both end with a canonical path (links followed, real letter case), also when the file does not
//! exist yet: the nearest existing parent is canonicalised and the rest is appended.
//!
//! Comparison rule used everywhere: checks that PROTECT ignore letter case (macOS and Windows do),
//! checks that ALLOW are exact on canonical paths. A doubt therefore always ends in a question.

use std::ffi::OsString;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

/// Most folder entries [`search_risk`] looks at before giving up and asking.
const SEARCH_BUDGET: usize = 50_000;
/// Most files a shell glob may stand for before the command is simply asked.
const GLOB_LIMIT: usize = 2_000;

/// Folders of third-party or generated files, skipped when looking for the user's `.env` files: they
/// are what makes a project big, and a secret of the user does not live there.
const SKIPPED_DIRS: [&str; 7] =
  ["node_modules", ".git", "target", ".venv", "venv", "__pycache__", "site-packages"];

/// Folders with credentials, relative to the user's home. They cover the three systems at once: a
/// folder that does not exist on this one simply never matches.
const SECRET_HOME_DIRS: [&str; 12] = [
  ".ssh",
  ".aws",
  ".gnupg",
  "Library/Keychains",
  ".local/share/keyrings",
  ".local/share/kwalletd",
  "AppData/Roaming/Microsoft/Credentials",
  "AppData/Roaming/Microsoft/Crypto",
  "AppData/Roaming/Microsoft/Protect",
  "AppData/Roaming/Microsoft/Vault",
  "AppData/Local/Microsoft/Credentials",
  "AppData/Local/Microsoft/Vault",
];
/// The system keychain of macOS, outside the home.
const SECRET_SYSTEM_DIRS: [&str; 1] = ["/Library/Keychains"];

/// Why a path asks even in Auto and even inside an enabled folder. Sent to the card as a warning.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Risk {
  /// Data of AION Desktop itself (index, agents, plugins, other chats).
  AppData,
  /// Credentials of the user (`~/.ssh`, keychains, ...).
  Secrets,
  /// An `.env` file, or a content search that would read one.
  EnvFile,
  /// A write inside `.git/`: its config and hooks make a plain `git status` run code.
  GitInternals,
  /// The real file cannot be established (dangling link, unreadable folder, odd Windows name).
  Unverifiable,
  /// A write into the `.aion/` folder of a project (its instructions and extracted texts): the
  /// user changes those from the project page, so the agent asks even in Auto.
  ProjectMeta,
}

impl Risk {
  /// Name of the warning, as the UI translates it (`desktop.permissions.warnings.*`).
  pub fn name(self) -> &'static str {
    match self {
      Risk::AppData => "app_data",
      Risk::Secrets => "secrets",
      Risk::EnvFile => "env_file",
      Risk::GitInternals => "git_internals",
      Risk::Unverifiable => "unverifiable",
      Risk::ProjectMeta => "project_meta",
    }
  }
}

/// The places that matter for one chat. Every path is canonical (see [`Places::new`]).
#[derive(Debug, Clone)]
pub struct Places {
  /// The user's home.
  pub home: PathBuf,
  /// App data folder: protected, except the folders below.
  pub data: PathBuf,
  /// The chat's workspace: cwd of every tool, readable, writable in Auto.
  pub workspace: PathBuf,
  /// Folders readable without asking besides the workspace: uploads and active skills.
  pub readable: Vec<PathBuf>,
  /// Single files pi saved outside the chat (long outputs) and told the model to read.
  pub outputs: Vec<PathBuf>,
  /// Folders inside the workspace where a write always asks ([`Risk::ProjectMeta`]): the `.aion/`
  /// of a project folder. Empty for a classic chat.
  pub protected_writes: Vec<PathBuf>,
}

impl Places {
  /// Canonicalises every path, so the later comparisons never depend on how they were written.
  pub fn new(home: &Path, data: &Path, workspace: &Path, readable: &[PathBuf]) -> Self {
    let real = |p: &Path| canonical(p).path;
    Places {
      home: real(home),
      data: real(data),
      workspace: real(workspace),
      readable: readable.iter().map(|p| real(p)).collect(),
      outputs: Vec::new(),
      protected_writes: Vec::new(),
    }
  }
}

/// A resolved path.
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
  /// Canonical path, or the best absolute path available when `certain` is false.
  pub path: PathBuf,
  /// False when the real file could not be established: the caller must ask.
  pub certain: bool,
}

/// Turns the verbatim paths Windows returns (`\\?\C:\x`) into the usual form, which is what the
/// user recognises and what Node accepts everywhere. On macOS it also drops the prefix of the data
/// volume, a second name of every user file that `realpath` leaves alone.
pub(crate) fn plain(path: PathBuf) -> PathBuf {
  if cfg!(windows) {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
      return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
      return PathBuf::from(rest.to_string());
    }
  }
  if cfg!(target_os = "macos")
    && let Ok(rest) = path.strip_prefix("/System/Volumes/Data")
  {
    let short = Path::new("/").join(rest);
    if short.exists() {
      return short;
    }
  }
  path
}

/// True for names Windows rewrites silently (`.git.`, `.env `) or that address a hidden stream of
/// a file (`x:stream`): the name checked would not be the name opened.
fn odd_windows_name(path: &Path) -> bool {
  cfg!(windows)
    && path.components().any(|c| match c {
      Component::Normal(n) => {
        let n = n.to_string_lossy();
        n.contains(':') || n.ends_with('.') || n.ends_with(' ')
      }
      _ => false,
    })
}

/// Canonicalises an absolute path that may not exist yet, through its nearest existing parent.
///
/// A link that points nowhere is reported as not certain: writing to it would create its target,
/// wherever that is. The same goes for a folder that cannot be read.
pub fn canonical(path: &Path) -> Target {
  let unsure = || Target { path: path.to_path_buf(), certain: false };
  let mut missing: Vec<OsString> = Vec::new();
  let mut current = path.to_path_buf();
  loop {
    match current.canonicalize() {
      Ok(real) => {
        let mut out = plain(real);
        out.extend(missing.iter().rev());
        let certain = !odd_windows_name(path);
        return Target { path: out, certain };
      }
      Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
        if current.symlink_metadata().is_ok() {
          return unsure();
        }
        let (Some(name), Some(parent)) = (current.file_name(), current.parent()) else {
          return unsure();
        };
        missing.push(name.to_os_string());
        current = parent.to_path_buf();
      }
      Err(_) => return unsure(),
    }
  }
}

/// True for the Unicode spaces pi turns into a normal space before opening a file.
fn is_unicode_space(c: char) -> bool {
  matches!(c, '\u{00A0}' | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}')
}

/// The text of a canonical path that pi can be given instead of the model's, or `None` when pi would
/// alter it again (a folder name containing one of the spaces it normalises).
pub fn as_pi_input(path: &Path) -> Option<String> {
  let text = path.to_str()?;
  (!text.chars().any(is_unicode_space)).then(|| text.to_string())
}

/// Decodes `%XX` sequences of a `file://` URL; `None` when they are malformed or not UTF-8.
fn percent_decode(text: &str) -> Option<String> {
  let bytes = text.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' {
      let hex = text.get(i + 1..i + 3)?;
      out.push(u8::from_str_radix(hex, 16).ok()?);
      i += 3;
    } else {
      out.push(bytes[i]);
      i += 1;
    }
  }
  String::from_utf8(out).ok()
}

/// Removes `.` and `..` from the text of an absolute path, as Node's `path.resolve` does.
fn collapse(path: &Path) -> PathBuf {
  let mut out = PathBuf::new();
  for part in path.components() {
    match part {
      Component::CurDir => {}
      Component::ParentDir => {
        out.pop();
      }
      other => out.push(other),
    }
  }
  out
}

/// Resolves the `path` argument of one of pi's own tools. An empty `raw` means the working folder.
///
/// Mirrors pi's `resolveToCwd`. A small difference would not be a hole, because the caller gives pi
/// the canonical path found here in place of the original. `Err` is a reason to refuse the call.
pub fn resolve_for_pi(raw: &str, cwd: &Path, home: &Path) -> Result<Target, String> {
  if raw.contains('\0') {
    return Err("the path is not valid".into());
  }
  let text: String = raw.chars().map(|c| if is_unicode_space(c) { ' ' } else { c }).collect();
  let text = text.strip_prefix('@').unwrap_or(&text);
  let joined = if let Some(url) = text.strip_prefix("file://") {
    // Only local files: `file://server/share` would reach another computer.
    let local = url.strip_prefix("localhost").unwrap_or(url);
    let decoded = local.starts_with('/').then(|| percent_decode(local)).flatten();
    let decoded = decoded.ok_or("only local file URLs are supported")?;
    // `file:///C:/x` carries a slash before the drive letter.
    let drive = cfg!(windows) && decoded.as_bytes().get(2) == Some(&b':');
    PathBuf::from(if drive { &decoded[1..] } else { &decoded })
  } else if text == "~" {
    home.to_path_buf()
  } else if let Some(rest) =
    text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\").filter(|_| cfg!(windows)))
  {
    home.join(rest)
  } else {
    cwd.join(text)
  };
  if !joined.is_absolute() {
    // `C:file` on Windows depends on a per-drive working folder nobody here knows.
    return Ok(Target { path: joined, certain: false });
  }
  Ok(canonical(&collapse(&joined)))
}

/// Resolves an argument of a shell command (quotes and `~` already handled by the lexer).
///
/// Links are followed one component at a time, so a `..` after a link goes to the parent of where
/// the link points, like the OS does.
pub fn resolve_for_shell(raw: &str, cwd: &Path) -> Target {
  let mut text = raw.to_string();
  if cfg!(windows) && text.starts_with('/') {
    // Git Bash writes `C:\x` as `/c/x`; other absolute paths live in its private root.
    let b = text.as_bytes();
    let drive =
      b.get(1).is_some_and(u8::is_ascii_alphabetic) && matches!(b.get(2), None | Some(b'/'));
    if !drive {
      return Target { path: PathBuf::from(text), certain: false };
    }
    text = format!("{}:/{}", b[1] as char, text.get(3..).unwrap_or_default());
  }
  let joined = cwd.join(&text);
  if !joined.is_absolute() || odd_windows_name(Path::new(&text)) {
    return Target { path: joined, certain: false };
  }
  let mut current = PathBuf::new();
  for part in joined.components() {
    match part {
      Component::CurDir => {}
      Component::ParentDir => {
        current.pop();
      }
      Component::Normal(_) => {
        current.push(part);
        let step = canonical(&current);
        if !step.certain {
          return step;
        }
        current = step.path;
      }
      other => current.push(other),
    }
  }
  Target { path: current, certain: true }
}

/// `path` is `root` or below it, ignoring ASCII case. For protective checks only.
fn loosely_under(root: &Path, path: &Path) -> bool {
  let mut parts = path.components();
  root
    .components()
    .all(|r| parts.next().is_some_and(|p| p.as_os_str().eq_ignore_ascii_case(r.as_os_str())))
}

/// True for `.env` and `.env.<name>`, except the templates projects publish on purpose.
fn is_env_name(name: &str) -> bool {
  let name = name.to_ascii_lowercase();
  let template = [".example", ".sample", ".template", ".dist"].iter().any(|s| name.ends_with(s));
  name == ".env" || (name.starts_with(".env.") && !template)
}

/// Every folder of credentials on this computer.
fn secret_dirs(home: &Path) -> impl Iterator<Item = PathBuf> {
  let under_home: Vec<PathBuf> = SECRET_HOME_DIRS.iter().map(|d| home.join(d)).collect();
  under_home.into_iter().chain(SECRET_SYSTEM_DIRS.iter().map(PathBuf::from))
}

/// Why `target` is protected, if it is. `writing` matters for `.git/`, which is harmless to read.
pub fn risk(places: &Places, target: &Target, writing: bool) -> Option<Risk> {
  let path = &target.path;
  if !target.certain {
    return Some(Risk::Unverifiable);
  }
  if secret_dirs(&places.home).any(|dir| loosely_under(&dir, path)) {
    return Some(Risk::Secrets);
  }
  // AION's own files in a project folder: readable like the rest, written only from the project page.
  if writing && places.protected_writes.iter().any(|dir| loosely_under(dir, path)) {
    return Some(Risk::ProjectMeta);
  }
  // The chat's own folders live under the app data and are the one exception to its protection.
  let own = path.starts_with(&places.workspace)
    || (!writing && places.readable.iter().any(|r| path.starts_with(r)));
  if !own && loosely_under(&places.data, path) {
    return Some(Risk::AppData);
  }
  // A folder called `.env` is usually a Python environment, not a file of secrets.
  if path.file_name().is_some_and(|n| is_env_name(&n.to_string_lossy())) && !path.is_dir() {
    return Some(Risk::EnvFile);
  }
  if writing && path.components().any(|c| c.as_os_str().eq_ignore_ascii_case(".git")) {
    return Some(Risk::GitInternals);
  }
  None
}

/// Why a search in the CONTENT of everything below `dir` must ask: it would read a protected file.
///
/// Without this, `grep KEY` in a project would print the `.env` that `read` refuses to open silently.
/// The walk is bounded: a folder too big to check is reported as [`Risk::Unverifiable`].
pub fn search_risk(places: &Places, dir: &Path) -> Option<Risk> {
  if !dir.is_dir() {
    return None;
  }
  if secret_dirs(&places.home).any(|s| loosely_under(dir, &s)) {
    return Some(Risk::Secrets);
  }
  // `dir` above the app data would also search the other chats.
  if loosely_under(dir, &places.data) {
    return Some(Risk::AppData);
  }
  let mut left = SEARCH_BUDGET;
  let mut pending = vec![dir.to_path_buf()];
  while let Some(next) = pending.pop() {
    // An unreadable folder is unreadable for the search too.
    let Ok(entries) = std::fs::read_dir(&next) else { continue };
    for entry in entries.flatten() {
      if left == 0 {
        return Some(Risk::Unverifiable);
      }
      left -= 1;
      let name = entry.file_name();
      let name = name.to_string_lossy();
      // `file_type` does not follow links, and neither do the searches that get here.
      let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
      if is_dir && !SKIPPED_DIRS.contains(&name.as_ref()) {
        pending.push(entry.path());
      } else if !is_dir && is_env_name(&name) {
        return Some(Risk::EnvFile);
      }
    }
  }
  None
}

/// `*` and `?` matching of one name, without recursion (the classic two-pointer algorithm).
fn glob_match(pattern: &[char], name: &[char]) -> bool {
  let (mut p, mut n) = (0, 0);
  let mut star: Option<(usize, usize)> = None;
  while n < name.len() {
    match pattern.get(p) {
      Some('*') => {
        star = Some((p, n));
        p += 1;
      }
      Some(c) if *c == '?' || *c == name[n] => {
        p += 1;
        n += 1;
      }
      _ => match star {
        // Let the last star swallow one more character and retry.
        Some((sp, sn)) => {
          p = sp + 1;
          n = sn + 1;
          star = Some((sp, sn + 1));
        }
        None => return false,
      },
    }
  }
  pattern[p..].iter().all(|c| *c == '*')
}

/// Expands an unquoted `*`/`?` argument like the shell will, or `None` when it cannot be done safely.
///
/// Only the last component may hold the wildcard. A match whose argument would start with `-` is
/// refused: the command would read that file name as an option (`sort *` with a file called `-ox`).
/// No match returns an empty list: the shell then passes the pattern itself, which names no file.
pub fn expand_glob(raw: &str, cwd: &Path) -> Option<Vec<String>> {
  let (dir, pattern) = match raw.rfind('/') {
    Some(at) => raw.split_at(at + 1),
    None => ("", raw),
  };
  if dir.contains(['*', '?']) {
    return None;
  }
  let folder = resolve_for_shell(if dir.is_empty() { "." } else { dir }, cwd);
  if !folder.certain {
    return None;
  }
  let Ok(entries) = std::fs::read_dir(&folder.path) else { return Some(Vec::new()) };
  let wanted: Vec<char> = pattern.chars().collect();
  // Before bash 5.2 `.*` also stands for `.` and `..`, the whole parent folder.
  let mut out: Vec<String> = [".", ".."]
    .iter()
    .filter(|n| pattern.starts_with('.') && glob_match(&wanted, &n.chars().collect::<Vec<_>>()))
    .map(|n| format!("{dir}{n}"))
    .collect();
  for entry in entries.flatten() {
    // A name that is not Unicode cannot be compared: leave the decision to the user.
    let name = entry.file_name().into_string().ok()?;
    // Hidden files need an explicit dot in the pattern, as in bash.
    if name.starts_with('.') && !pattern.starts_with('.') {
      continue;
    }
    if glob_match(&wanted, &name.chars().collect::<Vec<_>>()) {
      let argument = format!("{dir}{name}");
      if argument.starts_with('-') || out.len() >= GLOB_LIMIT {
        return None;
      }
      out.push(argument);
    }
  }
  Some(out)
}

/// False when `git` run in `cwd` would obey a config the agent can write.
///
/// Files below `.git/` are protected, but git also accepts a folder that merely LOOKS like a bare
/// repository (`HEAD`, `objects/`, `refs/`) and obeys the `config` next to them. The agent could
/// create those in its workspace with plain writes, and that config can start programs.
pub fn git_is_safe(cwd: &Path) -> bool {
  for dir in cwd.ancestors() {
    // Same order as git: a real `.git` wins over a bare repository in the same folder.
    if dir.join(".git").symlink_metadata().is_ok() {
      return true;
    }
    if ["HEAD", "objects", "refs"].iter().all(|n| dir.join(n).symlink_metadata().is_ok()) {
      return false;
    }
  }
  true
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  /// A home, an app data folder inside it and a chat with one upload and one skill.
  pub fn fixture(d: &Tmp) -> Places {
    let home = d.0.join("home");
    let data = home.join("appdata");
    let chat = data.join("sessions/c1");
    write(&d.0, "home/appdata/sessions/c1/workspace/a.txt", "a");
    write(&d.0, "home/appdata/sessions/c1/uploads/u/b.txt", "b");
    write(&d.0, "home/appdata/plugins/p/skills/s/SKILL.md", "s");
    write(&d.0, "home/appdata/index.db", "db");
    write(&d.0, "home/Projects/site/index.html", "h");
    write(&d.0, "home/.ssh/id_ed25519", "k");
    Places::new(
      &home,
      &data,
      &chat.join("workspace"),
      &[chat.join("uploads"), data.join("plugins/p/skills/s")],
    )
  }

  fn pi(places: &Places, raw: &str) -> Target {
    resolve_for_pi(raw, &places.workspace, &places.home).unwrap()
  }

  /// Scenario: every spelling pi accepts (relative, `@`, `~`, absolute, file URL, Unicode space)
  /// leads to the real file, and an empty path is the working folder.
  #[test]
  fn pi_spellings_resolve_to_the_real_file() {
    let d = Tmp::new("perm-spell");
    let p = fixture(&d);
    let a = p.workspace.join("a.txt");
    let site = p.home.join("Projects/site");
    for raw in ["a.txt", "./a.txt", "@a.txt", "x/../a.txt", "~/appdata/sessions/c1/workspace/a.txt"]
    {
      assert_eq!(pi(&p, raw), Target { path: a.clone(), certain: true }, "{raw}");
    }
    assert_eq!(pi(&p, "").path, p.workspace);
    assert_eq!(pi(&p, "~").path, p.home);
    assert_eq!(pi(&p, &site.display().to_string()).path, site);
    write(&d.0, "home/My Dir/f", "");
    assert_eq!(pi(&p, "~/My\u{00A0}Dir/f").path, p.home.join("My Dir/f"));
    if cfg!(unix) {
      let url = format!("file://{}/My%20Dir/f", p.home.display());
      assert_eq!(pi(&p, &url).path, p.home.join("My Dir/f"));
    }
    assert!(resolve_for_pi("file://server/share", &p.workspace, &p.home).is_err());
    assert!(resolve_for_pi("a\0b", &p.workspace, &p.home).is_err());
  }

  /// Scenario: a file that does not exist yet keeps its name below the real parent.
  #[test]
  fn new_files_resolve_through_their_parent() {
    let d = Tmp::new("perm-new");
    let p = fixture(&d);
    assert_eq!(pi(&p, "new/deep/f.txt").path, p.workspace.join("new/deep/f.txt"));
    assert_eq!(pi(&p, "../../../f").path, p.data.join("f"));
  }

  /// Scenario: links are followed, a link to nowhere is never trusted, and `..` after a link means
  /// different folders for pi's tools and for a shell command.
  #[cfg(unix)]
  #[test]
  fn links_are_followed() {
    use std::os::unix::fs::symlink;
    let d = Tmp::new("perm-link");
    let p = fixture(&d);
    symlink(p.home.join(".ssh"), p.workspace.join("out")).unwrap();
    symlink(p.home.join("nowhere"), p.workspace.join("dangling")).unwrap();
    let key = p.home.join(".ssh/id_ed25519");
    assert_eq!(pi(&p, "out/id_ed25519").path, key);
    assert_eq!(risk(&p, &pi(&p, "out/new"), true), Some(Risk::Secrets));
    assert_eq!(risk(&p, &pi(&p, "dangling"), true), Some(Risk::Unverifiable));
    assert_eq!(pi(&p, "out/../a.txt").path, p.workspace.join("a.txt"));
    assert_eq!(resolve_for_shell("out/../a.txt", &p.workspace).path, p.home.join("a.txt"));
  }

  /// Scenario: each protected place is recognised, in any letter case, and the chat's own folders
  /// are exempt from the protection of the app data only for what they allow.
  #[test]
  fn protected_places() {
    let d = Tmp::new("perm-risk");
    let p = fixture(&d);
    let of = |raw: &str, writing: bool| risk(&p, &pi(&p, raw), writing);
    assert_eq!(of("a.txt", true), None);
    assert_eq!(of("~/Projects/site/index.html", true), None);
    assert_eq!(of("~/.ssh/id_ed25519", false), Some(Risk::Secrets));
    assert_eq!(of("~/.AWS/credentials", false), Some(Risk::Secrets));
    assert_eq!(of("~/Library/Keychains/login.keychain-db", false), Some(Risk::Secrets));
    assert_eq!(of("~/appdata/index.db", false), Some(Risk::AppData));
    assert_eq!(of("~/appdata/sessions/c2/workspace/x", false), Some(Risk::AppData));
    // Uploads and skills may be read but not changed.
    assert_eq!(of("../uploads/u/b.txt", false), None);
    assert_eq!(of("../uploads/u/b.txt", true), Some(Risk::AppData));
    assert_eq!(of("~/appdata/plugins/p/skills/s/SKILL.md", false), None);
    for env in [".env", ".ENV", "sub/.env.local", "~/Projects/site/.env.production"] {
      assert_eq!(of(env, false), Some(Risk::EnvFile), "{env}");
    }
    assert_eq!(of(".env.example", false), None);
    assert_eq!(of(".environment", false), None);
    for git in [".git/config", ".git", "~/Projects/site/.GIT/hooks/pre-commit"] {
      assert_eq!(of(git, true), Some(Risk::GitInternals), "{git}");
      assert_eq!(of(git, false), None, "{git}");
    }
    assert_eq!(of(".gitignore", true), None);
  }

  /// Scenario: searching the content of a folder asks when that would read a protected file, and
  /// third-party folders are not searched for one.
  #[test]
  fn content_searches_notice_protected_files() {
    let d = Tmp::new("perm-search");
    let p = fixture(&d);
    let site = p.home.join("Projects/site");
    assert_eq!(search_risk(&p, &site), None);
    assert_eq!(search_risk(&p, &p.workspace), None);
    write(&d.0, "home/Projects/site/node_modules/x/.env", "");
    assert_eq!(search_risk(&p, &site), None);
    write(&d.0, "home/Projects/site/api/.env", "");
    assert_eq!(search_risk(&p, &site), Some(Risk::EnvFile));
    assert_eq!(search_risk(&p, &site.join("index.html")), None);
    assert_eq!(search_risk(&p, &p.home), Some(Risk::Secrets));
  }

  /// Scenario: globs expand to the same files as in bash; hidden files, names that would become
  /// options and wildcards in a folder name are handled without guessing.
  #[test]
  fn globs_expand_like_the_shell() {
    let d = Tmp::new("perm-glob");
    let p = fixture(&d);
    for f in ["b.ts", "c.ts", ".env", "src/x.ts"] {
      write(&p.workspace, f, "");
    }
    let expand = |raw: &str| {
      expand_glob(raw, &p.workspace).map(|mut v| {
        v.sort();
        v
      })
    };
    assert_eq!(expand("*.ts").unwrap(), ["b.ts", "c.ts"]);
    assert_eq!(expand("?.t*").unwrap(), ["a.txt", "b.ts", "c.ts"]);
    assert_eq!(expand("./*.ts").unwrap(), ["./b.ts", "./c.ts"]);
    assert_eq!(expand(".e*").unwrap(), [".env"]);
    assert_eq!(expand(".*").unwrap(), [".", "..", ".env"]);
    assert_eq!(expand("src/*").unwrap(), ["src/x.ts"]);
    assert!(expand("*.none").unwrap().is_empty());
    assert!(expand("*/x.ts").is_none());
    write(&p.workspace, "-ox", "");
    assert!(expand("*").is_none());
    assert!(expand("./*").is_some());
  }

  /// Scenario: git is trusted in a normal repository and outside any, not in a folder dressed up as
  /// a bare repository.
  #[test]
  fn fake_bare_repositories_are_not_trusted() {
    let d = Tmp::new("perm-bare");
    let p = fixture(&d);
    assert!(git_is_safe(&p.workspace));
    write(&p.workspace, "HEAD", "ref: refs/heads/x");
    write(&p.workspace, "objects/x", "");
    write(&p.workspace, "refs/x", "");
    assert!(!git_is_safe(&p.workspace));
    write(&p.workspace, ".git/HEAD", "");
    assert!(git_is_safe(&p.workspace));
  }

  /// Scenario (Windows): verbatim prefixes are removed, Git Bash drive paths are converted and
  /// names Windows would rewrite are never trusted.
  #[cfg(windows)]
  #[test]
  fn windows_spellings() {
    assert_eq!(plain(PathBuf::from(r"\\?\C:\x")), PathBuf::from(r"C:\x"));
    assert_eq!(plain(PathBuf::from(r"\\?\UNC\srv\share\x")), PathBuf::from(r"\\srv\share\x"));
    let d = Tmp::new("perm-win");
    let p = fixture(&d);
    let text = p.workspace.join("a.txt").display().to_string().replace('\\', "/");
    let bash = format!("/{}{}", text[..1].to_lowercase(), &text[2..]);
    assert_eq!(resolve_for_shell(&bash, &p.workspace).path, p.workspace.join("a.txt"));
    assert!(!resolve_for_shell("/etc/passwd", &p.workspace).certain);
    for odd in [".git./config", ".env ", "a.txt:stream"] {
      assert!(!pi(&p, odd).certain, "{odd}");
    }
  }
}
