//! Chat files on disk (Phase 6, T2): uploads, listings, reads and orphan cleanup.
//!
//! Every ROOT chat owns a folder `<app data>/sessions/<session_dir>/` (layout in [`crate::layout`],
//! the only module that knows the paths): user uploads live under `uploads/<uuid>/<name>`, files
//! written by the agent under `workspace/` (pi's cwd), and pi's own JSONL contexts under `.pi/`.
//! Branches share the folder of their root chat, which is why the folder name comes from
//! `conversations.session_dir` in the SQLite index and not from the conversation id.
//!
//! The UI reaches this module through the `files_*` Tauri commands (adapter: `ui/src/data/files.ts`
//! port) and shows previews through the asset protocol. Listed paths are relative to the chat
//! folder and carry their top-level prefix (`uploads/...`, `workspace/...`), which is what the
//! dock uses to classify files into Output/Script/Uploads.
//!
//! Security model: the conversation id and the relative paths come from the WebView, i.e. from
//! untrusted input. Every access therefore goes through [`validate_relative`] (lexical check) and
//! [`layout::resolve_inside`] (canonicalize + prefix check, which also defeats symlinks that point
//! out of the chat folder). Only `uploads/` and `workspace/` are readable: `.pi/` (pi's model
//! context) is never exposed. See the tests at the bottom for the covered attacks.
//!
//! Project chats (`conversations.project_id`, see `crate::projects`) work in the project folder
//! chosen by the user instead of `workspace/`: for them the `workspace/...` paths of the listing
//! and of the reads are served from that folder (dot-entries such as `.aion/` are not listed),
//! while uploads stay in the chat folder like for every other chat.

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{
  AppHandle, Manager, State,
  ipc::{InvokeBody, Request, Response},
};

use crate::layout::{self, UPLOADS_DIR, WORKSPACE_DIR};
use crate::store::{IndexState, Result, StoreError, is_safe_id};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Folders without a conversation younger than this are kept: an upload may happen in a chat that
/// has not sent its first message yet (so the index has no row for it).
const ORPHAN_GRACE: Duration = Duration::from_secs(24 * 60 * 60);
/// Longest file name (in bytes) kept after sanitizing; most file systems cap names at 255 bytes.
const MAX_NAME_BYTES: usize = 200;
/// Hard limit on directory depth while listing, so a pathological tree cannot stall the UI.
const MAX_LIST_DEPTH: usize = 12;

/// Reference to a stored upload; same shape as `AttachmentRef` in `ui/src/domain/entities.ts`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AttachmentRef {
  pub relative_path: String,
  pub original_name: String,
  pub mime: String,
  /// Markdown text extracted from a PDF or Office upload (`uploads/<uuid>/<name>.md`): what the
  /// agent reads instead of the binary. Absent for every other file, and when it could not be read.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub text_path: Option<String>,
  /// Why such a document has no `text_path` (`unreadable`, `no_text`, `no_runtime`, `timeout`), for the UI.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub text_error: Option<String>,
}

/// One listed file; same shape as `SessionFileRow` in `ui/src/domain/entities.ts`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SessionFileRow {
  pub relative_path: String,
  pub name: String,
  pub mime: String,
  pub size_bytes: u64,
  /// Last modification time (ms since the Unix epoch), when the OS reports one. The chat uses it to
  /// attach a file to the turn that produced it (files made by scripts have no tool call naming
  /// them), see `ui/src/chat/lib/turn-output-files.ts`.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub modified_ms: Option<u64>,
}

/// Paths the UI needs to build asset-protocol URLs (`convertFileSrc`).
#[derive(Debug, Clone, Serialize)]
pub struct AppPaths {
  /// The app data folder (parent of `sessions/`, `index.db`, ...).
  pub data_dir: String,
}

fn invalid(message: &str) -> StoreError {
  StoreError::new("invalid_input", message)
}

// ---------------------------------------------------------------------------------------------
// Path safety
// ---------------------------------------------------------------------------------------------

/// Lexical check of a path relative to the chat folder: non-empty, no NUL or backslash, and made
/// only of normal components (so no `/abs`, no `C:\`, no `..`, no `.`). Returns it normalised
/// (separators `/`, no duplicate slashes). This is the first layer; [`resolve_inside`] is the second.
pub fn validate_relative(relative: &str) -> Result<PathBuf> {
  if relative.is_empty() || relative.contains('\0') || relative.contains('\\') {
    return Err(invalid("invalid relative path"));
  }
  // `components()` silently drops interior `.` segments, so refuse them on the raw string first.
  if relative.split('/').any(|seg| seg == "." || seg == "..") {
    return Err(invalid("invalid relative path"));
  }
  let mut out = PathBuf::new();
  for component in Path::new(relative).components() {
    match component {
      Component::Normal(part) => out.push(part),
      // RootDir, Prefix, ParentDir, CurDir: anything but a plain name is refused.
      _ => return Err(invalid("invalid relative path")),
    }
  }
  if out.as_os_str().is_empty() {
    return Err(invalid("invalid relative path"));
  }
  Ok(out)
}

/// Makes an upload file name safe for every OS: keeps only the last path segment, replaces control
/// and reserved characters, strips leading/trailing dots and spaces (Windows) and caps the length.
pub fn sanitize_file_name(name: &str) -> String {
  let last = name.rsplit(['/', '\\']).next().unwrap_or("");
  let cleaned: String =
    last.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
  let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
  // Truncate on a char boundary so the result stays valid UTF-8.
  let mut end = trimmed.len().min(MAX_NAME_BYTES);
  while !trimmed.is_char_boundary(end) {
    end -= 1;
  }
  let short = &trimmed[..end];
  if short.is_empty() { "file".to_string() } else { short.to_string() }
}

/// Project folder of a conversation (canonical root of its project), or `None` for a classic chat
/// and for a chat with no row yet. Its `workspace/...` files are served from there.
fn lookup_project_root(index: &IndexState, conversation_id: &str) -> Result<Option<PathBuf>> {
  index.with(|conn| crate::projects::store::root_of_conversation(conn, conversation_id))
}

/// Reads `session_dir` of a conversation from the index.
///
/// A chat that has no row yet (an upload before the first message) uses its own id, which is what
/// a root chat gets as `session_dir` when `ensure` creates it later.
fn lookup_session_dir(index: &IndexState, conversation_id: &str) -> Result<String> {
  if !is_safe_id(conversation_id) {
    return Err(StoreError::new("invalid_id", "invalid conversation id"));
  }
  index.with(|conn| {
    let dir: Option<String> = conn
      .query_row("SELECT session_dir FROM conversations WHERE id = ?1", [conversation_id], |r| {
        r.get(0)
      })
      .map(Some)
      .or_else(|e| if e == rusqlite::Error::QueryReturnedNoRows { Ok(None) } else { Err(e) })?;
    Ok(dir.unwrap_or_else(|| conversation_id.to_string()))
  })
}

// ---------------------------------------------------------------------------------------------
// Core operations (pure over the app data folder, so tests need no Tauri runtime)
// ---------------------------------------------------------------------------------------------

/// Stores `bytes` as `uploads/<upload_id>/<sanitized name>` in the chat folder.
///
/// The upload id is validated like any id (it becomes a folder name). `create_new` refuses to
/// overwrite or follow an existing file/symlink at the destination.
fn store_upload(
  data: &Path,
  session_dir: &str,
  upload_id: &str,
  name: &str,
  mime: &str,
  bytes: &[u8],
) -> Result<AttachmentRef> {
  if !is_safe_id(upload_id) {
    return Err(StoreError::new("invalid_id", "invalid upload id"));
  }
  let root = layout::session_root(data, session_dir)?;
  let safe_name = sanitize_file_name(name);
  // Create level by level and verify each one BEFORE creating the next: `uploads` may be a
  // symlink pointing out, and creating `uploads/<id>` through it would already write outside.
  let uploads = layout::uploads_dir(data, session_dir)?;
  fs::create_dir_all(&uploads)?;
  let real_uploads = layout::resolve_inside(&root, &uploads)?;
  let target_dir = real_uploads.join(upload_id);
  fs::create_dir_all(&target_dir)?;
  let real_dir = layout::resolve_inside(&root, &target_dir)?;
  let mut file =
    fs::OpenOptions::new().write(true).create_new(true).open(real_dir.join(&safe_name))?;
  file.write_all(bytes)?;
  Ok(AttachmentRef {
    relative_path: format!("{UPLOADS_DIR}/{upload_id}/{safe_name}"),
    original_name: name.to_string(),
    mime: mime.to_string(),
    text_path: None,
    text_error: None,
  })
}

/// Adds the extracted-text sidecar to the reference of a stored document. Never fails the upload: a
/// document that cannot be converted is kept and the reason travels in `text_error`.
fn attach_text(
  extractor: &crate::extract::Extractor,
  app: &AppHandle,
  data: &Path,
  session_dir: &str,
  mut r: AttachmentRef,
) -> AttachmentRef {
  let Ok(root) = layout::session_root(data, session_dir) else { return r };
  let src = root.join(&r.relative_path);
  let rel_md = format!("{}.md", r.relative_path);
  let work = app.path().app_data_dir().map(|d| d.join("extract"));
  let Ok(work) = work else { return r };
  // The uv shipped inside the app (release builds); debug builds fall back to the system uv.
  let bundled_uv = app.path().resource_dir().ok().and_then(|d| crate::extract::bundled_uv(&d));
  let dst = root.join(&rel_md);
  match crate::extract::to_markdown(extractor, &work, bundled_uv, &src, &dst) {
    Ok(()) => r.text_path = Some(rel_md),
    Err(e) => {
      // No file name: it is user content (and may identify a person or a case); the error kind is enough.
      log::warn!("document text extraction failed: {e:?}");
      r.text_error = Some(e.code().into());
    }
  }
  r
}

/// Reads a file of the chat after validating and resolving its relative path.
///
/// Only paths under `uploads/` or `workspace/` are readable: anything else (notably `.pi/`, which
/// holds pi's model context) is refused, as is a link whose target leaves that sub-folder.
/// Shorthand for a classic chat, used by the tests (the commands go through [`read_file_in`]).
#[cfg(test)]
fn read_file(data: &Path, session_dir: &str, relative: &str) -> Result<Vec<u8>> {
  read_file_in(data, session_dir, relative, None)
}

/// [`read_file`] for a chat whose workspace may be a project folder: with `project_root`, a
/// `workspace/<rest>` path is read from `<project_root>/<rest>`, after the same lexical check and
/// a canonical containment check (a link in the user's folder cannot lead the read elsewhere).
fn read_file_in(
  data: &Path,
  session_dir: &str,
  relative: &str,
  project_root: Option<&Path>,
) -> Result<Vec<u8>> {
  Ok(fs::read(resolve_file_in(data, session_dir, relative, project_root)?)?)
}

/// Resolves a chat-relative path to the real (canonical) file on disk, with every check of
/// [`read_file_in`]: allow-listed area, no `..`, links cannot escape the area or the project.
/// Shared by the read command and [`files_open_external`], so both enforce the same boundary.
fn resolve_file_in(
  data: &Path,
  session_dir: &str,
  relative: &str,
  project_root: Option<&Path>,
) -> Result<PathBuf> {
  let root = layout::session_root(data, session_dir)?;
  let rel = validate_relative(relative)?;
  if let Some(project) = project_root
    && let Ok(rest) = rel.strip_prefix(WORKSPACE_DIR)
  {
    if rest.as_os_str().is_empty() {
      return Err(invalid("not a file"));
    }
    let real = layout::resolve_inside(project, &project.join(rest))?;
    if !real.is_file() {
      return Err(StoreError::new("not_found", "not a file"));
    }
    return Ok(real);
  }
  // First component decides the area; allow-list instead of a deny-list so new folders stay private.
  let area = match rel.components().next() {
    Some(Component::Normal(first)) if first == UPLOADS_DIR || first == WORKSPACE_DIR => {
      first.to_owned()
    }
    _ => return Err(invalid("path outside uploads/ and workspace/")),
  };
  let real = layout::resolve_inside(&root, &root.join(&rel))?;
  // The area folder itself may be a symlink to elsewhere in the chat folder (e.g. `workspace` ->
  // `.pi`): require the resolved file to sit below the canonical area folder under the real root.
  let real_area = root
    .canonicalize()
    .map_err(|_| StoreError::new("not_found", "chat folder not found"))?
    .join(&area);
  if !real.starts_with(&real_area) {
    return Err(invalid("path outside uploads/ and workspace/"));
  }
  if !real.is_file() {
    return Err(StoreError::new("not_found", "not a file"));
  }
  Ok(real)
}

/// Extensions the "open with system app" action accepts: documents and images only.
///
/// Security: files in `workspace/` are written by the agent (and so by whatever content steered
/// it), and the OS "open" on a `.command`, `.sh`, `.exe`, `.bat`, `.app`, `.html`, `.lnk`, … would
/// *run* it. An allow-list (not a deny-list) keeps any new executable type closed by default.
const OPEN_EXTERNAL_EXT: &[&str] = &[
  "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "heic", "tif", "tiff", "docx", "doc",
  "odt", "rtf", "pptx", "ppt", "odp", "xlsx", "xls", "xlsm", "ods", "csv", "tsv", "txt", "md",
];

/// True when [`files_open_external`] may hand `path` to the OS (see [`OPEN_EXTERNAL_EXT`]).
fn can_open_external(path: &Path) -> bool {
  path
    .extension()
    .and_then(|e| e.to_str())
    .is_some_and(|e| OPEN_EXTERNAL_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

/// "Apri": opens `path` with its default app, or shows it selected in Finder / File Explorer when it
/// cannot be opened (a type outside [`OPEN_EXTERNAL_EXT`], or the OS has no app for it). `path` must
/// already be authorised and canonical. Used by [`files_open_external`] and `documents_open`.
pub(crate) fn open_or_reveal(app: &AppHandle, path: &Path) -> Result<()> {
  let opener = app.opener();
  // `canonicalize` gives `\\?\` paths on Windows, which the shell's "open" does not always accept.
  open_or_reveal_with(
    &crate::permissions::paths::plain(path.to_path_buf()),
    |p| opener.open_path(p.to_string_lossy(), None::<&str>).map_err(|e| e.to_string()),
    |p| opener.reveal_item_in_dir(p).map_err(|e| e.to_string()),
  )
}

/// The decision of [`open_or_reveal`], with the two OS actions injected so it can be tested.
fn open_or_reveal_with(
  path: &Path,
  open: impl FnOnce(&Path) -> std::result::Result<(), String>,
  reveal: impl FnOnce(&Path) -> std::result::Result<(), String>,
) -> Result<()> {
  // A type outside the allow-list is never handed to "open" (it could run), only shown.
  if can_open_external(path) && open(path).is_ok() {
    return Ok(());
  }
  reveal(path).map_err(|e| StoreError::new("internal", e))
}

// ---------------------------------------------------------------------------------------------
// Paths written in chat text
// ---------------------------------------------------------------------------------------------

/// Longest text examined for one path (bytes): bounds the number of `stat` calls a message can cause.
const MAX_PATH_TEXT: usize = 1024;
/// Most candidates answered in one call.
const MAX_CANDIDATES: usize = 64;

/// The file system path `text` stands for, or `None` when it is not one the chat may link: only
/// absolute paths and `~/...`, never the bare root.
///
/// Security: the text comes from a message, i.e. from the model. UNC paths (`\\host\share`) are
/// refused because merely checking that they exist would contact that host (and on Windows send it
/// the user's NTLM hash) just by drawing the message.
fn local_path(text: &str, home: &Path) -> Option<PathBuf> {
  if text.len() > MAX_PATH_TEXT || text.contains('\0') {
    return None;
  }
  if text.starts_with(r"\\") || text.starts_with("//") {
    return None;
  }
  let path = match text.strip_prefix("~/").or_else(|| text.strip_prefix(r"~\")) {
    Some(rest) => home.join(rest),
    None => PathBuf::from(text),
  };
  // A path with no name component is the root (`/`, `C:\`): not worth a link.
  let named = path.components().any(|c| matches!(c, Component::Normal(_)));
  (path.is_absolute() && named).then_some(path)
}

/// True where a path written inside a sentence may stop, i.e. before `next`.
fn can_end_before(next: char) -> bool {
  next.is_whitespace() || ".,;:!?)]}\"'\u{bb}\u{201d}".contains(next)
}

/// The longest prefix of `text` that is an existing file or folder.
///
/// Why prefixes: file names may contain spaces, so where a path ends inside a sentence cannot be
/// told from the text alone, only by asking the disk. A prefix never stops in the middle of a name
/// or right before a `/`, so a missing file does not turn into a link to its parent folder.
///
/// Windows ignores dots and spaces at the end of a name, so there `report.txt.` "exists" whenever
/// `report.txt` does: such prefixes are skipped, or the full stop of a sentence would join the link.
fn longest_existing(text: &str, home: &Path) -> Option<String> {
  let mut limit = text.len().min(MAX_PATH_TEXT);
  while !text.is_char_boundary(limit) {
    limit -= 1;
  }
  let ends = text
    .char_indices()
    .filter(|&(i, c)| i <= limit && can_end_before(c))
    .map(|(i, _)| i)
    .chain((text.len() == limit).then_some(limit));
  // Longest first.
  let mut ends: Vec<usize> = ends.collect();
  ends.reverse();
  ends
    .into_iter()
    .map(|end| &text[..end])
    .filter(|prefix| !(cfg!(windows) && prefix.ends_with(['.', ' '])))
    .find(|prefix| local_path(prefix, home).is_some_and(|p| p.exists()))
    .map(str::to_string)
}

fn home_dir(app: &AppHandle) -> Result<PathBuf> {
  app.path().home_dir().map_err(|e| StoreError::new("internal", e.to_string()))
}

/// For each text starting like a path, the part of it that exists on disk (see [`longest_existing`]).
/// Called by the chat to decide what to draw as a link. Reads file metadata only.
#[tauri::command]
pub async fn local_paths_resolve(
  app: AppHandle,
  candidates: Vec<String>,
) -> Result<Vec<Option<String>>> {
  let home = home_dir(&app)?;
  Ok(candidates.iter().take(MAX_CANDIDATES).map(|c| longest_existing(c, &home)).collect())
}

/// A click on a path in the chat: shows it selected in Finder / File Explorer.
///
/// Unlike `files_read` it is not limited to the chat folder: it only *shows* the item, it never
/// opens, runs or reads it. Errors: `invalid_input` (not a linkable path), `not_found`.
#[tauri::command]
pub async fn local_path_reveal(app: AppHandle, path: String) -> Result<()> {
  let target =
    local_path(&path, &home_dir(&app)?).ok_or_else(|| invalid("not an absolute path"))?;
  if !target.exists() {
    return Err(StoreError::new("not_found", "no such file or folder"));
  }
  app.opener().reveal_item_in_dir(target).map_err(|e| StoreError::new("internal", e.to_string()))
}

/// Lists the files of the chat for `subdir`: `uploads` = the upload tree, `workspace` = the agent's
/// files (hidden entries skipped), empty = both. Unknown values give an empty list.
///
/// Returned paths are relative to the chat folder and keep the `uploads/` / `workspace/` prefix.
/// Shorthand for a classic chat, used by the tests (the commands go through [`list_files_in`]).
#[cfg(test)]
fn list_files(data: &Path, session_dir: &str, subdir: &str) -> Result<Vec<SessionFileRow>> {
  list_files_in(data, session_dir, subdir, None)
}

/// [`list_files`] for a chat whose workspace may be a project folder (`project_root`): its files
/// are listed under the same `workspace/` prefix, so the dock needs no special case.
fn list_files_in(
  data: &Path,
  session_dir: &str,
  subdir: &str,
  project_root: Option<&Path>,
) -> Result<Vec<SessionFileRow>> {
  let uploads = layout::uploads_dir(data, session_dir)?;
  let workspace = match project_root {
    Some(root) => root.to_path_buf(),
    None => layout::workspace_dir(data, session_dir)?,
  };
  let want = subdir.trim_matches('/');
  let mut rows = Vec::new();
  if matches!(want, "uploads" | "") {
    walk(&uploads, UPLOADS_DIR, false, 0, &mut rows);
  }
  if matches!(want, "workspace" | "") {
    walk(&workspace, WORKSPACE_DIR, true, 0, &mut rows);
  }
  rows.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
  Ok(rows)
}

/// Recursive directory walk collecting regular files; `prefix` is the relative path of `dir`.
///
/// Symlinks are skipped entirely (never followed, never listed) so a link cannot leak the name or
/// size of a file outside the chat folder; this includes the starting folder itself. `hide_dots`
/// skips dot-entries (agent scratch files such as `.cache`).
fn walk(dir: &Path, prefix: &str, hide_dots: bool, depth: usize, rows: &mut Vec<SessionFileRow>) {
  if depth > MAX_LIST_DEPTH {
    return;
  }
  // A start folder that is itself a link must not be followed.
  if depth == 0 && fs::symlink_metadata(dir).map_or(true, |m| m.file_type().is_symlink()) {
    return;
  }
  let Ok(entries) = fs::read_dir(dir) else { return };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
    if meta.file_type().is_symlink() || (hide_dots && name.starts_with('.')) {
      continue;
    }
    let rel = format!("{prefix}/{name}");
    if meta.is_dir() {
      walk(&entry.path(), &rel, hide_dots, depth + 1, rows);
    } else if meta.is_file() {
      rows.push(SessionFileRow {
        mime: guess_mime(&name),
        name,
        relative_path: rel,
        size_bytes: meta.len(),
        modified_ms: meta
          .modified()
          .ok()
          .and_then(|m| m.duration_since(SystemTime::UNIX_EPOCH).ok())
          .and_then(|d| u64::try_from(d.as_millis()).ok()),
      });
    }
  }
}

/// MIME type from the extension, for files the agent wrote (uploads keep the browser-reported
/// type only in the `AttachmentRef`). Small table: the dock only needs to tell text/PDF/images.
fn guess_mime(name: &str) -> String {
  let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
  match ext.as_str() {
    "txt" | "log" => "text/plain",
    "md" | "markdown" => "text/markdown",
    "csv" => "text/csv",
    "json" => "application/json",
    "html" | "htm" => "text/html",
    "pdf" => "application/pdf",
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "gif" => "image/gif",
    "webp" => "image/webp",
    "svg" => "image/svg+xml",
    _ => "application/octet-stream",
  }
  .to_string()
}

/// Removes folders under `sessions_root` that have no conversation and are older than `grace`.
///
/// Why: uploads can land in a chat that is never sent. The reserved folder `_pi` and non-id
/// names are never touched.
/// Returns the removed folder names. `has_conversation` answers from the index.
fn cleanup_orphans(
  sessions_root: &Path,
  grace: Duration,
  has_conversation: impl Fn(&str) -> bool,
) -> Vec<String> {
  let mut removed = Vec::new();
  let Ok(entries) = fs::read_dir(sessions_root) else { return removed };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
    // Only real directories with safe names; never follow a symlink into somewhere else.
    if !meta.is_dir() || layout::is_reserved(&name) || !is_safe_id(&name) || has_conversation(&name)
    {
      continue;
    }
    let old = meta
      .modified()
      .ok()
      .and_then(|m| SystemTime::now().duration_since(m).ok())
      .is_some_and(|age| age >= grace);
    if old && fs::remove_dir_all(entry.path()).is_ok() {
      removed.push(name);
    }
  }
  removed
}

/// Startup cleanup: called once from `setup` after the index is open. Failures are only logged.
pub fn cleanup_at_startup(data_dir: &Path, index: &IndexState) {
  let removed = cleanup_orphans(&layout::sessions_root(data_dir), ORPHAN_GRACE, |dir| {
    // On index errors answer "has a conversation" so nothing is deleted by mistake.
    index
      .with(|conn| {
        let n: i64 = conn.query_row(
          "SELECT count(*) FROM conversations WHERE session_dir = ?1 OR id = ?1",
          [dir],
          |r| r.get(0),
        )?;
        Ok(n > 0)
      })
      .unwrap_or(true)
  });
  if !removed.is_empty() {
    log::info!("removed {} orphan chat folder(s): {}", removed.len(), removed.join(", "));
  }
}

/// One-off removal of the pre-`sessions/<dir>` layout, run right after the index was reset by
/// migration v2 (see `IndexState::legacy_layout_reset`). The reset dropped every conversation row,
/// so what the old layout left on disk can never be reached again:
///
/// - `<data>/files/`: the old uploads/agent files (a symlink there is unlinked, never followed);
/// - flat `<data>/sessions/<id>.jsonl`: the old pi contexts. Only REGULAR `.jsonl` files directly
///   in `sessions/` go: the chat folders, `_pi` and any symlink are never touched.
///
/// Nothing outside `data_dir` is ever deleted. Failures are only logged (the files are harmless
/// leftovers). Known small window: a crash between the migration and this cleanup leaves the old
/// files for good, because the next start no longer sees a migration; they only cost disk space.
pub fn remove_legacy_layout(data_dir: &Path) {
  let old_files = data_dir.join("files");
  match fs::symlink_metadata(&old_files) {
    Ok(meta) if meta.file_type().is_symlink() => {
      if let Err(e) = fs::remove_file(&old_files) {
        log::warn!("cannot unlink legacy {}: {e}", old_files.display());
      }
    }
    Ok(meta) if meta.is_dir() => {
      if let Err(e) = fs::remove_dir_all(&old_files) {
        log::warn!("cannot remove legacy {}: {e}", old_files.display());
      }
    }
    _ => {}
  }

  let Ok(entries) = fs::read_dir(layout::sessions_root(data_dir)) else { return };
  for entry in entries.flatten() {
    let path = entry.path();
    let is_legacy_context = path.extension().is_some_and(|e| e == "jsonl")
      && fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_file());
    if is_legacy_context && let Err(e) = fs::remove_file(&path) {
      log::warn!("cannot remove legacy context {}: {e}", path.display());
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------------------------

/// The app data folder; chat folders are created on demand by the operations that need them.
pub(crate) fn data_dir(app: &AppHandle) -> Result<PathBuf> {
  app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))
}

/// Decodes `%XX` escapes of a header value (the UI percent-encodes names because HTTP headers
/// are ASCII-only). Invalid escapes are kept as they are.
pub(crate) fn percent_decode(value: &str) -> String {
  let bytes = value.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    let hex = if bytes[i] == b'%' && i + 2 < bytes.len() {
      std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok())
    } else {
      None
    };
    match hex {
      Some(b) => {
        out.push(b);
        i += 3;
      }
      None => {
        out.push(bytes[i]);
        i += 1;
      }
    }
  }
  String::from_utf8_lossy(&out).into_owned()
}

/// Reads a header as text, or "" when missing.
pub(crate) fn header(request: &Request<'_>, key: &str) -> String {
  request.headers().get(key).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

/// Uploads one file to the chat. Body = raw bytes. Headers: `x-conversation-id`,
/// `x-file-name` (percent-encoded), `x-file-mime`, optional `x-upload-id` (the composer's item id,
/// so the path matches `toTurnAttachments`; a UUID is generated when absent).
#[tauri::command]
pub async fn files_upload(
  app: AppHandle,
  index: State<'_, IndexState>,
  request: Request<'_>,
) -> Result<AttachmentRef> {
  let InvokeBody::Raw(bytes) = request.body() else {
    return Err(invalid("upload body must be raw bytes"));
  };
  let conversation_id = header(&request, "x-conversation-id");
  let name = percent_decode(&header(&request, "x-file-name"));
  let mime = header(&request, "x-file-mime");
  let upload_id = Some(header(&request, "x-upload-id"))
    .filter(|s| !s.is_empty())
    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
  let session_dir = lookup_session_dir(&index, &conversation_id)?;
  let mime = if mime.is_empty() { guess_mime(&name) } else { mime };
  let data = data_dir(&app)?;
  let stored = store_upload(&data, &session_dir, &upload_id, &name, &mime, bytes)?;
  // By the stored name: it is the one the script sees, and it reads the format from the extension.
  let Some(extractor) = crate::extract::extractor_for(&stored.relative_path, &mime) else {
    return Ok(stored);
  };
  // Extraction spawns a process and can take seconds: keep it off the async executor.
  let fallback = stored.clone();
  Ok(
    tauri::async_runtime::spawn_blocking(move || {
      attach_text(extractor, &app, &data, &session_dir, stored)
    })
    .await
    .unwrap_or(fallback),
  )
}

/// Lists files of a chat: `uploads`, `workspace` or empty (both). See [`list_files`].
#[tauri::command]
pub async fn files_list(
  app: AppHandle,
  index: State<'_, IndexState>,
  conversation_id: String,
  subdir: Option<String>,
) -> Result<Vec<SessionFileRow>> {
  let session_dir = lookup_session_dir(&index, &conversation_id)?;
  let project = lookup_project_root(&index, &conversation_id)?;
  list_files_in(&data_dir(&app)?, &session_dir, subdir.as_deref().unwrap_or(""), project.as_deref())
}

/// Returns the bytes of one file of the chat (binary IPC response, no JSON/base64 overhead).
#[tauri::command]
pub async fn files_read(
  app: AppHandle,
  index: State<'_, IndexState>,
  conversation_id: String,
  relative_path: String,
) -> Result<Response> {
  let session_dir = lookup_session_dir(&index, &conversation_id)?;
  let project = lookup_project_root(&index, &conversation_id)?;
  Ok(Response::new(read_file_in(
    &data_dir(&app)?,
    &session_dir,
    &relative_path,
    project.as_deref(),
  )?))
}

/// "Apri" (file card of the chat, dock file preview): hands one file of the chat to the OS default
/// application (Word, Preview, Excel, …), so a file shown read-only can be edited.
///
/// The path goes through [`resolve_file_in`] (same boundary as `files_read`). Only document and
/// image extensions are opened ([`OPEN_EXTERNAL_EXT`]), checked on the *resolved* file, so a
/// `report.pdf` link to a script is not run; anything else is only shown in its folder
/// ([`open_or_reveal`]).
#[tauri::command]
pub async fn files_open_external(
  app: AppHandle,
  index: State<'_, IndexState>,
  conversation_id: String,
  relative_path: String,
) -> Result<()> {
  let session_dir = lookup_session_dir(&index, &conversation_id)?;
  let project = lookup_project_root(&index, &conversation_id)?;
  let real = resolve_file_in(&data_dir(&app)?, &session_dir, &relative_path, project.as_deref())?;
  open_or_reveal(&app, &real)
}

/// "Scarica" in the dock (file preview header, artifacts panel rows): asks where to save a copy of
/// one file of the chat and copies it there.
///
/// Why a command: the WebView (WKWebView on macOS, WebView2 on Windows) ignores `<a download>` on
/// asset-protocol and blob URLs, so a plain download link does nothing in the desktop app.
/// The source goes through [`resolve_file_in`] (same boundary as `files_read`), so the WebView can
/// only copy files of this chat out, never pick an arbitrary file of the computer.
///
/// Returns the path chosen, or `None` when the user closed the dialog. Errors: `not_found`,
/// `invalid_input` (path outside the chat area), `save_failed` (copy failed, e.g. no permission).
#[tauri::command]
pub async fn files_save_copy(
  app: AppHandle,
  index: State<'_, IndexState>,
  conversation_id: String,
  relative_path: String,
) -> Result<Option<String>> {
  let session_dir = lookup_session_dir(&index, &conversation_id)?;
  let project = lookup_project_root(&index, &conversation_id)?;
  let source = resolve_file_in(&data_dir(&app)?, &session_dir, &relative_path, project.as_deref())?;
  // Suggest the name shown in the chat (the requested path), not the target of a link.
  let name = Path::new(&relative_path)
    .file_name()
    .map(|n| n.to_string_lossy().into_owned())
    .unwrap_or_default();
  let Some(target) = pick_save_path(&app, name).await? else { return Ok(None) };
  // Saving over the source itself: nothing to copy (fs::copy would truncate it first).
  if fs::canonicalize(&target).ok().as_deref() != Some(source.as_path()) {
    fs::copy(&source, &target).map_err(|e| StoreError::new("save_failed", e.to_string()))?;
  }
  Ok(Some(target.display().to_string()))
}

/// Asks where to save a file called `name`, starting from the Downloads folder.
/// `None` when the user closed the dialog. Shared by the "save" commands of this module.
async fn pick_save_path(app: &AppHandle, name: String) -> Result<Option<PathBuf>> {
  let handle = app.clone();
  // The dialog blocks its thread until the user answers: run it off the async runtime, modal over AION.
  let picked = tauri::async_runtime::spawn_blocking(move || {
    let mut dialog = handle.dialog().file().set_file_name(name);
    if let Ok(dir) = handle.path().download_dir() {
      dialog = dialog.set_directory(dir);
    }
    if let Some(window) = handle.get_webview_window("main") {
      dialog = dialog.set_parent(&window);
    }
    dialog.blocking_save_file()
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?;
  picked
    .map(|p| p.into_path().map_err(|e| StoreError::new("invalid_input", e.to_string())))
    .transpose()
}

/// Name offered for a PDF made by the UI: made safe for every file system, and always `.pdf`.
fn pdf_save_name(name: &str) -> String {
  let safe = sanitize_file_name(name);
  if safe.to_ascii_lowercase().ends_with(".pdf") { safe } else { format!("{safe}.pdf") }
}

/// Saves a PDF made by the UI (a chat exported from the sidebar menu) where the user picks.
///
/// Body = raw bytes; header `x-file-name` (percent-encoded) = suggested name. The document is built in
/// the WebView (`ui/src/chat-export/`), which cannot save it by itself (see [`files_save_copy`]).
/// Security: the bytes come from the WebView, so only a PDF is accepted, and only the path the user
/// chose in the native dialog is written.
///
/// Returns the path chosen, or `None` when the user closed the dialog. Errors: `invalid_input` (not a
/// PDF), `save_failed` (e.g. no permission, or the file is open in another program).
#[tauri::command]
pub async fn files_save_pdf(app: AppHandle, request: Request<'_>) -> Result<Option<String>> {
  let InvokeBody::Raw(bytes) = request.body() else {
    return Err(invalid("document body must be raw bytes"));
  };
  if !bytes.starts_with(b"%PDF-") {
    return Err(invalid("not a PDF"));
  }
  let name = pdf_save_name(&percent_decode(&header(&request, "x-file-name")));
  let Some(target) = pick_save_path(&app, name).await? else { return Ok(None) };
  fs::write(&target, bytes).map_err(|e| StoreError::new("save_failed", e.to_string()))?;
  Ok(Some(target.display().to_string()))
}

/// App data folder, so the UI can build `convertFileSrc(<data>/sessions/<dir>/<rel>)` URLs.
#[tauri::command]
pub async fn app_paths(app: AppHandle) -> Result<AppPaths> {
  let dir = app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  Ok(AppPaths { data_dir: dir.to_string_lossy().into_owned() })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The name offered for an exported chat holds no path and always ends in `.pdf`, whatever the title.
  #[test]
  fn exported_pdf_names_are_safe() {
    assert_eq!(pdf_save_name("Report-2026-12-30.pdf"), "Report-2026-12-30.pdf");
    assert_eq!(pdf_save_name("run.exe"), "run.exe.pdf");
    for name in ["../../evil.pdf", r"C:\Windows\x", "a/b", ""] {
      let safe = pdf_save_name(name);
      assert!(safe.ends_with(".pdf") && !safe.contains(['/', '\\']), "{name} -> {safe}");
    }
  }

  /// Paths inside a sentence: spaces in names, trailing punctuation and `:line` suffixes, `~`;
  /// a missing file is not replaced by its parent, and relative, UNC and root texts are refused.
  #[test]
  fn chat_paths_resolve_to_the_longest_existing_prefix() {
    let tmp = std::env::temp_dir().join(format!("aion-paths-{}", uuid::Uuid::new_v4()));
    let dir = tmp.join("My Folder");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("a file.txt"), "x").unwrap();
    let home = tmp.as_path();
    let file = format!("{}/My Folder/a file.txt", tmp.display());
    for suffix in ["", ".", "...", ".  Then", " is ready", ":12", ") and more"] {
      assert_eq!(longest_existing(&format!("{file}{suffix}"), home), Some(file.clone()));
    }
    assert_eq!(
      longest_existing("~/My Folder/a file.txt, done", home),
      Some("~/My Folder/a file.txt".to_string())
    );
    assert_eq!(longest_existing(&format!("{}/My Folder/missing.txt", tmp.display()), home), None);
    assert_eq!(longest_existing(&format!("{file}x"), home), None);
    for refused in ["My Folder/a file.txt", "/", r"\\host\share", "//host/share"] {
      assert_eq!(longest_existing(refused, home), None, "{refused}");
    }
    fs::remove_dir_all(&tmp).unwrap();
  }

  /// "Open with system app" accepts documents/images only, case-insensitively, and never
  /// executables or scripts the agent may have written (they would run when opened).
  #[test]
  fn open_external_allow_list() {
    for ok in ["a.pdf", "b.DOCX", "c.pptx", "d.xlsx", "e.png", "f.md"] {
      assert!(can_open_external(Path::new(ok)), "{ok}");
    }
    for bad in
      ["a.sh", "b.command", "c.exe", "d.bat", "e.app", "f.html", "g.lnk", "noext", "h.pdf.sh"]
    {
      assert!(!can_open_external(Path::new(bad)), "{bad}");
    }
  }

  /// Scenario: "Apri" opens a document; a script, or a file the OS cannot open, is only shown in
  /// its folder (and a script is never handed to "open").
  #[test]
  fn open_falls_back_to_reveal() {
    use std::cell::RefCell;
    let run = |name: &str, open_works: bool| {
      let calls = RefCell::new(Vec::new());
      open_or_reveal_with(
        Path::new(name),
        |_| {
          calls.borrow_mut().push("open");
          if open_works { Ok(()) } else { Err("no application".into()) }
        },
        |_| {
          calls.borrow_mut().push("reveal");
          Ok(())
        },
      )
      .unwrap();
      calls.into_inner()
    };
    assert_eq!(run("a.docx", true), ["open"]);
    assert_eq!(run("a.docx", false), ["open", "reveal"]);
    assert_eq!(run("a.sh", true), ["reveal"]);
  }

  /// Fresh empty temp folder acting as the app data folder (chats live in `<it>/sessions/`); unique per test name and process.
  fn root(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("aion-files-test-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&p);
    fs::create_dir_all(&p).unwrap();
    p
  }

  /// Scenario: in a project chat, `workspace/` is the project folder: its files are listed (without
  /// `.aion/`) and read, uploads still come from the chat folder, and `..` cannot leave the project.
  #[test]
  fn project_chat_workspace_is_the_project_folder() {
    let r = root("project-ws");
    let project = r.join("My project");
    fs::create_dir_all(project.join(".aion")).unwrap();
    fs::write(project.join(".aion/SOUL.md"), "x").unwrap();
    fs::write(project.join("brief.md"), "hello").unwrap();
    fs::write(r.join("secret.txt"), "no").unwrap();
    store_upload(&r, "chat1", "u1", "a.txt", "text/plain", b"up").unwrap();

    let rows = list_files_in(&r, "chat1", "", Some(&project)).unwrap();
    let paths: Vec<_> = rows.iter().map(|f| f.relative_path.as_str()).collect();
    assert_eq!(paths, ["uploads/u1/a.txt", "workspace/brief.md"]);
    assert_eq!(read_file_in(&r, "chat1", "workspace/brief.md", Some(&project)).unwrap(), b"hello");
    assert_eq!(read_file_in(&r, "chat1", "uploads/u1/a.txt", Some(&project)).unwrap(), b"up");
    assert!(read_file_in(&r, "chat1", "workspace/../secret.txt", Some(&project)).is_err());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: lexical validation refuses absolute paths, `..`, `.`, backslashes, NUL and empty.
  #[test]
  fn validate_relative_rejects_anomalous_paths() {
    for bad in
      ["", "/etc/passwd", "../x", "a/../../x", "a/./b", "./a", "a\\b", "C:\\x", "a\0b", "."]
    {
      assert!(validate_relative(bad).is_err(), "{bad:?} should be refused");
    }
    assert_eq!(validate_relative("uploads//u1/a.txt").unwrap(), PathBuf::from("uploads/u1/a.txt"));
  }

  /// Scenario: file names are reduced to a safe last segment.
  #[test]
  fn sanitize_file_name_strips_paths_and_reserved_chars() {
    assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
    assert_eq!(sanitize_file_name("a\\b\\c.txt"), "c.txt");
    assert_eq!(sanitize_file_name("re:po<rt>.pdf"), "re_po_rt_.pdf");
    assert_eq!(sanitize_file_name(".."), "file");
    assert_eq!(sanitize_file_name(""), "file");
    assert!(sanitize_file_name(&"é".repeat(500)).len() <= MAX_NAME_BYTES);
  }

  /// Scenario: upload then list then read round-trips, and the reference matches the TS convention.
  #[test]
  fn upload_list_read_roundtrip() {
    let r = root("roundtrip");
    let att = store_upload(&r, "chat1", "u1", "notes.md", "text/markdown", b"hello").unwrap();
    assert_eq!(att.relative_path, "uploads/u1/notes.md");
    assert_eq!(att.original_name, "notes.md");
    // Agent-written files: a visible one, a hidden one, a nested one.
    let ws = r.join("sessions/chat1/workspace");
    fs::create_dir_all(ws.join("out")).unwrap();
    fs::write(ws.join("report.csv"), "a,b").unwrap();
    fs::write(ws.join(".hidden"), "x").unwrap();
    fs::write(ws.join("out/plot.png"), "png").unwrap();
    // pi's context must never show up in a listing.
    fs::create_dir_all(r.join("sessions/chat1/.pi")).unwrap();
    fs::write(r.join("sessions/chat1/.pi/chat1.jsonl"), "{}").unwrap();

    let uploads = list_files(&r, "chat1", "uploads/").unwrap();
    assert_eq!(
      uploads.iter().map(|f| f.relative_path.as_str()).collect::<Vec<_>>(),
      ["uploads/u1/notes.md"]
    );
    let ws = list_files(&r, "chat1", "workspace").unwrap();
    assert_eq!(
      ws.iter().map(|f| f.relative_path.as_str()).collect::<Vec<_>>(),
      ["workspace/out/plot.png", "workspace/report.csv"]
    );
    assert_eq!(ws[0].mime, "image/png");
    assert_eq!(list_files(&r, "chat1", "").unwrap().len(), 3);
    assert!(list_files(&r, "chat1", "other").unwrap().is_empty());
    assert!(list_files(&r, "missing", "").unwrap().is_empty());
    assert_eq!(read_file(&r, "chat1", "workspace/report.csv").unwrap(), b"a,b");

    assert_eq!(read_file(&r, "chat1", "uploads/u1/notes.md").unwrap(), b"hello");
    // Same name twice in the same upload id is refused, not overwritten.
    assert!(store_upload(&r, "chat1", "u1", "notes.md", "text/markdown", b"x").is_err());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: unsafe conversation folder names and upload ids are refused before touching disk.
  #[test]
  fn unsafe_ids_are_refused() {
    let r = root("ids");
    assert!(store_upload(&r, "..", "u1", "a", "", b"").is_err());
    assert!(store_upload(&r, "a/b", "u1", "a", "", b"").is_err());
    assert!(store_upload(&r, "chat", "../u", "a", "", b"").is_err());
    assert!(read_file(&r, "", "a").is_err());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: traversal and absolute paths cannot read files outside the chat folder.
  #[test]
  fn read_refuses_traversal_and_absolute_paths() {
    let r = root("traversal");
    fs::create_dir_all(r.join("sessions/chat1/workspace")).unwrap();
    fs::write(r.join("sessions/secret.txt"), "secret").unwrap();
    assert!(read_file(&r, "chat1", "../secret.txt").is_err());
    assert!(read_file(&r, "chat1", "workspace/../../secret.txt").is_err());
    assert!(read_file(&r, "chat1", &r.join("secret.txt").to_string_lossy()).is_err());
    // A hostile upload name cannot climb out either: it is flattened to its last segment.
    let att = store_upload(&r, "chat1", "u1", "../../evil.txt", "", b"e").unwrap();
    assert_eq!(att.relative_path, "uploads/u1/evil.txt");
    assert!(!r.join("sessions/evil.txt").exists());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: a symlink inside the chat folder that points outside cannot be read through, listed,
  /// or used as an upload destination.
  #[cfg(unix)]
  #[test]
  fn symlinks_pointing_out_are_blocked() {
    use std::os::unix::fs::symlink;
    let r = root("symlink");
    let chat = r.join("sessions/chat1");
    let ws = chat.join("workspace");
    fs::create_dir_all(&ws).unwrap();
    let outside = root("symlink-outside");
    fs::write(outside.join("secret.txt"), "secret").unwrap();
    symlink(outside.join("secret.txt"), ws.join("link.txt")).unwrap();
    symlink(&outside, ws.join("linkdir")).unwrap();

    assert!(read_file(&r, "chat1", "workspace/link.txt").is_err());
    assert!(read_file(&r, "chat1", "workspace/linkdir/secret.txt").is_err());
    assert!(list_files(&r, "chat1", "workspace").unwrap().is_empty());
    // A link inside the chat folder to `.pi/` must not turn the private context into a readable area.
    fs::create_dir_all(chat.join(".pi")).unwrap();
    fs::write(chat.join(".pi/c.jsonl"), "{}").unwrap();
    symlink(chat.join(".pi"), ws.join("ctx")).unwrap();
    assert!(read_file(&r, "chat1", "workspace/ctx/c.jsonl").is_err());
    // `uploads` itself being a link to the outside must not let the upload escape, nor be listed.
    symlink(&outside, chat.join("uploads")).unwrap();
    assert!(list_files(&r, "chat1", "uploads").unwrap().is_empty());
    assert!(store_upload(&r, "chat1", "u1", "a.txt", "", b"x").is_err());
    assert!(!outside.join("u1").exists());
    let _ = fs::remove_dir_all(&r);
    let _ = fs::remove_dir_all(&outside);
  }

  /// Opens a folder so its modification time can be set. Windows opens a folder only with
  /// `FILE_FLAG_BACKUP_SEMANTICS` (else "access denied") and needs write access to change times.
  fn open_dir_for_times(dir: &Path) -> fs::File {
    #[cfg(windows)]
    {
      use std::os::windows::fs::OpenOptionsExt;
      const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
      fs::OpenOptions::new().write(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(dir).unwrap()
    }
    #[cfg(not(windows))]
    fs::File::open(dir).unwrap()
  }

  /// Scenario: cleanup removes only old folders with no conversation, keeping the reserved `_pi`, recent
  /// folders and folders that still have a conversation.
  #[test]
  fn cleanup_removes_only_old_orphans() {
    let r = root("cleanup");
    for d in ["orphan_old", "orphan_new", "kept_old", "_pi"] {
      fs::create_dir_all(r.join(d)).unwrap();
    }
    let two_days_ago = SystemTime::now() - Duration::from_secs(48 * 3600);
    for d in ["orphan_old", "kept_old", "_pi"] {
      open_dir_for_times(&r.join(d)).set_modified(two_days_ago).unwrap();
    }
    let removed = cleanup_orphans(&r, ORPHAN_GRACE, |dir| dir == "kept_old");
    assert_eq!(removed, ["orphan_old"]);
    assert!(r.join("orphan_new").exists() && r.join("kept_old").exists() && r.join("_pi").exists());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: only `uploads/` and `workspace/` are readable; pi's `.pi/` context and any other
  /// top-level entry of the chat folder are refused even when the file exists.
  #[test]
  fn read_is_limited_to_uploads_and_workspace() {
    let r = root("allowlist");
    let chat = r.join("sessions/chat1");
    fs::create_dir_all(chat.join(".pi")).unwrap();
    fs::write(chat.join(".pi/chat1.jsonl"), "{}").unwrap();
    fs::write(chat.join("stray.txt"), "x").unwrap();
    assert!(read_file(&r, "chat1", ".pi/chat1.jsonl").is_err());
    assert!(read_file(&r, "chat1", "stray.txt").is_err());
    // Reserved folder names are not chats, so their contents are unreachable too.
    assert!(read_file(&r, "_pi", "workspace/a").is_err());
    assert!(store_upload(&r, "_pi", "u1", "a", "", b"").is_err());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: the session_dir lookup uses the index (branches share the root folder) and falls back
  /// to the id for a chat without a row yet.
  #[test]
  fn session_dir_comes_from_the_index() {
    let state = IndexState::open(Path::new(":memory:"));
    state
      .with(|c| {
        c.execute("INSERT INTO conversations (id, profile_slug, created_at, updated_at, session_dir) VALUES ('branch', 'p', 't', 't', 'root')", [])?;
        Ok(())
      })
      .unwrap();
    assert_eq!(lookup_session_dir(&state, "branch").unwrap(), "root");
    assert_eq!(lookup_session_dir(&state, "fresh").unwrap(), "fresh");
    assert!(lookup_session_dir(&state, "../x").is_err());
  }

  /// Scenario: header names are percent-decoded, bad escapes are left alone.
  #[test]
  fn percent_decode_handles_utf8_and_bad_escapes() {
    assert_eq!(percent_decode("caff%C3%A8.txt"), "caffè.txt");
    assert_eq!(percent_decode("100%"), "100%");
    assert_eq!(percent_decode("a%zzb"), "a%zzb");
  }

  /// Scenario: the legacy cleanup removes the old `files/` folder and flat `sessions/*.jsonl`, but
  /// leaves chat folders, `_pi`, non-jsonl files and symlinks (and their targets) alone.
  #[test]
  fn remove_legacy_layout_only_touches_old_artifacts() {
    let data = root("legacy");
    fs::create_dir_all(data.join("files/old/uploads")).unwrap();
    fs::write(data.join("files/old/uploads/a.txt"), "x").unwrap();
    let sessions = data.join("sessions");
    for d in ["chat1/.pi", "_pi"] {
      fs::create_dir_all(sessions.join(d)).unwrap();
    }
    fs::write(sessions.join("chat1/.pi/chat1.jsonl"), "keep").unwrap();
    fs::write(sessions.join("_pi/staged.jsonl"), "keep").unwrap();
    fs::write(sessions.join("old-chat.jsonl"), "drop").unwrap();
    fs::write(sessions.join("notes.txt"), "keep").unwrap();
    // A symlinked .jsonl pointing outside the sessions folder must be left alone.
    let outside = root("legacy-outside");
    fs::write(outside.join("target.jsonl"), "keep").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.join("target.jsonl"), sessions.join("link.jsonl")).unwrap();

    remove_legacy_layout(&data);

    assert!(!data.join("files").exists());
    assert!(!sessions.join("old-chat.jsonl").exists());
    assert!(sessions.join("chat1/.pi/chat1.jsonl").exists());
    assert!(sessions.join("_pi/staged.jsonl").exists());
    assert!(sessions.join("notes.txt").exists());
    assert!(outside.join("target.jsonl").exists());
    #[cfg(unix)]
    assert!(fs::symlink_metadata(sessions.join("link.jsonl")).is_ok());
  }

  /// Scenario: a symlink named `files` is unlinked without deleting what it points to.
  #[cfg(unix)]
  #[test]
  fn remove_legacy_layout_unlinks_a_files_symlink() {
    let data = root("legacy-symlink");
    let outside = root("legacy-symlink-target");
    fs::write(outside.join("keep.txt"), "x").unwrap();
    std::os::unix::fs::symlink(&outside, data.join("files")).unwrap();

    remove_legacy_layout(&data);

    assert!(fs::symlink_metadata(data.join("files")).is_err());
    assert!(outside.join("keep.txt").exists());
  }
}
