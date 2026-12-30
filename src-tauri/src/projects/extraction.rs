//! Background queue that extracts the text of the PDFs of the project folders.
//!
//! Role: a scan ([`super::disk::scan`]) finds PDFs whose text is missing or stale; they are queued
//! here and converted ONE AT A TIME on a worker thread (each conversion starts a Python process
//! through `crate::extract::to_markdown`, which is heavy: running several at once would slow
//! the machine and the chat). The scan asks [`ExtractQueue::is_busy`] so a PDF in the queue is
//! reported as `processing` and never queued twice. Nothing waits on the queue: the next scan (the
//! project page polls it, every turn runs one) shows the result.
//!
//! Managed as Tauri state (`lib.rs`); used by [`super::commands::project_scan`] and
//! [`super::active::write_active_project`].

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager};

use super::disk;

/// Where the extractor runs: its work folder (script and uv cache) and the uv shipped with the app.
#[derive(Clone)]
pub struct ExtractEnv {
  pub work_dir: PathBuf,
  pub bundled_uv: Option<PathBuf>,
}

impl ExtractEnv {
  /// The same environment as the PDF uploads of the chats (`files::attach_pdf_text`).
  pub fn from_app(app: &AppHandle) -> Option<Self> {
    let work_dir = app.path().app_data_dir().ok()?.join("extract");
    let bundled_uv = app.path().resource_dir().ok().and_then(|d| crate::extract::bundled_uv(&d));
    Some(ExtractEnv { work_dir, bundled_uv })
  }
}

/// One PDF to convert: the project folder and the path relative to it.
struct Job {
  env: ExtractEnv,
  root: PathBuf,
  rel: String,
}

#[derive(Default)]
struct Inner {
  jobs: VecDeque<Job>,
  /// Absolute paths queued or being converted.
  busy: HashSet<PathBuf>,
  /// A worker thread is running (it exits when the queue is empty).
  working: bool,
}

/// The queue (Tauri state). Cloning shares it.
#[derive(Clone, Default)]
pub struct ExtractQueue {
  inner: Arc<Mutex<Inner>>,
}

impl ExtractQueue {
  /// Whether the PDF at `abs` is queued or being converted.
  pub fn is_busy(&self, abs: &Path) -> bool {
    self.inner.lock().map(|i| i.busy.contains(abs)).unwrap_or(false)
  }

  /// Queues the PDFs `rels` of the folder `root` (already queued ones are skipped) and starts the
  /// worker when it is not running.
  pub fn enqueue(&self, env: &ExtractEnv, root: &Path, rels: Vec<String>) {
    if rels.is_empty() {
      return;
    }
    let Ok(mut inner) = self.inner.lock() else { return };
    for rel in rels {
      if inner.busy.insert(root.join(&rel)) {
        inner.jobs.push_back(Job { env: env.clone(), root: root.to_path_buf(), rel });
      }
    }
    if !inner.working && !inner.jobs.is_empty() {
      inner.working = true;
      let queue = self.clone();
      std::thread::spawn(move || queue.work());
    }
  }

  /// Worker loop: converts the jobs in order until the queue is empty.
  fn work(&self) {
    loop {
      let job = {
        let Ok(mut inner) = self.inner.lock() else { return };
        match inner.jobs.pop_front() {
          Some(job) => job,
          None => {
            inner.working = false;
            return;
          }
        }
      };
      let env = job.env.clone();
      let convert = |src: &Path, dst: &Path| {
        crate::extract::to_markdown(
          &crate::extract::PDF,
          &env.work_dir,
          env.bundled_uv.clone(),
          src,
          dst,
        )
        .map_err(|e| e.code().to_string())
      };
      // A folder removed or a file deleted meanwhile is not an error worth more than a log line.
      if let Err(e) = disk::extract_pdf(&job.root, &job.rel, &convert) {
        // No file name in the log: it is user content.
        log::warn!("project document extraction failed: {}", e.code);
      }
      if let Ok(mut inner) = self.inner.lock() {
        inner.busy.remove(&job.root.join(&job.rel));
      }
    }
  }
}
