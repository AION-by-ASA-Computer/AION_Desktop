//! Chat files on disk (Phase 6, T2).
//!
//! Every chat owns a working folder `<app data>/files/<files_dir>/`: user uploads live under
//! `uploads/<id>/<name>` and everything else is a file written by the agent (pi's cwd is that
//! folder). Branches share the folder of their root chat, which is why the folder name comes from
//! `conversations.files_dir` in the SQLite index and not from the conversation id.
//!
//! The UI reaches this module through the `files_*` Tauri commands (adapter: `ui/src/data/files.ts`
//! port, written in T3) and shows previews through the asset protocol scoped to `$APPDATA/files/**`.
//!
//! Security model: the conversation id and the relative paths come from the WebView, i.e. from
//! untrusted input. Every access therefore goes through [`validate_relative`] (lexical check) and
//! [`resolve_inside`] (canonicalize + prefix check, which also defeats symlinks that point out of
//! the chat folder). See the tests at the bottom for the covered attacks.

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Manager, State, ipc::{InvokeBody, Request, Response}};

use crate::store::{IndexState, Result, StoreError, is_safe_id};

/// Name of the folder under `files/` that holds all chat folders.
const FILES_DIR: &str = "files";
/// Folders under `files/` that cleanup must never touch (debug output of the shell).
const RESERVED_DIRS: &[&str] = &["_debug"];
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
}

/// One listed file; same shape as `SessionFileRow` in `ui/src/domain/entities.ts`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SessionFileRow {
  pub relative_path: String,
  pub name: String,
  pub mime: String,
  pub size_bytes: u64,
}

/// Paths the UI needs to build asset-protocol URLs (`convertFileSrc`).
#[derive(Debug, Clone, Serialize)]
pub struct AppPaths {
  /// The app data folder (parent of `files/`, `index.db`, ...).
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

/// Canonicalizes `candidate` and checks it is still inside the canonical `chat_dir`.
///
/// Canonicalizing resolves symlinks, so a link inside the chat folder that points elsewhere is
/// caught here even though the lexical path looked fine. The target must exist.
fn resolve_inside(chat_dir: &Path, candidate: &Path) -> Result<PathBuf> {
  let root = chat_dir.canonicalize().map_err(|_| StoreError::new("not_found", "chat folder not found"))?;
  let real = candidate.canonicalize().map_err(|_| StoreError::new("not_found", "file not found"))?;
  if real.starts_with(&root) {
    Ok(real)
  } else {
    Err(invalid("path escapes the chat folder"))
  }
}

/// Makes an upload file name safe for every OS: keeps only the last path segment, replaces control
/// and reserved characters, strips leading/trailing dots and spaces (Windows) and caps the length.
pub fn sanitize_file_name(name: &str) -> String {
  let last = name.rsplit(['/', '\\']).next().unwrap_or("");
  let cleaned: String = last
    .chars()
    .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
    .collect();
  let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
  // Truncate on a char boundary so the result stays valid UTF-8.
  let mut end = trimmed.len().min(MAX_NAME_BYTES);
  while !trimmed.is_char_boundary(end) {
    end -= 1;
  }
  let short = &trimmed[..end];
  if short.is_empty() { "file".to_string() } else { short.to_string() }
}

/// Folder of a chat under `files_root`, from the `files_dir` value of the index. Validates the
/// value too: a corrupted row must not become a path outside `files/`.
fn chat_dir(files_root: &Path, files_dir: &str) -> Result<PathBuf> {
  if !is_safe_id(files_dir) {
    return Err(StoreError::new("invalid_id", "invalid conversation folder"));
  }
  Ok(files_root.join(files_dir))
}

/// Reads `files_dir` of a conversation from the index.
///
/// A chat that has no row yet (an upload before the first message) uses its own id, which is what
/// a root chat gets as `files_dir` when `ensure` creates it later.
fn lookup_files_dir(index: &IndexState, conversation_id: &str) -> Result<String> {
  if !is_safe_id(conversation_id) {
    return Err(StoreError::new("invalid_id", "invalid conversation id"));
  }
  index.with(|conn| {
    let dir: Option<String> = conn
      .query_row("SELECT files_dir FROM conversations WHERE id = ?1", [conversation_id], |r| r.get(0))
      .map(Some)
      .or_else(|e| if e == rusqlite::Error::QueryReturnedNoRows { Ok(None) } else { Err(e) })?;
    Ok(dir.unwrap_or_else(|| conversation_id.to_string()))
  })
}

// ---------------------------------------------------------------------------------------------
// Core operations (pure over a files root, so tests need no Tauri runtime)
// ---------------------------------------------------------------------------------------------

/// Stores `bytes` as `uploads/<upload_id>/<sanitized name>` in the chat folder.
///
/// The upload id is validated like any id (it becomes a folder name). `create_new` refuses to
/// overwrite or follow an existing file/symlink at the destination.
fn store_upload(files_root: &Path, files_dir: &str, upload_id: &str, name: &str, mime: &str, bytes: &[u8]) -> Result<AttachmentRef> {
  if !is_safe_id(upload_id) {
    return Err(StoreError::new("invalid_id", "invalid upload id"));
  }
  let dir = chat_dir(files_root, files_dir)?;
  let safe_name = sanitize_file_name(name);
  // Create level by level and verify each one BEFORE creating the next: `uploads` may be a
  // symlink pointing out, and creating `uploads/<id>` through it would already write outside.
  let uploads = dir.join("uploads");
  fs::create_dir_all(&uploads)?;
  let real_uploads = resolve_inside(&dir, &uploads)?;
  let target_dir = real_uploads.join(upload_id);
  fs::create_dir_all(&target_dir)?;
  let real_dir = resolve_inside(&dir, &target_dir)?;
  let mut file = fs::OpenOptions::new().write(true).create_new(true).open(real_dir.join(&safe_name))?;
  file.write_all(bytes)?;
  Ok(AttachmentRef {
    relative_path: format!("uploads/{upload_id}/{safe_name}"),
    original_name: name.to_string(),
    mime: mime.to_string(),
  })
}

/// Reads a file of the chat after validating and resolving its relative path.
fn read_file(files_root: &Path, files_dir: &str, relative: &str) -> Result<Vec<u8>> {
  let dir = chat_dir(files_root, files_dir)?;
  let rel = validate_relative(relative)?;
  let real = resolve_inside(&dir, &dir.join(rel))?;
  if !real.is_file() {
    return Err(StoreError::new("not_found", "not a file"));
  }
  Ok(fs::read(real)?)
}

/// Lists the files of the chat for `subdir`: `uploads` = the upload tree, `workspace` = the folder
/// root minus `uploads/` and hidden entries, empty = both. Unknown values give an empty list.
fn list_files(files_root: &Path, files_dir: &str, subdir: &str) -> Result<Vec<SessionFileRow>> {
  let dir = chat_dir(files_root, files_dir)?;
  let want = subdir.trim_matches('/');
  let mut rows = Vec::new();
  if !dir.is_dir() {
    return Ok(rows);
  }
  match want {
    "uploads" => walk(&dir.join("uploads"), "uploads", true, 0, &mut rows),
    "workspace" => walk(&dir, "", false, 0, &mut rows),
    "" => {
      walk(&dir.join("uploads"), "uploads", true, 0, &mut rows);
      walk(&dir, "", false, 0, &mut rows);
    }
    _ => {}
  }
  rows.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
  Ok(rows)
}

/// Recursive directory walk collecting regular files.
///
/// Symlinks are skipped entirely (never followed, never listed) so a link cannot leak the name or
/// size of a file outside the chat folder. At the workspace root (`include_uploads_tree == false`),
/// `uploads/` and dot-entries are skipped.
fn walk(dir: &Path, prefix: &str, include_uploads_tree: bool, depth: usize, rows: &mut Vec<SessionFileRow>) {
  if depth > MAX_LIST_DEPTH {
    return;
  }
  let Ok(entries) = fs::read_dir(dir) else { return };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
    if meta.file_type().is_symlink() {
      continue;
    }
    // Workspace view: hide dot-files and the upload tree (listed separately).
    if !include_uploads_tree && (name.starts_with('.') || (depth == 0 && name == "uploads")) {
      continue;
    }
    let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
    if meta.is_dir() {
      walk(&entry.path(), &rel, include_uploads_tree, depth + 1, rows);
    } else if meta.is_file() {
      rows.push(SessionFileRow { mime: guess_mime(&name), name, relative_path: rel, size_bytes: meta.len() });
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

/// Removes folders under `files_root` that have no conversation and are older than `grace`.
///
/// Why: uploads can land in a chat that is never sent. `_debug` and non-id names are never touched.
/// Returns the removed folder names. `has_conversation` answers from the index.
fn cleanup_orphans(files_root: &Path, grace: Duration, has_conversation: impl Fn(&str) -> bool) -> Vec<String> {
  let mut removed = Vec::new();
  let Ok(entries) = fs::read_dir(files_root) else { return removed };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
    // Only real directories with safe names; never follow a symlink into somewhere else.
    if !meta.is_dir() || RESERVED_DIRS.contains(&name.as_str()) || !is_safe_id(&name) || has_conversation(&name) {
      continue;
    }
    let old = meta.modified().ok().and_then(|m| SystemTime::now().duration_since(m).ok()).is_some_and(|age| age >= grace);
    if old && fs::remove_dir_all(entry.path()).is_ok() {
      removed.push(name);
    }
  }
  removed
}

/// Startup cleanup: called once from `setup` after the index is open. Failures are only logged.
pub fn cleanup_at_startup(data_dir: &Path, index: &IndexState) {
  let removed = cleanup_orphans(&data_dir.join(FILES_DIR), ORPHAN_GRACE, |dir| {
    // On index errors answer "has a conversation" so nothing is deleted by mistake.
    index
      .with(|conn| {
        let n: i64 = conn.query_row("SELECT count(*) FROM conversations WHERE files_dir = ?1 OR id = ?1", [dir], |r| r.get(0))?;
        Ok(n > 0)
      })
      .unwrap_or(true)
  });
  if !removed.is_empty() {
    log::info!("removed {} orphan chat folder(s): {}", removed.len(), removed.join(", "));
  }
}

// ---------------------------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------------------------

/// `<app data>/files`, created on demand.
fn files_root(app: &AppHandle) -> Result<PathBuf> {
  let root = app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))?.join(FILES_DIR);
  fs::create_dir_all(&root)?;
  Ok(root)
}

/// Decodes `%XX` escapes of a header value (the UI percent-encodes names because HTTP headers
/// are ASCII-only). Invalid escapes are kept as they are.
fn percent_decode(value: &str) -> String {
  let bytes = value.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    let hex = if bytes[i] == b'%' && i + 2 < bytes.len() { std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) } else { None };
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
fn header(request: &Request<'_>, key: &str) -> String {
  request.headers().get(key).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

/// Uploads one file to the chat. Body = raw bytes. Headers: `x-conversation-id`,
/// `x-file-name` (percent-encoded), `x-file-mime`, optional `x-upload-id` (the composer's item id,
/// so the path matches `toTurnAttachments`; a UUID is generated when absent).
#[tauri::command]
pub async fn files_upload(app: AppHandle, index: State<'_, IndexState>, request: Request<'_>) -> Result<AttachmentRef> {
  let InvokeBody::Raw(bytes) = request.body() else {
    return Err(invalid("upload body must be raw bytes"));
  };
  let conversation_id = header(&request, "x-conversation-id");
  let name = percent_decode(&header(&request, "x-file-name"));
  let mime = header(&request, "x-file-mime");
  let upload_id = Some(header(&request, "x-upload-id")).filter(|s| !s.is_empty()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
  let files_dir = lookup_files_dir(&index, &conversation_id)?;
  let mime = if mime.is_empty() { guess_mime(&name) } else { mime };
  store_upload(&files_root(&app)?, &files_dir, &upload_id, &name, &mime, bytes)
}

/// Lists files of a chat: `uploads`, `workspace` or empty (both). See [`list_files`].
#[tauri::command]
pub async fn files_list(app: AppHandle, index: State<'_, IndexState>, conversation_id: String, subdir: Option<String>) -> Result<Vec<SessionFileRow>> {
  let files_dir = lookup_files_dir(&index, &conversation_id)?;
  list_files(&files_root(&app)?, &files_dir, subdir.as_deref().unwrap_or(""))
}

/// Returns the bytes of one file of the chat (binary IPC response, no JSON/base64 overhead).
#[tauri::command]
pub async fn files_read(app: AppHandle, index: State<'_, IndexState>, conversation_id: String, relative_path: String) -> Result<Response> {
  let files_dir = lookup_files_dir(&index, &conversation_id)?;
  Ok(Response::new(read_file(&files_root(&app)?, &files_dir, &relative_path)?))
}

/// App data folder, so the UI can build `convertFileSrc(<data>/files/<dir>/<rel>)` URLs.
#[tauri::command]
pub async fn app_paths(app: AppHandle) -> Result<AppPaths> {
  let dir = app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  Ok(AppPaths { data_dir: dir.to_string_lossy().into_owned() })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Fresh empty temp folder acting as `files/`; unique per test name and process.
  fn root(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("aion-files-test-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&p);
    fs::create_dir_all(&p).unwrap();
    p
  }

  /// Scenario: lexical validation refuses absolute paths, `..`, `.`, backslashes, NUL and empty.
  #[test]
  fn validate_relative_rejects_anomalous_paths() {
    for bad in ["", "/etc/passwd", "../x", "a/../../x", "a/./b", "./a", "a\\b", "C:\\x", "a\0b", "."] {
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
    fs::write(r.join("chat1/report.csv"), "a,b").unwrap();
    fs::write(r.join("chat1/.hidden"), "x").unwrap();
    fs::create_dir_all(r.join("chat1/out")).unwrap();
    fs::write(r.join("chat1/out/plot.png"), "png").unwrap();

    let uploads = list_files(&r, "chat1", "uploads/").unwrap();
    assert_eq!(uploads.iter().map(|f| f.relative_path.as_str()).collect::<Vec<_>>(), ["uploads/u1/notes.md"]);
    let ws = list_files(&r, "chat1", "workspace").unwrap();
    assert_eq!(ws.iter().map(|f| f.relative_path.as_str()).collect::<Vec<_>>(), ["out/plot.png", "report.csv"]);
    assert_eq!(ws[0].mime, "image/png");
    assert_eq!(list_files(&r, "chat1", "").unwrap().len(), 3);
    assert!(list_files(&r, "chat1", "other").unwrap().is_empty());
    assert!(list_files(&r, "missing", "").unwrap().is_empty());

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
    fs::create_dir_all(r.join("chat1")).unwrap();
    fs::write(r.join("secret.txt"), "secret").unwrap();
    assert!(read_file(&r, "chat1", "../secret.txt").is_err());
    assert!(read_file(&r, "chat1", &r.join("secret.txt").to_string_lossy()).is_err());
    // A hostile upload name cannot climb out either: it is flattened to its last segment.
    let att = store_upload(&r, "chat1", "u1", "../../evil.txt", "", b"e").unwrap();
    assert_eq!(att.relative_path, "uploads/u1/evil.txt");
    assert!(!r.join("evil.txt").exists());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: a symlink inside the chat folder that points outside cannot be read through, listed,
  /// or used as an upload destination.
  #[cfg(unix)]
  #[test]
  fn symlinks_pointing_out_are_blocked() {
    use std::os::unix::fs::symlink;
    let r = root("symlink");
    fs::create_dir_all(r.join("chat1")).unwrap();
    let outside = root("symlink-outside");
    fs::write(outside.join("secret.txt"), "secret").unwrap();
    symlink(outside.join("secret.txt"), r.join("chat1/link.txt")).unwrap();
    symlink(&outside, r.join("chat1/linkdir")).unwrap();

    assert!(read_file(&r, "chat1", "link.txt").is_err());
    assert!(read_file(&r, "chat1", "linkdir/secret.txt").is_err());
    assert!(list_files(&r, "chat1", "workspace").unwrap().is_empty());
    // `uploads` itself being a link to the outside must not let the upload escape.
    symlink(&outside, r.join("chat1/uploads")).unwrap();
    assert!(store_upload(&r, "chat1", "u1", "a.txt", "", b"x").is_err());
    assert!(!outside.join("u1").exists());
    let _ = fs::remove_dir_all(&r);
    let _ = fs::remove_dir_all(&outside);
  }

  /// Scenario: cleanup removes only old folders with no conversation, keeping `_debug`, recent
  /// folders and folders that still have a conversation.
  #[test]
  fn cleanup_removes_only_old_orphans() {
    let r = root("cleanup");
    for d in ["orphan_old", "orphan_new", "kept_old", "_debug"] {
      fs::create_dir_all(r.join(d)).unwrap();
    }
    let two_days_ago = SystemTime::now() - Duration::from_secs(48 * 3600);
    for d in ["orphan_old", "kept_old", "_debug"] {
      fs::File::open(r.join(d)).unwrap().set_modified(two_days_ago).unwrap();
    }
    let removed = cleanup_orphans(&r, ORPHAN_GRACE, |dir| dir == "kept_old");
    assert_eq!(removed, ["orphan_old"]);
    assert!(r.join("orphan_new").exists() && r.join("kept_old").exists() && r.join("_debug").exists());
    let _ = fs::remove_dir_all(&r);
  }

  /// Scenario: the files_dir lookup uses the index (branches share the root folder) and falls back
  /// to the id for a chat without a row yet.
  #[test]
  fn files_dir_comes_from_the_index() {
    let state = IndexState::open(Path::new(":memory:"));
    state
      .with(|c| {
        c.execute("INSERT INTO conversations (id, profile_slug, created_at, updated_at, files_dir) VALUES ('branch', 'p', 't', 't', 'root')", [])?;
        Ok(())
      })
      .unwrap();
    assert_eq!(lookup_files_dir(&state, "branch").unwrap(), "root");
    assert_eq!(lookup_files_dir(&state, "fresh").unwrap(), "fresh");
    assert!(lookup_files_dir(&state, "../x").is_err());
  }

  /// Scenario: header names are percent-decoded, bad escapes are left alone.
  #[test]
  fn percent_decode_handles_utf8_and_bad_escapes() {
    assert_eq!(percent_decode("caff%C3%A8.txt"), "caffè.txt");
    assert_eq!(percent_decode("100%"), "100%");
    assert_eq!(percent_decode("a%zzb"), "a%zzb");
  }
}
