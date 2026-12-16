//! PDF text extraction for chat uploads.
//!
//! Role: pi's `read` tool cannot open a PDF, so when the user attaches one, `files_upload` calls
//! [`pdf_to_markdown`] to write a Markdown sidecar (`<name>.pdf.md`) next to it. The agent is then
//! pointed at the sidecar instead of the binary file.
//!
//! The conversion is done by `python/aion_extract/extract_pdf.py` (pymupdf4llm; AGPL, a deliberate
//! project decision, see that folder's README). The script is embedded in the binary and written
//! to `<app data>/extract/` on first use, so nothing has to be bundled as a resource. It runs
//! through `uv` (`uv run --with pymupdf4llm`, which keeps the packages in uv's cache) and falls
//! back to a `python3` that already has the packages. When neither works the upload still succeeds
//! and the caller just gets no sidecar: extraction is an enhancement of the upload, never a reason
//! to lose the file.
//!
//! Used by: [`crate::files::files_upload`].

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The extractor, compiled in so it needs no resource bundling.
const SCRIPT: &str = include_str!("../../python/aion_extract/extract_pdf.py");

/// Longest a conversion may take. A huge PDF should not hold the upload (and the chip's progress
/// ring) forever; the file is kept either way.
const TIMEOUT: Duration = Duration::from_secs(120);

/// Why no text came out, in words the UI can show.
#[derive(Debug, PartialEq)]
pub enum ExtractError {
  /// No way to run Python packages on this machine (no `uv`, no `python3` with pymupdf4llm).
  NoRuntime,
  /// Password protected or damaged PDF.
  Unreadable,
  /// The PDF has pages but no text layer (a scan).
  NoText,
  /// Took longer than [`TIMEOUT`].
  TimedOut,
  Other(String),
}

/// Writes the extractor script to `dir` (idempotent) and returns its path.
fn script_path(dir: &Path) -> std::io::Result<PathBuf> {
  std::fs::create_dir_all(dir)?;
  let path = dir.join("extract_pdf.py");
  // Rewrite only when it differs, so an app update that changes the script takes effect.
  if std::fs::read_to_string(&path).ok().as_deref() != Some(SCRIPT) {
    std::fs::write(&path, SCRIPT)?;
  }
  Ok(path)
}

/// The commands to try, in order: `uv` first (it fetches pymupdf4llm by itself), then `python3`.
fn candidates(script: &Path, src: &Path, dst: &Path) -> Vec<Command> {
  let mut uv = Command::new("uv");
  uv.args(["run", "--quiet", "--with", "pymupdf4llm", "python"]);
  uv.arg(script).arg(src).arg(dst);
  let mut py = Command::new(if cfg!(windows) { "python" } else { "python3" });
  py.arg("-I").arg(script).arg(src).arg(dst);
  vec![uv, py]
}

/// Runs one command with the [`TIMEOUT`]; `Ok(code)` is the exit code.
fn run(mut cmd: Command) -> Result<i32, ExtractError> {
  cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
  let mut child = cmd.spawn().map_err(|_| ExtractError::NoRuntime)?;
  let began = Instant::now();
  loop {
    match child.try_wait() {
      Ok(Some(status)) => return Ok(status.code().unwrap_or(-1)),
      Ok(None) if began.elapsed() > TIMEOUT => {
        let _ = child.kill();
        let _ = child.wait();
        return Err(ExtractError::TimedOut);
      }
      Ok(None) => std::thread::sleep(Duration::from_millis(50)),
      Err(e) => return Err(ExtractError::Other(e.to_string())),
    }
  }
}

/// Converts `src` (a PDF) to Markdown in `dst`. `work_dir` holds the extractor script.
/// Blocking: call it from a blocking thread.
pub fn pdf_to_markdown(work_dir: &Path, src: &Path, dst: &Path) -> Result<(), ExtractError> {
  let script = script_path(work_dir).map_err(|e| ExtractError::Other(e.to_string()))?;
  let mut last = ExtractError::NoRuntime;
  for cmd in candidates(&script, src, dst) {
    match run(cmd) {
      Ok(0) => return Ok(()),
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
    let path = script_path(&dir).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), SCRIPT);
    std::fs::write(&path, "stale").unwrap();
    script_path(&dir).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), SCRIPT);
    let _ = std::fs::remove_dir_all(&dir);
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
    pdf_to_markdown(&dir.join("x"), &pdf, &out).unwrap();
    assert!(std::fs::read_to_string(&out).unwrap().contains("Hello AION PDF"));
    // A file that is not a PDF is reported as unreadable, not as a crash.
    let bad = dir.join("bad.pdf");
    std::fs::write(&bad, "not a pdf").unwrap();
    assert_eq!(
      pdf_to_markdown(&dir.join("x"), &bad, &dir.join("bad.md")),
      Err(ExtractError::Unreadable)
    );
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// A one-page PDF with the text "Hello AION PDF" (hand-written, xref offsets computed by pymupdf's
  /// tolerant parser on open).
  const MINI_PDF: &[u8] = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 20 100 Td (Hello AION PDF) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Size 6/Root 1 0 R>>\n%%EOF";
}
