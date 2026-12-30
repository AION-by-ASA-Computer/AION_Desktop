//! Text extraction for chat uploads: PDF, Word, Excel and PowerPoint.
//!
//! Role: pi's `read` tool cannot open these files, so when the user attaches one, `files_upload`
//! calls [`to_markdown`] to write a Markdown sidecar (`<name>.pdf.md`) next to it. The agent is
//! then pointed at the sidecar instead of the binary file.
//!
//! The conversion is done by a script of `python/aion_extract/`, one per [`Extractor`]:
//! `extract_pdf.py` (pymupdf4llm; AGPL, a deliberate project decision, see that folder's README)
//! and `extract_office.py` (permissive licences). The scripts are embedded in the binary and written
//! to `<app data>/extract/` on first use, so nothing has to be bundled as a resource. They run
//! through `uv` (`uv run --with pymupdf4llm==… --with pymupdf==…`, which keeps the packages in uv's
//! cache) and fall back to a `python3` that already has the packages. The uv used is, in order:
//! the one bundled with the app (`<resources>/uv/`), `AION_UV_BIN`, any `uv` found in the usual
//! install folders ([`crate::python::uv_candidates`]). uv's cache and its managed Python live in
//! `<app data>/python/`, shared with the agent's environments, so they are downloaded once.
//! pymupdf stays out of the agent's shared environment on purpose: `uv run --with` keeps it
//! confined to this one allowed use (CLAUDE.md, licences).
//! When nothing works the upload still succeeds and the caller just gets no sidecar: extraction
//! is an enhancement of the upload, never a reason to lose the file.
//!
//! Used by: [`crate::files::files_upload`] and, for the PDFs, `projects::extraction`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::exec_path;
use crate::python;

/// The PDF extractor's Python packages, pinned to exact versions on purpose:
/// - `pymupdf4llm` 0.3.4 is the last release that does not require `pymupdf_layout`, whose licence
///   forbids commercial use (CLAUDE.md). Newer releases pull it in, so an unpinned `uv run --with`
///   would silently break the licence constraint.
/// - `pymupdf` 1.28.2 is the recent release with wheels for all six supported platforms (Windows,
///   macOS and Linux, x64 and arm64); neighbouring versions miss some of them.
///
/// `python/aion_extract/extract_pdf.py` repeats the versions to guard the system-Python fallback,
/// and `scripts/check_project_constraints.py` fails CI if either place drifts.
const PYMUPDF4LLM_SPEC: &str = "pymupdf4llm==0.3.4";
const PYMUPDF_SPEC: &str = "pymupdf==1.28.2";

/// The Office extractor's packages (BSD / MIT), pinned like the others so that every user gets the
/// versions it was tried with. `extract_office.py` repeats them, under the same CI check.
const OFFICE_SPECS: &[&str] =
  &["mammoth==1.13.1", "markdownify==1.2.4", "openpyxl==3.1.5", "python-pptx==1.0.2"];

/// One of the scripts that turn a document into Markdown, with what it needs to run.
/// They all take `<input> <output.md>` and share the exit codes read by [`to_markdown`].
pub struct Extractor {
  /// File name of the script in the work folder.
  script_name: &'static str,
  /// The script, compiled in so it needs no resource bundling.
  source: &'static str,
  /// Packages `uv` provides to it.
  specs: &'static [&'static str],
  /// File written in the work folder after its first successful uv run: from then on uv's cache is
  /// warm and the short [`TIMEOUT`] applies. One per script: each has its own packages.
  pub ready_marker: &'static str,
}

/// PDF documents.
pub const PDF: Extractor = Extractor {
  script_name: "extract_pdf.py",
  source: include_str!("../../python/aion_extract/extract_pdf.py"),
  specs: &[PYMUPDF4LLM_SPEC, PYMUPDF_SPEC],
  ready_marker: ".pdf-deps-ready",
};

/// Word, Excel and PowerPoint documents in the current (zip) formats.
pub const OFFICE: Extractor = Extractor {
  script_name: "extract_office.py",
  source: include_str!("../../python/aion_extract/extract_office.py"),
  specs: OFFICE_SPECS,
  ready_marker: ".office-deps-ready",
};

/// The extractor for a document, by mime (PDF only: the browser reports it reliably) or extension;
/// `None` for every other file. The extensions are the ones `extract_office.py` converts, and the
/// ones the composer accepts (`isAttachableOffice` in `composer-settings.ts`).
pub fn extractor_for(name: &str, mime: &str) -> Option<&'static Extractor> {
  let extension = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
  match extension.as_str() {
    "docx" | "docm" | "xlsx" | "xlsm" | "pptx" | "pptm" => Some(&OFFICE),
    "pdf" => Some(&PDF),
    _ if mime.eq_ignore_ascii_case("application/pdf") => Some(&PDF),
    _ => None,
  }
}

/// Longest a conversion may take once uv has its packages. A huge PDF should not hold the upload
/// (and the chip's progress ring) forever; the file is kept either way.
const TIMEOUT: Duration = Duration::from_secs(120);

/// Longest the very first conversion may take: uv then also downloads a managed Python and the
/// wheels (about 30 MB), which can be slow on a poor connection.
const FIRST_USE_TIMEOUT: Duration = Duration::from_secs(600);

/// Why no text came out, in words the UI can show.
#[derive(Debug, PartialEq)]
pub enum ExtractError {
  /// No way to run Python packages on this machine (no usable `uv`, no `python3` with the pinned packages).
  NoRuntime,
  /// Password protected or damaged document.
  Unreadable,
  /// The document has no text: a scanned PDF, or an empty file.
  NoText,
  /// Took longer than [`TIMEOUT`].
  TimedOut,
  Other(String),
}

impl ExtractError {
  /// Stable code of the error, as the UI translates it (`text_error` of a chat upload, `error` of a
  /// project document): `no_runtime`, `unreadable`, `no_text`, `timeout`, `failed`.
  pub fn code(&self) -> &'static str {
    match self {
      ExtractError::NoRuntime => "no_runtime",
      ExtractError::Unreadable => "unreadable",
      ExtractError::NoText => "no_text",
      ExtractError::TimedOut => "timeout",
      ExtractError::Other(_) => "failed",
    }
  }
}

/// Writes the extractor script to `dir` (idempotent) and returns its path.
fn script_path(dir: &Path, extractor: &Extractor) -> std::io::Result<PathBuf> {
  std::fs::create_dir_all(dir)?;
  let path = dir.join(extractor.script_name);
  // Rewrite only when it differs, so an app update that changes the script takes effect.
  if std::fs::read_to_string(&path).ok().as_deref() != Some(extractor.source) {
    std::fs::write(&path, extractor.source)?;
  }
  Ok(path)
}

/// The uv bundled with the app, if this installation has one (see [`crate::python::bundled_uv`]).
pub fn bundled_uv(resource_dir: &Path) -> Option<PathBuf> {
  python::bundled_uv(resource_dir)
}

/// A command to try, and whether it goes through uv (which decides its timeout).
struct Attempt {
  cmd: Command,
  via_uv: bool,
}

/// Builds the `uv run` command for one uv executable. uv's cache and managed Python are the app's
/// own, shared with the agent's environments (`<data>/python/`, see [`python::apply_uv_state`]):
/// `work` is `<data>/extract`, so its parent is the app data folder.
fn uv_command(
  uv: &Path,
  work: &Path,
  specs: &[&str],
  script: &Path,
  src: &Path,
  dst: &Path,
) -> Command {
  let mut cmd = Command::new(uv);
  exec_path::prepare_child(&mut cmd);
  // --no-project: never pick up a pyproject.toml; --native-tls: corporate proxies (architecture doc).
  cmd.args(["run", "--quiet", "--no-project", "--native-tls"]);
  for spec in specs {
    cmd.args(["--with", spec]);
  }
  cmd.arg("python").arg(script).arg(src).arg(dst);
  python::apply_uv_state(&mut cmd, work.parent().unwrap_or(work));
  cmd.current_dir(work);
  cmd
}

/// The commands to try, in order: every available `uv` (it fetches the packages by itself), then
/// a `python3` that already has them.
fn candidates(
  uvs: &[PathBuf],
  work: &Path,
  specs: &[&str],
  script: &Path,
  src: &Path,
  dst: &Path,
) -> Vec<Attempt> {
  let mut attempts: Vec<Attempt> = uvs
    .iter()
    .map(|uv| Attempt { cmd: uv_command(uv, work, specs, script, src, dst), via_uv: true })
    .collect();
  let mut py = Command::new(if cfg!(windows) { "python" } else { "python3" });
  exec_path::prepare_child(&mut py);
  py.arg("-I").arg(script).arg(src).arg(dst);
  attempts.push(Attempt { cmd: py, via_uv: false });
  attempts
}

/// How long an attempt may run: a uv run with a cold cache downloads Python and wheels first.
fn timeout_for(via_uv: bool, deps_ready: bool) -> Duration {
  if via_uv && !deps_ready { FIRST_USE_TIMEOUT } else { TIMEOUT }
}

/// Runs one command with `timeout`; `Ok(code)` is the exit code.
fn run(mut cmd: Command, timeout: Duration) -> Result<i32, ExtractError> {
  cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
  let mut child = cmd.spawn().map_err(|_| ExtractError::NoRuntime)?;
  let began = Instant::now();
  loop {
    match child.try_wait() {
      Ok(Some(status)) => return Ok(status.code().unwrap_or(-1)),
      Ok(None) if began.elapsed() > timeout => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(ExtractError::TimedOut);
      }
      Ok(None) => std::thread::sleep(Duration::from_millis(50)),
      Err(e) => return Err(ExtractError::Other(e.to_string())),
    }
  }
}

/// Converts `src` to Markdown in `dst` with the given extractor (see [`extractor_for`]). `work_dir`
/// holds the scripts and their markers; `bundled_uv` is the uv shipped with the app, see [`bundled_uv`].
/// Blocking: call it from a blocking thread.
pub fn to_markdown(
  extractor: &Extractor,
  work_dir: &Path,
  bundled_uv: Option<PathBuf>,
  src: &Path,
  dst: &Path,
) -> Result<(), ExtractError> {
  let script = script_path(work_dir, extractor).map_err(|e| ExtractError::Other(e.to_string()))?;
  let uvs = python::uv_candidates(bundled_uv, &exec_path::search_dirs());
  let deps_ready = work_dir.join(extractor.ready_marker).is_file();
  let mut last = ExtractError::NoRuntime;
  for attempt in candidates(&uvs, work_dir, extractor.specs, &script, src, dst) {
    match run(attempt.cmd, timeout_for(attempt.via_uv, deps_ready)) {
      Ok(0) => {
        // From now on uv's cache is warm: the next run needs no long first-use allowance.
        if attempt.via_uv {
          let _ = std::fs::write(work_dir.join(extractor.ready_marker), "");
        }
        return Ok(());
      }
      Ok(3) => return Err(ExtractError::Unreadable),
      Ok(4) => return Err(ExtractError::NoText),
      // Any other code (typically "module not found" or "uv failed to fetch"): try the next one.
      Ok(code) => last = ExtractError::Other(format!("extractor exited with {code}")),
      Err(ExtractError::NoRuntime) => {}
      Err(e) => return Err(e),
    }
  }
  Err(last)
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: the embedded script is written once and rewritten only when it changed.
  #[test]
  fn script_is_written_and_refreshed() {
    let dir = std::env::temp_dir().join(format!("aion-extract-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for extractor in [&PDF, &OFFICE] {
      let path = script_path(&dir, extractor).unwrap();
      assert_eq!(std::fs::read_to_string(&path).unwrap(), extractor.source);
      std::fs::write(&path, "stale").unwrap();
      script_path(&dir, extractor).unwrap();
      assert_eq!(std::fs::read_to_string(&path).unwrap(), extractor.source);
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Scenario: each document goes to its extractor; old Office formats and other files to none.
  #[test]
  fn picks_the_extractor_of_a_document() {
    let script = |name: &str, mime: &str| extractor_for(name, mime).map(|e| e.script_name);
    for name in ["a.docx", "B.XLSX", "c.d.pptx", "m.xlsm"] {
      assert_eq!(script(name, ""), Some("extract_office.py"), "{name}");
    }
    assert_eq!(script("a.PDF", ""), Some("extract_pdf.py"));
    assert_eq!(script("scan", "application/pdf"), Some("extract_pdf.py"));
    for name in ["a.doc", "a.xls", "a.txt", "docx", ""] {
      assert_eq!(script(name, ""), None, "{name}");
    }
  }

  /// Scenario: the uv command line pins both packages to exact versions, never mentions
  /// `pymupdf_layout`, keeps uv's state in the app data folder, and Python comes last.
  #[test]
  fn uv_command_pins_the_packages_and_is_followed_by_python() {
    let work = Path::new("/data/extract");
    let uvs = vec![PathBuf::from("/app/uv/uv")];
    let list = candidates(
      &uvs,
      work,
      PDF.specs,
      Path::new("/data/extract/x.py"),
      Path::new("a.pdf"),
      Path::new("a.md"),
    );
    assert_eq!(list.len(), 2);
    assert!(list[0].via_uv && !list[1].via_uv);
    let uv = &list[0].cmd;
    let args: Vec<String> = uv.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    assert!(args.windows(2).any(|w| w == ["--with", "pymupdf4llm==0.3.4"]), "{args:?}");
    assert!(args.windows(2).any(|w| w == ["--with", "pymupdf==1.28.2"]), "{args:?}");
    assert!(args.iter().all(|a| !a.contains("layout")), "{args:?}");
    let env =
      |k: &str| uv.get_envs().find(|(name, _)| *name == k).and_then(|(_, v)| v.map(PathBuf::from));
    // Shared with the agent's environments: `<data>/python/`, next to `<data>/extract`.
    assert_eq!(env("UV_CACHE_DIR"), Some(PathBuf::from("/data/python/uv-cache")));
    assert_eq!(env("UV_PYTHON_INSTALL_DIR"), Some(PathBuf::from("/data/python/uv-python")));
  }

  /// Scenario: only a uv run whose cache is cold gets the long first-use allowance.
  #[test]
  fn first_uv_run_gets_the_long_timeout() {
    assert_eq!(timeout_for(true, false), FIRST_USE_TIMEOUT);
    assert_eq!(timeout_for(true, true), TIMEOUT);
    assert_eq!(timeout_for(false, false), TIMEOUT);
  }

  /// Scenario: a real PDF becomes Markdown with its text. Skipped when neither `uv` nor a Python
  /// with pymupdf4llm is available (the extractor needs the network on its first run).
  #[test]
  #[ignore = "needs uv or python with pymupdf4llm, and the network the first time"]
  fn extracts_text_from_a_real_pdf() {
    let dir = std::env::temp_dir().join(format!("aion-extract-real-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let pdf = dir.join("t.pdf");
    std::fs::write(&pdf, MINI_PDF).unwrap();
    let out = dir.join("t.pdf.md");
    to_markdown(&PDF, &dir.join("x"), None, &pdf, &out).unwrap();
    assert!(std::fs::read_to_string(&out).unwrap().contains("Hello AION PDF"));
    // A file that is not a PDF is reported as unreadable, not as a crash.
    let bad = dir.join("bad.pdf");
    std::fs::write(&bad, "not a pdf").unwrap();
    assert_eq!(
      to_markdown(&PDF, &dir.join("x"), None, &bad, &dir.join("bad.md")),
      Err(ExtractError::Unreadable)
    );
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Scenario: a real Word file becomes Markdown with its text, through uv, in a folder with spaces
  /// and accents; one that is not an Office file (or has a password) is unreadable.
  #[test]
  #[ignore = "needs uv, and the network the first time"]
  fn extracts_text_from_a_real_word_file() {
    let dir = std::env::temp_dir().join(format!("aion extract è {}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let docx = dir.join("Offerta è.docx");
    write_word(&docx, "Ciao AION");
    let out = dir.join("Offerta è.docx.md");
    to_markdown(&OFFICE, &dir.join("x"), None, &docx, &out).unwrap();
    assert!(std::fs::read_to_string(&out).unwrap().contains("Ciao AION"));
    let bad = dir.join("bad.docx");
    std::fs::write(&bad, "not a zip").unwrap();
    assert_eq!(
      to_markdown(&OFFICE, &dir.join("x"), None, &bad, &dir.join("bad.md")),
      Err(ExtractError::Unreadable)
    );
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// The smallest Word file the libraries accept: one paragraph, no styles.
  fn write_word(path: &Path, text: &str) {
    use std::io::Write;
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    let body = format!(
      r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"#
    );
    let parts = [
      (
        "[Content_Types].xml",
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
      ),
      (
        "_rels/.rels",
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
      ),
      ("word/document.xml", body.as_str()),
    ];
    for (name, content) in parts {
      zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
      zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
  }

  /// A one-page PDF with the text "Hello AION PDF" (hand-written, xref offsets computed by pymupdf's
  /// tolerant parser on open).
  const MINI_PDF: &[u8] = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 20 100 Td (Hello AION PDF) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Size 6/Root 1 0 R>>\n%%EOF";
}
