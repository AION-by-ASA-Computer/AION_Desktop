//! The project folder on disk: where it goes, what AION keeps in `.aion/`, and what the scan sees.
//!
//! Role: everything about a project that lives in the user's folder rather than in `index.db`.
//! Pure functions over a root path (no Tauri, no SQL), so they are tested with temporary folders.
//! Called by [`super::commands`] (create, relink, instructions, scan, add files, delete) and by
//! [`super::active`] (the scan before a turn) and [`super::extraction`] (the PDF text).
//!
//! Safety: the root comes from the shell (a folder the user picked in the system dialog, or the
//! default under Documents), never from the WebView; [`validate_root`] still refuses folders that
//! would hand the agent too much (a disk root, the home, the app data). Relative paths given by the
//! WebView (reveal, add files) are checked lexically and canonically by the callers.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::store::{Result, StoreError, is_safe_id};

/// AION's own folder inside the project folder. A dot folder: hidden in Finder by default, so the
/// user sees only their documents, and skipped by the scan and by the dock listing.
pub const META_DIR: &str = ".aion";
/// `{id, version}` of the project, so a folder re-linked or re-adopted keeps its identity.
const META_FILE: &str = "project.json";
/// Project instructions, as AION's `context/SOUL.md`.
const SOUL_FILE: &str = "SOUL.md";
/// Text extracted from documents: `<derived>/<hash of the relative path>/{text.md,meta.json}`.
const DERIVED_DIR: &str = "derived";
const TEXT_FILE: &str = "text.md";
const DERIVED_META: &str = "meta.json";
/// Version of `project.json`, for a future layout change.
const META_VERSION: u32 = 1;

/// Longest instructions accepted, as AION's `max_soul_chars`: they go into EVERY prompt of the
/// project, so a longer text would eat the model's context.
pub const SOUL_MAX_CHARS: usize = 12_000;
/// Scan limits: a project folder is a folder of documents, not a disk; beyond these the listing is
/// cut (and flagged) so a turn never waits on a huge tree.
pub const SCAN_MAX_FILES: usize = 2_000;
const SCAN_MAX_DEPTH: usize = 8;
/// Folders that are never documents and can be huge (dot folders, `.git` included, are skipped too).
const SKIPPED_DIRS: [&str; 3] = ["node_modules", "__pycache__", "target"];
/// Parent of the default project folders: `~/Documents/AION/<name>`.
pub const DEFAULT_PARENT: &str = "AION";
/// Longest folder name derived from a project name (well below every file system's limit).
const DIR_NAME_MAX: usize = 80;

/// `.aion/` of a project.
pub fn meta_dir(root: &Path) -> PathBuf {
  root.join(META_DIR)
}

/// `.aion/SOUL.md` of a project.
fn soul_path(root: &Path) -> PathBuf {
  meta_dir(root).join(SOUL_FILE)
}

/// Folder of the text extracted from `rel` (a path relative to the root, `/`-separated). Named by a
/// hash so any file name (accents, spaces, depth) maps to one short, safe folder.
fn derived_dir(root: &Path, rel: &str) -> PathBuf {
  let digest = Sha256::digest(rel.as_bytes());
  let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
  meta_dir(root).join(DERIVED_DIR).join(hex)
}

/// Content of `.aion/project.json`.
#[derive(Serialize, Deserialize)]
struct MetaFile {
  id: String,
  version: u32,
}

/// Id written in the folder's `.aion/project.json`, when there is a valid one.
pub fn read_project_id(root: &Path) -> Option<String> {
  let text = fs::read_to_string(meta_dir(root).join(META_FILE)).ok()?;
  let meta: MetaFile = serde_json::from_str(&text).ok()?;
  is_safe_id(&meta.id).then_some(meta.id)
}

/// Marks `root` as the folder of project `id` (creates `.aion/`).
pub fn write_project_id(root: &Path, id: &str) -> Result<()> {
  fs::create_dir_all(meta_dir(root))?;
  let json = serde_json::to_string_pretty(&MetaFile { id: id.to_string(), version: META_VERSION })?;
  crate::profiles::write_atomic(&meta_dir(root).join(META_FILE), &json)
}

/// Removes `.aion/` (instructions, extracted text, id): the end of a project. The user's files stay.
pub fn remove_meta(root: &Path) -> Result<()> {
  match fs::remove_dir_all(meta_dir(root)) {
    Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
    _ => Ok(()),
  }
}

/// The project instructions ("" when there are none).
pub fn read_soul(root: &Path) -> Result<String> {
  match fs::read_to_string(soul_path(root)) {
    Ok(text) => Ok(text),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
    Err(e) => Err(e.into()),
  }
}

/// Saves the instructions; an empty (or blank) text removes the file, like AION. Returns what is
/// stored. Error `project_soul_too_long` above [`SOUL_MAX_CHARS`].
pub fn write_soul(root: &Path, content: &str) -> Result<String> {
  if content.chars().count() > SOUL_MAX_CHARS {
    return Err(StoreError::new("project_soul_too_long", "instructions too long"));
  }
  if content.trim().is_empty() {
    match fs::remove_file(soul_path(root)) {
      Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
      _ => return Ok(String::new()),
    }
  }
  fs::create_dir_all(meta_dir(root))?;
  crate::profiles::write_atomic(&soul_path(root), content)?;
  Ok(content.to_string())
}

/// Plain-text start of the instructions for the project cards (Markdown marks dropped, one line).
pub fn soul_excerpt(soul: &str, max_chars: usize) -> Option<String> {
  let plain: String = soul
    .lines()
    .map(|l| l.trim_start_matches(['#', '>', '-', '*', ' ']).trim())
    .filter(|l| !l.is_empty())
    .collect::<Vec<_>>()
    .join(" ");
  if plain.is_empty() {
    return None;
  }
  let mut out: String = plain.chars().take(max_chars).collect();
  if plain.chars().count() > max_chars {
    out.push('…');
  }
  Some(out)
}

// ---------------------------------------------------------------------------------------------
// Where a project folder may be
// ---------------------------------------------------------------------------------------------

/// Folder name for a project called `name`: characters that some OS refuses are replaced, blanks
/// collapsed, leading / trailing dots and spaces dropped (Windows), the length capped; a name left
/// empty or reserved on Windows (`CON`, `NUL`, `COM1`...) becomes "Project".
pub fn dir_name(name: &str) -> String {
  let replaced: String = name
    .chars()
    .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '-' } else { c })
    .collect();
  let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
  let trimmed: String = collapsed.trim_matches(['.', ' ']).chars().take(DIR_NAME_MAX).collect();
  let trimmed = trimmed.trim_end_matches(['.', ' ']).to_string();
  let upper = trimmed.to_ascii_uppercase();
  let stem = upper.split('.').next().unwrap_or("");
  let reserved = matches!(stem, "CON" | "PRN" | "AUX" | "NUL")
    || ((stem.starts_with("COM") || stem.starts_with("LPT"))
      && stem.len() == 4
      && stem.as_bytes()[3].is_ascii_digit());
  if trimmed.is_empty() || reserved { "Project".to_string() } else { trimmed }
}

/// Default folder of a new project: `<documents>/AION/<name>`, or `<name> (2)`, `(3)`... when the
/// folder exists already (an existing folder is never adopted silently: that is what "Choose" is for).
pub fn default_root(documents: &Path, name: &str) -> PathBuf {
  let parent = documents.join(DEFAULT_PARENT);
  let base = dir_name(name);
  let mut candidate = parent.join(&base);
  let mut n = 2;
  while candidate.exists() {
    candidate = parent.join(format!("{base} ({n})"));
    n += 1;
  }
  candidate
}

/// Checks that `path` may be a project folder and returns its canonical form.
///
/// The folder becomes the agent's working folder, writable in Auto mode, so it must not be: a disk
/// root or the home or anything above it (the whole computer), inside the app data or containing it
/// (the other chats, the keys' metadata). `home` and `data` must be canonical. Errors:
/// `project_folder_missing` (not an existing folder), `project_folder_not_allowed`.
pub fn validate_root(path: &Path, home: &Path, data: &Path) -> Result<PathBuf> {
  let target = crate::permissions::paths::canonical(path);
  if !target.certain || !target.path.is_dir() {
    return Err(StoreError::new("project_folder_missing", "the project folder does not exist"));
  }
  let real = target.path;
  let too_wide = real.parent().is_none() || home.starts_with(&real);
  let app_data = real.starts_with(data) || data.starts_with(&real);
  if too_wide || app_data {
    return Err(StoreError::new(
      "project_folder_not_allowed",
      "this folder cannot be a project folder",
    ));
  }
  Ok(real)
}

/// Lexical check of a path relative to the project folder given by the WebView: no absolute path,
/// no `..` / `.`, no backslash, and never inside `.aion/` (AION's own files are not user files).
pub fn validate_relative(rel: &str) -> Result<PathBuf> {
  let invalid = || StoreError::new("invalid_input", "invalid path in the project folder");
  if rel.is_empty() || rel.contains('\\') || rel.contains('\0') {
    return Err(invalid());
  }
  // `Path::components` silently drops inner `.` and empty segments, so the raw segments are
  // checked too: the path must be written in its plain form.
  if rel.split('/').any(|s| s.is_empty() || s == "." || s == "..") {
    return Err(invalid());
  }
  let path = Path::new(rel);
  if !path.components().all(|c| matches!(c, Component::Normal(_))) {
    return Err(invalid());
  }
  if path.components().next().is_some_and(|c| c.as_os_str() == META_DIR) {
    return Err(invalid());
  }
  Ok(path.to_path_buf())
}

/// Copies `bytes` into the project folder as `name` (sanitized like a chat upload), choosing
/// `name (2).ext`... when the name is taken: a file of the user is never overwritten. Returns the
/// relative path written. Used by "Add files" and by drag and drop on the project page.
pub fn add_file(root: &Path, name: &str, bytes: &[u8]) -> Result<String> {
  let safe = crate::files::sanitize_file_name(name);
  let (stem, ext) = match safe.rsplit_once('.') {
    Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
    _ => (safe.clone(), String::new()),
  };
  for n in 1..=1000 {
    let candidate = if n == 1 { safe.clone() } else { format!("{stem} ({n}){ext}") };
    // `create_new` refuses an existing file or link: the check and the creation are one step.
    match fs::OpenOptions::new().write(true).create_new(true).open(root.join(&candidate)) {
      Ok(mut file) => {
        file.write_all(bytes)?;
        return Ok(candidate);
      }
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
      Err(e) => return Err(e.into()),
    }
  }
  Err(StoreError::new("invalid_input", "too many files with this name"))
}

// ---------------------------------------------------------------------------------------------
// Scan
// ---------------------------------------------------------------------------------------------

/// What a file is, for the extraction and the icons of the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
  /// Extracted to Markdown in the background ([`super::extraction`]).
  Pdf,
  /// Plain text the agent reads as is (Markdown, CSV, JSON, code...).
  Text,
  /// Word, Excel, PowerPoint...: listed, not extracted yet (MarkItDown is a later step).
  Office,
  /// Anything else (images, archives...): listed only.
  Other,
}

/// Whether the agent can read the text of a file, and where.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TextStatus {
  /// A text file: the file itself is the text.
  Direct,
  /// Extracted: `text_path` holds the Markdown.
  Ready,
  /// New or changed PDF waiting in the queue.
  Pending,
  /// PDF being extracted right now.
  Processing,
  /// Extraction failed (`error` says why); retried when the file changes.
  Failed,
  /// No text for this kind of file.
  Unsupported,
}

/// One file of the project folder (the `ProjectFile` of `ui/src/data/projects.ts`).
#[derive(Debug, Clone, Serialize)]
pub struct ProjectFile {
  /// Relative to the project folder, `/`-separated.
  pub path: String,
  pub size: u64,
  /// Last change, milliseconds since the epoch (`None` when the OS does not say).
  pub modified: Option<i64>,
  pub kind: FileKind,
  pub status: TextStatus,
  /// Extracted text, relative to the project folder (`.aion/derived/<hash>/text.md`), when ready.
  pub text_path: Option<String>,
  /// Reason of a failed extraction (`unreadable`, `no_text`, `no_runtime`, `timeout`, `failed`).
  pub error: Option<String>,
}

/// Result of [`scan`].
#[derive(Debug, Default, Serialize)]
pub struct Scan {
  pub files: Vec<ProjectFile>,
  /// The folder has more than the scan limits: the list is cut.
  pub truncated: bool,
  /// PDFs (relative paths) whose text is missing or stale and not being extracted: to queue.
  #[serde(skip)]
  pub to_extract: Vec<String>,
}

/// `meta.json` next to an extracted text: which version of the source it was made from.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct DerivedMeta {
  pub source: String,
  pub size: u64,
  pub modified: Option<i64>,
  /// `ready` or `failed`.
  pub status: String,
  #[serde(default)]
  pub error: Option<String>,
}

/// Kind of a file from its extension.
pub fn kind_of(name: &str) -> FileKind {
  let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
  match ext.as_str() {
    "pdf" => FileKind::Pdf,
    "md" | "markdown" | "txt" | "text" | "csv" | "tsv" | "json" | "jsonl" | "yaml" | "yml"
    | "xml" | "html" | "htm" | "log" | "rst" | "tex" | "ini" | "toml" | "py" | "js" | "ts"
    | "tsx" | "jsx" | "rs" | "java" | "c" | "h" | "cpp" | "cs" | "go" | "rb" | "php" | "sh"
    | "sql" | "css" | "r" => FileKind::Text,
    "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp" | "rtf" => {
      FileKind::Office
    }
    _ => FileKind::Other,
  }
}

/// Size and last change of a file, as stored in [`DerivedMeta`] to tell a stale text.
pub fn stamp(meta: &fs::Metadata) -> (u64, Option<i64>) {
  let modified = meta
    .modified()
    .ok()
    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
    .map(|d| d.as_millis() as i64);
  (meta.len(), modified)
}

/// Lists the project folder and tells, for every file, whether its text is readable.
///
/// Skips `.aion/`, every dot entry (`.git`, `.DS_Store`...), [`SKIPPED_DIRS`] and symlinks (a link
/// could lead the listing out of the folder). `busy` says whether a PDF (absolute path) is being
/// extracted right now. A full scan also deletes extracted texts whose source is gone.
pub fn scan(root: &Path, busy: &dyn Fn(&Path) -> bool) -> Result<Scan> {
  if !root.is_dir() {
    return Err(StoreError::new("project_folder_missing", "the project folder does not exist"));
  }
  let mut out = Scan::default();
  let mut live = HashSet::new();
  walk(root, root, "", 0, busy, &mut out, &mut live);
  out.files.sort_by_key(|f| f.path.to_lowercase());
  if !out.truncated {
    prune_derived(root, &live);
  }
  Ok(out)
}

/// Recursive step of [`scan`]; `prefix` is the relative path of `dir` ("" for the root), `live`
/// collects the derived folders still in use.
fn walk(
  root: &Path,
  dir: &Path,
  prefix: &str,
  depth: usize,
  busy: &dyn Fn(&Path) -> bool,
  out: &mut Scan,
  live: &mut HashSet<PathBuf>,
) {
  if depth > SCAN_MAX_DEPTH {
    out.truncated = true;
    return;
  }
  let Ok(entries) = fs::read_dir(dir) else { return };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    if name.starts_with('.') || SKIPPED_DIRS.contains(&name.as_str()) {
      continue;
    }
    let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
    if meta.file_type().is_symlink() {
      continue;
    }
    let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
    if meta.is_dir() {
      walk(root, &entry.path(), &rel, depth + 1, busy, out, live);
      continue;
    }
    if !meta.is_file() {
      continue;
    }
    if out.files.len() >= SCAN_MAX_FILES {
      out.truncated = true;
      return;
    }
    let file = describe(root, &entry.path(), rel, &meta, busy, &mut out.to_extract, live);
    out.files.push(file);
  }
}

/// Status of one file; a PDF without an up-to-date text is added to `to_extract` unless busy.
fn describe(
  root: &Path,
  abs: &Path,
  rel: String,
  meta: &fs::Metadata,
  busy: &dyn Fn(&Path) -> bool,
  to_extract: &mut Vec<String>,
  live: &mut HashSet<PathBuf>,
) -> ProjectFile {
  let kind = kind_of(&rel);
  let (size, modified) = stamp(meta);
  let mut file = ProjectFile {
    path: rel,
    size,
    modified,
    kind,
    status: TextStatus::Unsupported,
    text_path: None,
    error: None,
  };
  match kind {
    FileKind::Text => file.status = TextStatus::Direct,
    FileKind::Pdf => {
      let dir = derived_dir(root, &file.path);
      live.insert(dir.clone());
      let saved = fs::read_to_string(dir.join(DERIVED_META))
        .ok()
        .and_then(|t| serde_json::from_str::<DerivedMeta>(&t).ok())
        .filter(|m| m.source == file.path && m.size == size && m.modified == modified);
      match saved {
        Some(m) if m.status == "ready" && dir.join(TEXT_FILE).is_file() => {
          file.status = TextStatus::Ready;
          let rel_dir = dir.strip_prefix(root).unwrap_or(&dir);
          file.text_path =
            Some(format!("{}/{TEXT_FILE}", rel_dir.to_string_lossy().replace('\\', "/")));
        }
        Some(m) if m.status == "failed" => {
          file.status = TextStatus::Failed;
          file.error = m.error;
        }
        _ if busy(abs) => file.status = TextStatus::Processing,
        _ => {
          file.status = TextStatus::Pending;
          to_extract.push(file.path.clone());
        }
      }
    }
    FileKind::Office | FileKind::Other => {}
  }
  file
}

/// Deletes extracted texts whose source file is no longer in the folder (renamed or deleted).
fn prune_derived(root: &Path, live: &HashSet<PathBuf>) {
  let Ok(entries) = fs::read_dir(meta_dir(root).join(DERIVED_DIR)) else { return };
  for entry in entries.flatten() {
    if !live.contains(&entry.path()) {
      let _ = fs::remove_dir_all(entry.path());
    }
  }
}

/// Extracts the text of the PDF `rel` into its derived folder and records the outcome, so the next
/// scan reports `ready` or `failed` until the file changes. `extract` does the conversion
/// (`crate::extract::pdf_to_markdown` in the app, a stub in tests) and returns the error code.
pub fn extract_pdf(
  root: &Path,
  rel: &str,
  extract: &dyn Fn(&Path, &Path) -> std::result::Result<(), String>,
) -> Result<()> {
  let rel_path = validate_relative(rel)?;
  let src = root.join(&rel_path);
  // The stamp BEFORE converting: a file changed during the extraction is extracted again next time.
  let (size, modified) = stamp(&fs::metadata(&src)?);
  let dir = derived_dir(root, rel);
  fs::create_dir_all(&dir)?;
  let text = dir.join(TEXT_FILE);
  let outcome = extract(&src, &text);
  if outcome.is_err() {
    let _ = fs::remove_file(&text);
  }
  let meta = DerivedMeta {
    source: rel.to_string(),
    size,
    modified,
    status: if outcome.is_ok() { "ready" } else { "failed" }.into(),
    error: outcome.err(),
  };
  crate::profiles::write_atomic(&dir.join(DERIVED_META), &serde_json::to_string_pretty(&meta)?)
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Fresh temporary folder, removed when dropped.
  struct Tmp(PathBuf);
  impl Tmp {
    fn new(tag: &str) -> Self {
      let p = std::env::temp_dir().join(format!("aion-projects-disk-{}-{tag}", std::process::id()));
      let _ = fs::remove_dir_all(&p);
      fs::create_dir_all(&p).unwrap();
      // The app's own normalisation (`paths::canonical`), as `forbidden_places` applies to the home
      // and data folders: `Path::canonicalize` returns `\\?\C:\...` on Windows, which never
      // compares equal to the plain `C:\...` form `validate_root` produces.
      Tmp(crate::permissions::paths::canonical(&p).path)
    }
  }
  impl Drop for Tmp {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.0);
    }
  }

  /// Scenario: folder names drop forbidden characters and reserved names; the default location
  /// is `Documents/AION/<name>` and never reuses an existing folder.
  #[test]
  fn default_root_is_under_documents_and_unique() {
    assert_eq!(dir_name(" Gara: Roma/2026? "), "Gara- Roma-2026-");
    assert_eq!(dir_name("..."), "Project");
    assert_eq!(dir_name("con"), "Project");
    let t = Tmp::new("default");
    assert_eq!(default_root(&t.0, "Bilancio"), t.0.join("AION/Bilancio"));
    fs::create_dir_all(t.0.join("AION/Bilancio")).unwrap();
    assert_eq!(default_root(&t.0, "Bilancio"), t.0.join("AION/Bilancio (2)"));
  }

  /// Scenario: the home, a disk root and the app data are refused; a folder in the home is accepted.
  #[test]
  fn validate_root_refuses_wide_and_app_folders() {
    let t = Tmp::new("validate");
    let home = t.0.join("home");
    let data = home.join("Library/AION");
    let docs = home.join("Documents/AION/P");
    for d in [&data, &docs] {
      fs::create_dir_all(d).unwrap();
    }
    assert_eq!(validate_root(&home, &home, &data).unwrap_err().code, "project_folder_not_allowed");
    assert_eq!(
      validate_root(Path::new("/"), &home, &data).unwrap_err().code,
      "project_folder_not_allowed"
    );
    assert_eq!(validate_root(&data, &home, &data).unwrap_err().code, "project_folder_not_allowed");
    assert_eq!(
      validate_root(&home.join("Library"), &home, &data).unwrap_err().code,
      "project_folder_not_allowed"
    );
    assert_eq!(
      validate_root(&home.join("nope"), &home, &data).unwrap_err().code,
      "project_folder_missing"
    );
    assert_eq!(validate_root(&docs, &home, &data).unwrap(), docs);
  }

  /// Scenario: instructions are saved and read back, blank text removes them, over-long text is refused.
  #[test]
  fn soul_roundtrip_and_limit() {
    let t = Tmp::new("soul");
    assert_eq!(read_soul(&t.0).unwrap(), "");
    write_soul(&t.0, "# Rules\nBe brief").unwrap();
    assert_eq!(read_soul(&t.0).unwrap(), "# Rules\nBe brief");
    assert_eq!(soul_excerpt("# Rules\nBe brief", 8).unwrap(), "Rules Be…");
    write_soul(&t.0, "  ").unwrap();
    assert!(!soul_path(&t.0).exists());
    let long = "x".repeat(SOUL_MAX_CHARS + 1);
    assert_eq!(write_soul(&t.0, &long).unwrap_err().code, "project_soul_too_long");
  }

  /// Scenario: the scan lists the user's files, skips `.aion/`, dot files and `node_modules`,
  /// marks text files readable, queues a new PDF, and reports `ready` once its text is extracted
  /// until the PDF changes; the text of a deleted PDF is pruned.
  #[test]
  fn scan_skips_hidden_and_tracks_pdf_text() {
    let t = Tmp::new("scan");
    let root = &t.0;
    write_project_id(root, "p1").unwrap();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::create_dir_all(root.join("node_modules/x")).unwrap();
    fs::write(root.join("docs/a.pdf"), b"%PDF-1").unwrap();
    fs::write(root.join("notes.md"), "hi").unwrap();
    fs::write(root.join(".DS_Store"), "").unwrap();
    fs::write(root.join("node_modules/x/i.js"), "").unwrap();
    fs::write(root.join("deck.pptx"), "").unwrap();

    let first = scan(root, &|_| false).unwrap();
    let paths: Vec<_> = first.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["deck.pptx", "docs/a.pdf", "notes.md"]);
    assert_eq!(first.files[2].status, TextStatus::Direct);
    assert_eq!(first.files[0].status, TextStatus::Unsupported);
    assert_eq!(first.to_extract, ["docs/a.pdf"]);
    // While the queue works on it, the PDF is reported as processing and not queued again.
    let busy = scan(root, &|p| p.ends_with("a.pdf")).unwrap();
    assert_eq!(busy.files[1].status, TextStatus::Processing);
    assert!(busy.to_extract.is_empty());

    extract_pdf(root, "docs/a.pdf", &|_, dst| fs::write(dst, "text").map_err(|e| e.to_string()))
      .unwrap();
    let ready = scan(root, &|_| false).unwrap();
    let pdf = &ready.files[1];
    assert_eq!(pdf.status, TextStatus::Ready);
    assert_eq!(fs::read_to_string(root.join(pdf.text_path.as_ref().unwrap())).unwrap(), "text");
    assert!(ready.to_extract.is_empty());

    fs::remove_file(root.join("docs/a.pdf")).unwrap();
    scan(root, &|_| false).unwrap();
    assert_eq!(fs::read_dir(meta_dir(root).join(DERIVED_DIR)).unwrap().count(), 0);
  }

  /// Scenario: a failed extraction is reported with its reason and not retried until the file changes.
  #[test]
  fn failed_extraction_is_remembered() {
    let t = Tmp::new("failed");
    fs::write(t.0.join("scan.pdf"), b"%PDF").unwrap();
    extract_pdf(&t.0, "scan.pdf", &|_, _| Err("no_text".into())).unwrap();
    let s = scan(&t.0, &|_| false).unwrap();
    assert_eq!(s.files[0].status, TextStatus::Failed);
    assert_eq!(s.files[0].error.as_deref(), Some("no_text"));
    assert!(s.to_extract.is_empty());
  }

  /// Scenario: added files never overwrite the user's files, and WebView paths into `.aion/` or
  /// outside the folder are refused.
  #[test]
  fn add_file_dedupes_and_relative_paths_are_checked() {
    let t = Tmp::new("add");
    assert_eq!(add_file(&t.0, "report.pdf", b"1").unwrap(), "report.pdf");
    assert_eq!(add_file(&t.0, "report.pdf", b"2").unwrap(), "report (2).pdf");
    assert_eq!(fs::read(t.0.join("report.pdf")).unwrap(), b"1");
    for bad in ["", "../x", "/etc/passwd", ".aion/SOUL.md", "a/./b", "a\\b"] {
      assert!(validate_relative(bad).is_err(), "{bad:?}");
    }
    assert!(validate_relative("docs/a.pdf").is_ok());
  }

  /// Scenario: the project id survives in the folder and `remove_meta` leaves the user's files.
  #[test]
  fn meta_identifies_the_folder_and_removal_keeps_user_files() {
    let t = Tmp::new("meta");
    assert_eq!(read_project_id(&t.0), None);
    write_project_id(&t.0, "abc-1").unwrap();
    assert_eq!(read_project_id(&t.0).as_deref(), Some("abc-1"));
    fs::write(t.0.join("mine.txt"), "keep").unwrap();
    remove_meta(&t.0).unwrap();
    assert!(!meta_dir(&t.0).exists());
    assert!(t.0.join("mine.txt").is_file());
  }
}
