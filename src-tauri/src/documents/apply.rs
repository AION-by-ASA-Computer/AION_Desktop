//! `apply_file`: puts a document the agent generated in its working folder in place of the user's
//! original, reversibly. See `docs/piano-sandbox-agente.md`, "3. Flusso dei documenti dell'utente".
//!
//! Role: the agent never edits a Word/Excel/PowerPoint file of the user in place. Its script reads
//! the original, writes the result into the chat's working folder (where it can retry N times
//! without harm), and `apply_file` then:
//!
//! 1. validates the result ([`validate_source`]): a regular non-empty file inside the working
//!    folder, of the same type as the original, and for OpenXML formats an intact ZIP with its
//!    `[Content_Types].xml` (every entry is read, so a CRC error is caught);
//! 2. checks the original was not changed meanwhile ([`check_unchanged`]): not after the result was
//!    generated (the user edited it while the agent worked), and not while the card was on screen;
//! 3. refuses a file open in Office ([`owner_file_open`], the `~$name` owner file) and retries
//!    briefly on a sharing violation (OneDrive holds files for a moment while syncing);
//! 4. copies the original into the chat's `.backups/` ("Ripristina originale"), then replaces it
//!    atomically ([`replace_atomically`]): a temporary file in the same folder, then `ReplaceFileW`
//!    on Windows (keeps ACL, attributes and creation date) or `rename` elsewhere. No reader ever
//!    sees a half-written or empty file.
//!
//! The mode "save as a copy" writes `Name (1).ext` next to the original instead, with no backup.
//!
//! Pure file system work: the caller (`permissions/gate.rs`) decided the call may run and records
//! the backup in `index.db` through the `record` callback.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Formats checked as OpenXML packages (ZIP with `[Content_Types].xml`).
const OPENXML: &[&str] = &[
  "docx", "docm", "dotx", "dotm", "xlsx", "xlsm", "xltx", "xltm", "pptx", "pptm", "potx", "potm",
  "ppsx", "ppsm",
];

/// A sharing violation is retried this many times, this far apart, before the file is reported as
/// locked: OneDrive and antivirus scanners hold a file for a moment after it changed (Fase 0).
const LOCK_RETRIES: u32 = 3;
const LOCK_PAUSE: Duration = Duration::from_millis(250);

/// Clock and file-system slack when comparing the original's time with the result's: FAT and some
/// network shares keep times with a 2 s resolution.
const MTIME_SLACK: Duration = Duration::from_secs(2);

/// Why an application did not happen. `code()` is what the extension and the UI switch on.
#[derive(Debug, PartialEq)]
pub enum ApplyError {
  /// The request is wrong (missing file, wrong type, damaged document...): the model can fix it.
  Invalid(String),
  /// The original changed after the result was made, or during the question.
  Changed(String),
  /// The original is open in another program (Word, Excel...) or locked by the system.
  Locked(String),
  /// Anything else (disk full, permissions). The original is untouched.
  Failed(String),
}

impl ApplyError {
  pub fn code(&self) -> &'static str {
    match self {
      ApplyError::Invalid(_) => "invalid_input",
      ApplyError::Changed(_) => "file_changed",
      ApplyError::Locked(_) => "file_locked",
      ApplyError::Failed(_) => "apply_failed",
    }
  }

  pub fn message(&self) -> &str {
    match self {
      ApplyError::Invalid(m)
      | ApplyError::Changed(m)
      | ApplyError::Locked(m)
      | ApplyError::Failed(m) => m,
    }
  }
}

fn failed(e: impl std::fmt::Display) -> ApplyError {
  ApplyError::Failed(e.to_string())
}

/// Size and modification time of a file, to notice a change made by someone else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fingerprint {
  pub size: u64,
  pub modified: Option<SystemTime>,
}

/// The fingerprint of `path`, or `None` when it does not exist (yet).
pub fn fingerprint(path: &Path) -> Option<Fingerprint> {
  let meta = std::fs::metadata(path).ok()?;
  Some(Fingerprint { size: meta.len(), modified: meta.modified().ok() })
}

/// Lower-case extension of a path, without the dot ("" when there is none).
fn extension(path: &Path) -> String {
  path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

/// Step 1: the generated file is a complete document of the destination's type.
pub fn validate_source(source: &Path, destination: &Path) -> Result<(), ApplyError> {
  let meta = std::fs::symlink_metadata(source)
    .map_err(|_| ApplyError::Invalid(format!("{} does not exist", source.display())))?;
  if !meta.is_file() {
    return Err(ApplyError::Invalid("the source is not a regular file".into()));
  }
  if meta.len() == 0 {
    return Err(ApplyError::Invalid("the source file is empty".into()));
  }
  let (src_ext, dst_ext) = (extension(source), extension(destination));
  if src_ext != dst_ext {
    return Err(ApplyError::Invalid(format!(
      "the source is a .{src_ext} file but the destination is a .{dst_ext} file: they must be of the same type"
    )));
  }
  if OPENXML.contains(&src_ext.as_str()) {
    check_openxml(source)?;
  } else if src_ext == "pdf" {
    let mut head = [0u8; 5];
    let ok = std::fs::File::open(source).and_then(|mut f| f.read_exact(&mut head)).is_ok();
    if !ok || &head != b"%PDF-" {
      return Err(ApplyError::Invalid("the source is not a PDF file".into()));
    }
  }
  Ok(())
}

/// An OpenXML document is a ZIP package: it must open, list `[Content_Types].xml`, and every entry
/// must decompress with a correct CRC (the zip reader checks it once an entry is read to the end).
fn check_openxml(path: &Path) -> Result<(), ApplyError> {
  let damaged = |why: String| {
    ApplyError::Invalid(format!("the document is damaged ({why}): generate it again"))
  };
  let file = std::fs::File::open(path).map_err(failed)?;
  let mut zip = zip::ZipArchive::new(file).map_err(|e| damaged(e.to_string()))?;
  if zip.by_name("[Content_Types].xml").is_err() {
    return Err(damaged("no [Content_Types].xml".into()));
  }
  for i in 0..zip.len() {
    let mut entry = zip.by_index(i).map_err(|e| damaged(e.to_string()))?;
    std::io::copy(&mut entry, &mut std::io::sink()).map_err(|e| damaged(e.to_string()))?;
  }
  Ok(())
}

/// Step 2: the original must not be newer than the generated file (the user saved it after the
/// agent read it), nor different from `approved`, its fingerprint when the call was allowed.
///
/// The agent's script reads the original and then writes the result, so the result is always
/// younger than the version it was based on: an original modified later is an edit the
/// replacement would silently throw away. This needs no record of the read (which happens inside a
/// script the shell does not see).
pub fn check_unchanged(
  source: &Path,
  destination: &Path,
  approved: Option<Fingerprint>,
) -> Result<(), ApplyError> {
  let now = fingerprint(destination);
  if approved.is_some() && now != approved {
    return Err(ApplyError::Changed(
      "the original changed while the request was waiting: read it again, regenerate the file and call apply_file again".into(),
    ));
  }
  let (Some(original), Some(result)) =
    (now.and_then(|f| f.modified), fingerprint(source).and_then(|f| f.modified))
  else {
    return Ok(());
  };
  if original > result + MTIME_SLACK {
    return Err(ApplyError::Changed(
      "the original was modified after your file was generated (the user may have edited it): read it again, regenerate the file and call apply_file again".into(),
    ));
  }
  Ok(())
}

/// Names Office gives the owner file of an open document: Word replaces the first two characters
/// of a long name with `~$` (`Offerta.docx` -> `~$ferta.docx`), Excel and PowerPoint prepend it
/// (`~$Offerta.xlsx`); LibreOffice writes `.~lock.<name>#`.
fn owner_files(destination: &Path) -> Vec<PathBuf> {
  let (Some(dir), Some(name)) = (destination.parent(), destination.file_name()) else {
    return Vec::new();
  };
  let name = name.to_string_lossy();
  let mut names = vec![format!("~${name}"), format!(".~lock.{name}#")];
  let short: String = name.chars().skip(2).collect();
  if !short.is_empty() {
    names.push(format!("~${short}"));
  }
  names.into_iter().map(|n| dir.join(n)).collect()
}

/// Step 3 (preventive): the document is open in Office. An owner file can be left behind by a crash,
/// so on Windows it only counts when Office still holds it open: opening it with no sharing fails
/// then. Elsewhere there is no such lock, and its presence is taken at its word.
pub fn owner_file_open(destination: &Path) -> bool {
  owner_files(destination).iter().any(|owner| owner.is_file() && held_open(owner))
}

#[cfg(windows)]
fn held_open(owner: &Path) -> bool {
  use std::os::windows::fs::OpenOptionsExt;
  std::fs::OpenOptions::new().read(true).share_mode(0).open(owner).is_err()
}

#[cfg(not(windows))]
fn held_open(_owner: &Path) -> bool {
  true
}

/// `Name (1).ext`, `Name (2).ext`... next to `destination`: the first name not taken.
pub fn copy_name(destination: &Path) -> PathBuf {
  let dir = destination.parent().unwrap_or(Path::new(""));
  let stem = destination.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
  let ext =
    destination.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
  (1..)
    .map(|n| dir.join(format!("{stem} ({n}){ext}")))
    .find(|p| !p.exists())
    .expect("an unused name always exists")
}

/// Copies `source` into a hidden temporary file in `dir` (same volume as the destination, so the
/// final step is a rename) and flushes it to disk. The caller removes it if anything fails.
fn stage(source: &Path, dir: &Path) -> Result<PathBuf, ApplyError> {
  let temp = dir.join(format!(".~aion-{}.tmp", uuid::Uuid::new_v4().simple()));
  std::fs::copy(source, &temp).map_err(failed)?;
  std::fs::OpenOptions::new().write(true).open(&temp).and_then(|f| f.sync_all()).map_err(failed)?;
  Ok(temp)
}

/// Windows errors that mean "someone has the file open": sharing and lock violations, and the two
/// `ReplaceFileW` errors raised when the original cannot be removed because it is in use.
#[cfg(windows)]
fn is_lock_error(code: i32) -> bool {
  matches!(code, 32 | 33 | 1175)
}

/// True for the error Windows returns when another program holds the file (sharing or lock
/// violation). Always false elsewhere, where files are not locked that way.
fn is_sharing_violation(e: &std::io::Error) -> bool {
  #[cfg(windows)]
  return is_lock_error(e.raw_os_error().unwrap_or_default());
  #[cfg(not(windows))]
  {
    let _ = e;
    false
  }
}

/// Replaces `destination` with `temp` in one step. On Windows `ReplaceFileW` keeps the original's
/// ACL, attributes and creation date (a plain rename loses e.g. the hidden attribute); the NTFS
/// file id changes either way (Fase 0). `lpBackupFileName` must be NULL, not an empty string
/// (which fails with error 3).
#[cfg(windows)]
fn replace_once(temp: &Path, destination: &Path) -> std::io::Result<()> {
  use std::os::windows::ffi::OsStrExt;
  use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
  let wide = |p: &Path| p.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
  let (dst, src) = (wide(destination), wide(temp));
  // SAFETY: both strings are NUL-terminated and live across the call; the optional pointers are
  // NULL as the API allows.
  let ok = unsafe {
    ReplaceFileW(
      dst.as_ptr(),
      src.as_ptr(),
      std::ptr::null(),
      0,
      std::ptr::null(),
      std::ptr::null(),
    )
  };
  if ok != 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

/// Elsewhere `rename` is atomic within a folder; the original's permissions are copied first.
#[cfg(not(windows))]
fn replace_once(temp: &Path, destination: &Path) -> std::io::Result<()> {
  if let Ok(meta) = std::fs::metadata(destination) {
    std::fs::set_permissions(temp, meta.permissions())?;
  }
  std::fs::rename(temp, destination)
}

/// Step 4: puts `source` in place of `destination` (which may not exist yet), retrying briefly on
/// a lock. `backup`, when given, is a copy of the original made just before: used to put the
/// original back if Windows reports it removed the original but could not move the new file in
/// (`ERROR_UNABLE_TO_MOVE_REPLACEMENT`, 1176, which with no backup name leaves no original).
pub fn replace_atomically(
  source: &Path,
  destination: &Path,
  backup: Option<&Path>,
) -> Result<(), ApplyError> {
  let dir = destination
    .parent()
    .ok_or_else(|| ApplyError::Invalid("the destination has no folder".into()))?;
  let temp = stage(source, dir)?;
  let result = replace_with_retries(&temp, destination, backup);
  // The temporary file is gone after a success; after a failure it is removed, never reused.
  let _ = std::fs::remove_file(&temp);
  result
}

/// How a failed move of the new file into place is handled.
// Only Windows produces `LostOriginal` and `Locked` (see `classify`): elsewhere they stay unused.
#[cfg_attr(not(windows), allow(dead_code))]
enum Failure {
  /// Windows removed the original but could not move the new file in (error 1176).
  LostOriginal,
  /// Another program holds the file (sharing or lock violation): worth a short retry.
  Locked,
  /// Anything else (disk full, permissions...): reported as it is.
  Other,
}

/// Sorts an error of [`replace_once`] / `rename`. Only Windows locks files or reports 1176: elsewhere
/// every failure is [`Failure::Other`].
fn classify(e: &std::io::Error) -> Failure {
  #[cfg(windows)]
  {
    let code = e.raw_os_error().unwrap_or_default();
    if code == 1176 {
      return Failure::LostOriginal;
    }
    if is_lock_error(code) {
      return Failure::Locked;
    }
  }
  #[cfg(not(windows))]
  let _ = e;
  Failure::Other
}

fn replace_with_retries(
  temp: &Path,
  destination: &Path,
  backup: Option<&Path>,
) -> Result<(), ApplyError> {
  let mut attempt = 0;
  loop {
    let outcome = if destination.exists() {
      replace_once(temp, destination)
    } else {
      std::fs::rename(temp, destination)
    };
    let Err(e) = outcome else { return Ok(()) };
    match classify(&e) {
      Failure::LostOriginal => return recover_lost_original(temp, destination, backup, &e),
      Failure::Locked if attempt < LOCK_RETRIES => {
        attempt += 1;
        std::thread::sleep(LOCK_PAUSE);
      }
      Failure::Locked => {
        return Err(ApplyError::Locked(format!(
          "{} is open in another program (for example Word or Excel)",
          destination.display()
        )));
      }
      Failure::Other => return Err(failed(e)),
    }
  }
}

/// After error 1176 the original no longer exists under its name: move the new file in, or put the
/// backup back, so the destination is never left missing. Reached only on Windows ([`classify`]).
fn recover_lost_original(
  temp: &Path,
  destination: &Path,
  backup: Option<&Path>,
  error: &std::io::Error,
) -> Result<(), ApplyError> {
  if std::fs::rename(temp, destination).is_ok() {
    return Ok(());
  }
  if !destination.exists()
    && let Some(copy) = backup
  {
    let _ = std::fs::copy(copy, destination);
  }
  Err(failed(error))
}

/// How to apply the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
  /// Replace the original, after a backup.
  Replace,
  /// Write `Name (1).ext` next to it and leave the original alone.
  Copy,
}

/// What a successful application did.
#[derive(Debug, PartialEq)]
pub struct Applied {
  /// The file written: the original's path, or the copy's.
  pub path: PathBuf,
  /// The original was replaced and copied into `.backups/<backup_file>` first.
  pub backup_file: Option<String>,
  pub mode: Mode,
}

/// Everything about one application.
pub struct Request<'a> {
  /// The generated file, already resolved inside the chat's working folder.
  pub source: &'a Path,
  /// The user's file (canonical), which may not exist yet.
  pub destination: &'a Path,
  /// Fingerprint of the destination when the call was allowed.
  pub approved: Option<Fingerprint>,
  /// The chat's `.backups/` folder.
  pub backups: &'a Path,
  pub mode: Mode,
}

/// Runs steps 1 to 4. `record(backup_file, size)` is called after the backup copy is made and
/// BEFORE the original is replaced, so a failure to record it stops the replacement: a backup the
/// UI cannot offer would be no backup.
pub fn apply(
  req: &Request,
  record: &mut dyn FnMut(&str, u64) -> Result<(), String>,
) -> Result<Applied, ApplyError> {
  validate_source(req.source, req.destination)?;
  if req.destination.is_dir() {
    return Err(ApplyError::Invalid("the destination is a folder".into()));
  }
  if !req.destination.parent().is_some_and(Path::is_dir) {
    return Err(ApplyError::Invalid("the destination's folder does not exist".into()));
  }
  if req.mode == Mode::Copy {
    let copy = copy_name(req.destination);
    replace_atomically(req.source, &copy, None)?;
    return Ok(Applied { path: copy, backup_file: None, mode: Mode::Copy });
  }
  check_unchanged(req.source, req.destination, req.approved)?;
  if !req.destination.exists() {
    // A new file: nothing to back up or to protect.
    replace_atomically(req.source, req.destination, None)?;
    return Ok(Applied {
      path: req.destination.to_path_buf(),
      backup_file: None,
      mode: Mode::Replace,
    });
  }
  if owner_file_open(req.destination) {
    return Err(ApplyError::Locked(format!(
      "{} is open in Office: close it and try again, or save the result as a copy",
      req.destination.display()
    )));
  }
  // The backup keeps the extension so the file opens with the right program if ever needed.
  let ext =
    req.destination.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
  let name = format!("{}{ext}", uuid::Uuid::new_v4().simple());
  std::fs::create_dir_all(req.backups).map_err(failed)?;
  let copy = req.backups.join(&name);
  // Reading the original fails too when a program holds it without sharing: that is a lock.
  let size = std::fs::copy(req.destination, &copy).map_err(|e| {
    let _ = std::fs::remove_file(&copy);
    if is_sharing_violation(&e) {
      ApplyError::Locked(format!("{} is open in another program", req.destination.display()))
    } else {
      failed(e)
    }
  })?;
  if let Err(e) = record(&name, size) {
    let _ = std::fs::remove_file(&copy);
    return Err(failed(format!("cannot record the backup: {e}")));
  }
  match replace_atomically(req.source, req.destination, Some(&copy)) {
    Ok(()) => Ok(Applied {
      path: req.destination.to_path_buf(),
      backup_file: Some(name),
      mode: Mode::Replace,
    }),
    Err(e) => {
      // Nothing was replaced (or the original was put back): the copy is not needed.
      let _ = std::fs::remove_file(&copy);
      Err(e)
    }
  }
}

/// Writes a small file (used by the tests to build documents).
#[cfg(test)]
pub(crate) fn write_docx(path: &Path, text: &str) {
  use std::io::Write;
  let file = std::fs::File::create(path).unwrap();
  let mut zip = zip::ZipWriter::new(file);
  let opts = zip::write::SimpleFileOptions::default();
  zip.start_file("[Content_Types].xml", opts).unwrap();
  zip.write_all(b"<Types/>").unwrap();
  zip.start_file("word/document.xml", opts).unwrap();
  zip.write_all(text.as_bytes()).unwrap();
  zip.finish().unwrap();
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::plugins::manifest::tests::Tmp;

  /// A working folder with `out.docx` (the result) and a user folder with `Offerta.docx` (the
  /// original, written first so the result is younger).
  fn fixture(d: &Tmp) -> (PathBuf, PathBuf, PathBuf) {
    let (ws, user, backups) = (d.0.join("ws"), d.0.join("Desktop"), d.0.join(".backups"));
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::create_dir_all(&user).unwrap();
    write_docx(&user.join("Offerta.docx"), "old");
    std::thread::sleep(Duration::from_millis(20));
    write_docx(&ws.join("out.docx"), "new");
    (ws.join("out.docx"), user.join("Offerta.docx"), backups)
  }

  fn read_doc(path: &Path) -> String {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
    let mut text = String::new();
    zip.by_name("word/document.xml").unwrap().read_to_string(&mut text).unwrap();
    text
  }

  /// Scenario: the original is backed up (and recorded) before being replaced; the result is the
  /// new document and no temporary file is left in the user's folder.
  #[test]
  fn replace_backs_up_then_replaces() {
    let d = Tmp::new("apply-replace");
    let (source, dest, backups) = fixture(&d);
    let mut recorded = Vec::new();
    let req = Request {
      source: &source,
      destination: &dest,
      approved: fingerprint(&dest),
      backups: &backups,
      mode: Mode::Replace,
    };
    let done = apply(&req, &mut |name, size| {
      recorded.push((name.to_string(), size));
      Ok(())
    })
    .unwrap();
    assert_eq!(read_doc(&dest), "new");
    let name = done.backup_file.unwrap();
    assert_eq!(read_doc(&backups.join(&name)), "old");
    assert_eq!(recorded[0].0, name);
    let leftovers: Vec<_> = std::fs::read_dir(dest.parent().unwrap())
      .unwrap()
      .flatten()
      .filter(|e| e.file_name().to_string_lossy().starts_with(".~aion-"))
      .collect();
    assert!(leftovers.is_empty());
  }

  /// Scenario: "save as a copy" writes `Offerta (1).docx` (then `(2)`), leaves the original and
  /// makes no backup.
  #[test]
  fn copy_leaves_the_original() {
    let d = Tmp::new("apply-copy");
    let (source, dest, backups) = fixture(&d);
    let req = Request {
      source: &source,
      destination: &dest,
      approved: None,
      backups: &backups,
      mode: Mode::Copy,
    };
    let first = apply(&req, &mut |_, _| panic!("no backup for a copy")).unwrap();
    assert!(first.path.ends_with("Offerta (1).docx"));
    let second = apply(&req, &mut |_, _| Ok(())).unwrap();
    assert!(second.path.ends_with("Offerta (2).docx"));
    assert_eq!(read_doc(&dest), "old");
    assert!(!backups.exists());
  }

  /// Scenario: a damaged or mismatched result is refused and the original is untouched.
  #[test]
  fn broken_or_mismatched_results_are_refused() {
    let d = Tmp::new("apply-invalid");
    let (source, dest, backups) = fixture(&d);
    let check = |src: &Path| {
      let req = Request {
        source: src,
        destination: &dest,
        approved: None,
        backups: &backups,
        mode: Mode::Replace,
      };
      apply(&req, &mut |_, _| Ok(())).unwrap_err()
    };
    let truncated = d.0.join("ws/cut.docx");
    let bytes = std::fs::read(&source).unwrap();
    std::fs::write(&truncated, &bytes[..bytes.len() / 2]).unwrap();
    assert!(check(&truncated).message().contains("damaged"));
    let empty = d.0.join("ws/empty.docx");
    std::fs::write(&empty, "").unwrap();
    assert!(check(&empty).message().contains("empty"));
    let other = d.0.join("ws/out.xlsx");
    std::fs::copy(&source, &other).unwrap();
    assert!(check(&other).message().contains("same type"));
    assert_eq!(check(&d.0.join("ws/missing.docx")).code(), "invalid_input");
    assert_eq!(read_doc(&dest), "old");
  }

  /// Scenario: an original saved after the result was generated, or changed while the card was on
  /// screen, is never overwritten.
  #[test]
  fn a_changed_original_is_not_overwritten() {
    let d = Tmp::new("apply-changed");
    let (source, dest, backups) = fixture(&d);
    let approved = fingerprint(&dest);
    write_docx(&dest, "edited by the user, longer");
    let req = Request {
      source: &source,
      destination: &dest,
      approved,
      backups: &backups,
      mode: Mode::Replace,
    };
    assert_eq!(apply(&req, &mut |_, _| Ok(())).unwrap_err().code(), "file_changed");
    // Without an approval fingerprint, a newer original is still caught by its time.
    let future = SystemTime::now() + Duration::from_secs(60);
    std::fs::File::options().write(true).open(&dest).unwrap().set_modified(future).unwrap();
    let req = Request { approved: None, ..req };
    assert_eq!(apply(&req, &mut |_, _| Ok(())).unwrap_err().code(), "file_changed");
    assert_eq!(read_doc(&dest), "edited by the user, longer");
  }

  /// Scenario: a failure to record the backup stops before the original is replaced.
  #[test]
  fn an_unrecorded_backup_stops_the_replacement() {
    let d = Tmp::new("apply-record");
    let (source, dest, backups) = fixture(&d);
    let req = Request {
      source: &source,
      destination: &dest,
      approved: None,
      backups: &backups,
      mode: Mode::Replace,
    };
    let err = apply(&req, &mut |_, _| Err("db closed".into())).unwrap_err();
    assert_eq!(err.code(), "apply_failed");
    assert_eq!(read_doc(&dest), "old");
    assert_eq!(std::fs::read_dir(&backups).unwrap().count(), 0, "the unrecorded copy is removed");
  }

  /// Scenario: a new destination is simply created; PDF results are checked by their header.
  #[test]
  fn new_files_and_pdfs() {
    let d = Tmp::new("apply-new");
    let (source, _, backups) = fixture(&d);
    let fresh = d.0.join("Desktop/Nuovo.docx");
    let req = Request {
      source: &source,
      destination: &fresh,
      approved: None,
      backups: &backups,
      mode: Mode::Replace,
    };
    let done = apply(&req, &mut |_, _| panic!("nothing to back up")).unwrap();
    assert_eq!((done.backup_file, read_doc(&fresh)), (None, "new".to_string()));
    let pdf = d.0.join("ws/a.pdf");
    std::fs::write(&pdf, "not a pdf").unwrap();
    assert!(validate_source(&pdf, Path::new("x.pdf")).unwrap_err().message().contains("not a PDF"));
    std::fs::write(&pdf, "%PDF-1.7 ...").unwrap();
    assert_eq!(validate_source(&pdf, Path::new("x.pdf")), Ok(()));
  }

  /// Scenario: the owner file Word and Excel create is recognised under both naming rules.
  #[test]
  fn office_owner_files_are_found() {
    let names: Vec<String> = owner_files(Path::new("/u/Offerta.docx"))
      .iter()
      .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
      .collect();
    assert!(names.contains(&"~$Offerta.docx".to_string()));
    assert!(names.contains(&"~$ferta.docx".to_string()));
    assert!(names.contains(&".~lock.Offerta.docx#".to_string()));
  }

  /// Scenario (Windows): a document held open without sharing, as Word does, is reported as
  /// locked after the short retries; the original and the backup folder are left as they were.
  #[cfg(windows)]
  #[test]
  fn a_file_open_elsewhere_is_reported_locked() {
    use std::os::windows::fs::OpenOptionsExt;
    let d = Tmp::new("apply-locked");
    let (source, dest, backups) = fixture(&d);
    let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&dest).unwrap();
    let req = Request {
      source: &source,
      destination: &dest,
      approved: None,
      backups: &backups,
      mode: Mode::Replace,
    };
    let err = apply(&req, &mut |_, _| Ok(())).unwrap_err();
    assert_eq!(err.code(), "file_locked", "{err:?}");
    drop(held);
    assert_eq!(read_doc(&dest), "old");
    assert_eq!(std::fs::read_dir(&backups).map(|r| r.count()).unwrap_or(0), 0);
    // An owner file still held by Office also counts; a stale one does not.
    let owner = d.0.join("Desktop/~$Offerta.docx");
    std::fs::write(&owner, "x").unwrap();
    assert!(!owner_file_open(&dest), "a stale owner file is ignored");
    let _office = std::fs::OpenOptions::new().read(true).share_mode(1).open(&owner).unwrap();
    assert!(owner_file_open(&dest));
  }
}
