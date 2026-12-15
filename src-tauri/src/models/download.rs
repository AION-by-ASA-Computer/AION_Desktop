//! Resumable, verified downloads of GGUF files from Hugging Face.
//!
//! Role: implements "Download: barra di avanzamento, pausa e ripresa, verifica dell'hash"
//! (docs/architettura.md, "Modelli locali: schermate"). The UI only sends a `model_id` and a
//! `quant_id`; the shell resolves the URL, the destination path and the expected SHA-256 from
//! the embedded [`Catalog`], so a compromised WebView can neither fetch an arbitrary URL nor
//! write outside the models folder (same principle as the provider-key map in `secrets.rs`).
//!
//! How a download works:
//! * the URL pins the catalog's commit hash (`/resolve/<revision>/<file>`), so the bytes cannot
//!   change under us;
//! * data goes to `<file>.part`; an interrupted or paused download resumes with an HTTP `Range`
//!   request from the size of that file;
//! * when all bytes arrived the whole file is hashed and compared with the catalog SHA-256;
//!   only a verified file is renamed to its final name, so "file present" means "file valid";
//! * `HF_ENDPOINT` (the Hugging Face standard variable) selects a mirror, and the system proxy /
//!   `HTTPS_PROXY` are honoured by the HTTP client (docs: "rispettano proxy e mirror").
//!
//! Progress is pushed to the UI as the Tauri event `models://download` (no polling).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

use super::catalog::{Model, Quant};

/// Name of the event carrying [`Progress`] to the UI.
pub const EVENT: &str = "models://download";
/// Default Hugging Face endpoint; overridden by `HF_ENDPOINT` for mirrors.
const DEFAULT_ENDPOINT: &str = "https://huggingface.co";
/// Minimum interval between progress events: enough for a smooth bar, cheap for the WebView.
const EMIT_EVERY: Duration = Duration::from_millis(250);
/// Why a running download was told to stop (stored in an [`AtomicU8`]).
const RUN: u8 = 0;
const PAUSE: u8 = 1;
const CANCEL: u8 = 2;

/// Lifecycle of one download, as shown by the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
  Downloading,
  Paused,
  Verifying,
  Done,
  Failed,
  Cancelled,
}

/// Snapshot of a download, sent in every `models://download` event and by `models_download_status`.
#[derive(Debug, Clone, Serialize)]
pub struct Progress {
  pub model_id: String,
  pub quant_id: String,
  pub state: State,
  pub downloaded_bytes: u64,
  pub total_bytes: u64,
  /// Failure reason, English text (the UI shows it as is). Set only in [`State::Failed`].
  pub error: Option<String>,
}

struct Job {
  stop: Arc<AtomicU8>,
  progress: Progress,
}

/// Registry of the downloads of this app run. Managed as Tauri state.
#[derive(Default)]
pub struct DownloadManager {
  jobs: Mutex<HashMap<String, Job>>,
}

fn key(model_id: &str, quant_id: &str) -> String {
  format!("{model_id}/{quant_id}")
}

/// Final location of a quant: `<models_dir>/<model_id>/<file>`. The file name comes from the
/// catalog (validated by its unit test to contain no separators), never from the UI.
pub fn final_path(models_dir: &Path, model: &Model, quant: &Quant) -> PathBuf {
  models_dir.join(&model.id).join(&quant.file)
}

fn part_path(final_path: &Path) -> PathBuf {
  let mut name = final_path.file_name().unwrap_or_default().to_os_string();
  name.push(".part");
  final_path.with_file_name(name)
}

/// True when the verified file is on disk. Verified files only ever get their final name, so a
/// size match is enough here (a cheap check the UI can do on every refresh).
pub fn is_installed(models_dir: &Path, model: &Model, quant: &Quant) -> bool {
  std::fs::metadata(final_path(models_dir, model, quant)).is_ok_and(|m| m.len() == quant.size_bytes)
}

/// Download URL for a quant, pinned to the catalog's commit.
pub fn download_url(endpoint: &str, model: &Model, quant: &Quant) -> String {
  format!(
    "{}/{}/resolve/{}/{}",
    endpoint.trim_end_matches('/'),
    model.source.repo,
    model.source.revision,
    quant.file
  )
}

/// Endpoint from `HF_ENDPOINT`, else the public Hugging Face. Only http(s) values are accepted.
pub fn endpoint() -> String {
  match std::env::var("HF_ENDPOINT") {
    Ok(v) if v.starts_with("https://") || v.starts_with("http://") => v,
    _ => DEFAULT_ENDPOINT.to_owned(),
  }
}

/// SHA-256 (lower-case hex) of a file, streamed in 1 MiB blocks. Blocking: run it with
/// `spawn_blocking` (a 20 GB model takes tens of seconds).
pub fn sha256_file(path: &Path) -> std::io::Result<String> {
  use std::io::Read;
  let mut file = std::fs::File::open(path)?;
  let mut hasher = Sha256::new();
  let mut buf = vec![0u8; 1 << 20];
  loop {
    let n = file.read(&mut buf)?;
    if n == 0 {
      break;
    }
    hasher.update(&buf[..n]);
  }
  Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Result of the transfer part of a download.
#[derive(Debug, PartialEq, Eq)]
pub enum Transfer {
  /// All bytes are in the `.part` file.
  Complete,
  /// Stopped on request; the `.part` file is kept (pause) or removed by the caller (cancel).
  Stopped,
}

/// Streams `url` into `part`, resuming from the file's current size with an HTTP `Range`
/// request. Independent of Tauri so it can be tested against a local server.
///
/// `on_progress(downloaded, total)` is called at most every [`EMIT_EVERY`]. `stop` is polled
/// between chunks. Returns an error text for network/IO failures and unexpected statuses.
pub async fn fetch_to_part(
  client: &reqwest::Client,
  url: &str,
  part: &Path,
  expected_size: u64,
  stop: &AtomicU8,
  mut on_progress: impl FnMut(u64, u64),
) -> Result<Transfer, String> {
  // Resume point. A part file larger than the expected size is garbage: start over.
  let mut have = tokio::fs::metadata(part).await.map(|m| m.len()).unwrap_or(0);
  if have > expected_size {
    let _ = tokio::fs::remove_file(part).await;
    have = 0;
  }
  if have == expected_size {
    return Ok(Transfer::Complete); // everything was already downloaded, only verification is left
  }

  let mut req = client.get(url);
  if have > 0 {
    req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
  }
  let resp = req.send().await.map_err(|e| describe_http_error(&e))?;
  let status = resp.status();
  let append = match status.as_u16() {
    206 => true,
    // The server ignored Range (or this is a fresh download): it sends the whole file.
    200 => false,
    407 => return Err("proxy authentication required (HTTP 407): check your system proxy credentials or HTTPS_PROXY".into()),
    401 | 403 => return Err(format!("access denied by the server (HTTP {status}): the model may require accepting its license on Hugging Face")),
    404 => return Err("file not found on Hugging Face (HTTP 404)".into()),
    _ => return Err(format!("unexpected response from the server: HTTP {status}")),
  };
  if !append {
    have = 0;
  }

  let mut file = tokio::fs::OpenOptions::new()
    .create(true)
    .write(true)
    .append(append)
    .truncate(!append)
    .open(part)
    .await
    .map_err(|e| format!("cannot write {}: {e}", part.display()))?;

  let mut downloaded = have;
  let mut last_emit = Instant::now() - EMIT_EVERY;
  let mut stream = resp.bytes_stream();
  while let Some(chunk) = stream.next().await {
    if stop.load(Ordering::Relaxed) != RUN {
      file.flush().await.ok();
      return Ok(Transfer::Stopped);
    }
    let chunk = chunk.map_err(|e| describe_http_error(&e))?;
    file.write_all(&chunk).await.map_err(|e| format!("disk write failed: {e}"))?;
    downloaded += chunk.len() as u64;
    if last_emit.elapsed() >= EMIT_EVERY {
      on_progress(downloaded, expected_size);
      last_emit = Instant::now();
    }
  }
  file.flush().await.map_err(|e| format!("disk write failed: {e}"))?;
  on_progress(downloaded, expected_size);
  if downloaded != expected_size {
    // Connection closed early: keep the part file so "resume" continues from here.
    return Err(format!("download interrupted at {downloaded} of {expected_size} bytes"));
  }
  Ok(Transfer::Complete)
}

/// Turns a reqwest error into a message that names the useful cause (proxy, DNS, TLS...).
fn describe_http_error(e: &reqwest::Error) -> String {
  let mut msg = e.to_string();
  let mut src = std::error::Error::source(e);
  while let Some(cause) = src {
    msg.push_str(": ");
    msg.push_str(&cause.to_string());
    src = cause.source();
  }
  if msg.to_ascii_lowercase().contains("proxy") && msg.contains("407") {
    return "proxy authentication required (HTTP 407): check your system proxy credentials or HTTPS_PROXY".into();
  }
  msg
}

fn build_client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .user_agent(concat!("AION-Desktop/", env!("CARGO_PKG_VERSION")))
    .connect_timeout(Duration::from_secs(30))
    // No overall timeout (models are many GB), but a stalled connection must not hang forever.
    .read_timeout(Duration::from_secs(60))
    .build()
    .map_err(|e| format!("cannot create the HTTP client: {e}"))
}

impl DownloadManager {
  /// Current progress of every download started in this run.
  pub fn statuses(&self) -> Vec<Progress> {
    self.jobs.lock().unwrap().values().map(|j| j.progress.clone()).collect()
  }

  fn set(&self, app: &AppHandle, p: Progress) {
    if let Some(job) = self.jobs.lock().unwrap().get_mut(&key(&p.model_id, &p.quant_id)) {
      job.progress = p.clone();
    }
    // A failed emit only means the window is closed: the state is still kept for later.
    let _ = app.emit(EVENT, p);
  }

  /// Starts (or resumes) a download. Returns an error when one is already running for the same
  /// quant or when the disk cannot hold the remaining bytes. The transfer runs in the background
  /// and reports through `models://download`.
  pub fn start(
    self: &Arc<Self>,
    app: AppHandle,
    models_dir: PathBuf,
    model: Model,
    quant: Quant,
    free_disk_bytes: u64,
  ) -> Result<(), String> {
    let k = key(&model.id, &quant.id);
    let dest = final_path(&models_dir, &model, &quant);
    let part = part_path(&dest);
    let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0).min(quant.size_bytes);

    // Disk preflight on the REMAINING bytes, keeping 1 GiB free for the system.
    let remaining = quant.size_bytes - have;
    if remaining + (1 << 30) > free_disk_bytes {
      return Err(format!(
        "not enough disk space: {remaining} bytes needed, {free_disk_bytes} free"
      ));
    }

    let stop = Arc::new(AtomicU8::new(RUN));
    {
      let mut jobs = self.jobs.lock().unwrap();
      if let Some(job) = jobs.get(&k)
        && matches!(job.progress.state, State::Downloading | State::Verifying)
      {
        return Err("this download is already running".into());
      }
      jobs.insert(
        k,
        Job {
          stop: stop.clone(),
          progress: Progress {
            model_id: model.id.clone(),
            quant_id: quant.id.clone(),
            state: State::Downloading,
            downloaded_bytes: have,
            total_bytes: quant.size_bytes,
            error: None,
          },
        },
      );
    }

    let manager = self.clone();
    tauri::async_runtime::spawn(async move {
      let mk = |state, downloaded, error| Progress {
        model_id: model.id.clone(),
        quant_id: quant.id.clone(),
        state,
        downloaded_bytes: downloaded,
        total_bytes: quant.size_bytes,
        error,
      };
      let outcome = manager.run(&app, &model, &quant, &dest, &part, &stop).await;
      let last = match outcome {
        Ok(state) => mk(state, if state == State::Done { quant.size_bytes } else { have_on_disk(&part) }, None),
        Err(e) => mk(State::Failed, have_on_disk(&part), Some(e)),
      };
      manager.set(&app, last);
    });
    Ok(())
  }

  /// Transfer + verification + final rename for one quant. Returns the terminal [`State`].
  async fn run(
    &self,
    app: &AppHandle,
    model: &Model,
    quant: &Quant,
    dest: &Path,
    part: &Path,
    stop: &AtomicU8,
  ) -> Result<State, String> {
    if let Some(dir) = dest.parent() {
      tokio::fs::create_dir_all(dir).await.map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    }
    let client = build_client()?;
    let url = download_url(&endpoint(), model, quant);
    let (m, q) = (model.id.clone(), quant.id.clone());
    let total = quant.size_bytes;

    let transfer = fetch_to_part(&client, &url, part, total, stop, |done, total| {
      self.set(
        app,
        Progress { model_id: m.clone(), quant_id: q.clone(), state: State::Downloading, downloaded_bytes: done, total_bytes: total, error: None },
      );
    })
    .await?;

    if transfer == Transfer::Stopped {
      return Ok(match stop.load(Ordering::Relaxed) {
        CANCEL => {
          let _ = tokio::fs::remove_file(part).await;
          State::Cancelled
        }
        _ => State::Paused,
      });
    }

    // All bytes arrived: verify the whole file before it gets its final name.
    self.set(
      app,
      Progress { model_id: m.clone(), quant_id: q.clone(), state: State::Verifying, downloaded_bytes: total, total_bytes: total, error: None },
    );
    let part_owned = part.to_path_buf();
    let digest = tauri::async_runtime::spawn_blocking(move || sha256_file(&part_owned))
      .await
      .map_err(|e| format!("verification task failed: {e}"))?
      .map_err(|e| format!("cannot read the downloaded file: {e}"))?;
    if !digest.eq_ignore_ascii_case(&quant.sha256) {
      // Corrupted or tampered: never keep it, and never resume from it.
      let _ = tokio::fs::remove_file(part).await;
      return Err("the downloaded file failed the SHA-256 check and was deleted; try again".into());
    }
    tokio::fs::rename(part, dest).await.map_err(|e| format!("cannot finalize the file: {e}"))?;
    Ok(State::Done)
  }

  /// Asks a running download to stop and keep its partial file (resume later with `start`).
  pub fn pause(&self, model_id: &str, quant_id: &str) {
    if let Some(job) = self.jobs.lock().unwrap().get(&key(model_id, quant_id)) {
      job.stop.store(PAUSE, Ordering::Relaxed);
    }
  }

  /// Asks a running download to stop and delete its partial file.
  pub fn cancel(&self, model_id: &str, quant_id: &str) {
    if let Some(job) = self.jobs.lock().unwrap().get(&key(model_id, quant_id)) {
      job.stop.store(CANCEL, Ordering::Relaxed);
    }
  }
}

fn have_on_disk(part: &Path) -> u64 {
  std::fs::metadata(part).map(|m| m.len()).unwrap_or(0)
}

/// Deletes an installed model file (and any leftover partial file). Removes the model folder
/// when it becomes empty. Missing files are not an error.
pub fn delete_files(models_dir: &Path, model: &Model, quant: &Quant) -> std::io::Result<()> {
  let dest = final_path(models_dir, model, quant);
  for p in [dest.clone(), part_path(&dest)] {
    match std::fs::remove_file(&p) {
      Ok(()) => {}
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
      Err(e) => return Err(e),
    }
  }
  if let Some(dir) = dest.parent() {
    let _ = std::fs::remove_dir(dir); // fails (and is ignored) when other quants remain
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use tokio::io::AsyncReadExt;
  use tokio::net::TcpListener;

  fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("aion-dl-test-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
  }

  /// Minimal HTTP/1.1 server serving `body`; honours `Range: bytes=N-` unless `ignore_range`.
  /// Handles one connection per request, `requests` times. Returns the base URL.
  async fn serve(body: Vec<u8>, ignore_range: bool, requests: usize) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
      for _ in 0..requests {
        let (mut sock, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 4096];
        let n = sock.read(&mut buf).await.unwrap();
        let req = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
        let start = req
          .lines()
          .find_map(|l| l.strip_prefix("range: bytes="))
          .and_then(|r| r.trim_end_matches('-').trim().parse::<usize>().ok())
          .filter(|_| !ignore_range);
        let (status, slice) = match start {
          Some(s) => ("206 Partial Content", &body[s..]),
          None => ("200 OK", &body[..]),
        };
        let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", slice.len());
        sock.write_all(head.as_bytes()).await.unwrap();
        sock.write_all(slice).await.unwrap();
        let _ = sock.shutdown().await;
      }
    });
    format!("http://{addr}/file.gguf")
  }

  fn sample(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
  }

  /// SHA-256 helper against the well-known digest of "abc".
  #[test]
  fn sha256_known_vector() {
    let d = temp_dir("sha");
    let f = d.join("abc");
    std::fs::write(&f, b"abc").unwrap();
    assert_eq!(sha256_file(&f).unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  }

  /// A fresh download writes every byte to the part file and reports completion.
  #[tokio::test]
  async fn fresh_download_completes() {
    let body = sample(300_000);
    let url = serve(body.clone(), false, 1).await;
    let d = temp_dir("fresh");
    let part = d.join("f.part");
    let stop = AtomicU8::new(RUN);
    let r = fetch_to_part(&reqwest::Client::new(), &url, &part, body.len() as u64, &stop, |_, _| {}).await;
    assert_eq!(r, Ok(Transfer::Complete));
    assert_eq!(std::fs::read(&part).unwrap(), body);
  }

  /// Resume: with the first 100,000 bytes already in the part file the client sends `Range`,
  /// the server answers 206 and the final file equals the whole body (no duplicated bytes).
  #[tokio::test]
  async fn resumes_with_range_request() {
    let body = sample(300_000);
    let url = serve(body.clone(), false, 1).await;
    let d = temp_dir("resume");
    let part = d.join("f.part");
    std::fs::write(&part, &body[..100_000]).unwrap();
    let stop = AtomicU8::new(RUN);
    let r = fetch_to_part(&reqwest::Client::new(), &url, &part, body.len() as u64, &stop, |_, _| {}).await;
    assert_eq!(r, Ok(Transfer::Complete));
    assert_eq!(std::fs::read(&part).unwrap(), body);
  }

  /// A server that ignores `Range` and replies 200 with the whole file must not corrupt the
  /// result: the client restarts from zero instead of appending the full body to the old part.
  #[tokio::test]
  async fn server_ignoring_range_restarts_cleanly() {
    let body = sample(200_000);
    let url = serve(body.clone(), true, 1).await;
    let d = temp_dir("norange");
    let part = d.join("f.part");
    std::fs::write(&part, &body[..50_000]).unwrap();
    let stop = AtomicU8::new(RUN);
    let r = fetch_to_part(&reqwest::Client::new(), &url, &part, body.len() as u64, &stop, |_, _| {}).await;
    assert_eq!(r, Ok(Transfer::Complete));
    assert_eq!(std::fs::read(&part).unwrap(), body);
  }

  /// A stop requested before the transfer starts leaves the part file untouched (pause).
  #[tokio::test]
  async fn stop_flag_pauses_and_keeps_partial_file() {
    let body = sample(200_000);
    let url = serve(body.clone(), false, 1).await;
    let d = temp_dir("pause");
    let part = d.join("f.part");
    let stop = AtomicU8::new(PAUSE);
    let r = fetch_to_part(&reqwest::Client::new(), &url, &part, body.len() as u64, &stop, |_, _| {}).await;
    assert_eq!(r, Ok(Transfer::Stopped));
  }

  /// The URL pins the commit and uses the catalog file name; a trailing slash on the mirror
  /// endpoint is harmless.
  #[test]
  fn url_is_pinned_to_revision() {
    let c = super::super::catalog::Catalog::embedded();
    let m = c.model("qwen3-8b").unwrap();
    let q = m.quant("Q4_K_M").unwrap();
    let url = download_url("https://mirror.example/", m, q);
    assert_eq!(
      url,
      format!("https://mirror.example/unsloth/Qwen3-8B-GGUF/resolve/{}/Qwen3-8B-Q4_K_M.gguf", m.source.revision)
    );
  }

  /// Installed detection requires the exact size, and delete removes file and empty folder.
  #[test]
  fn installed_detection_and_delete() {
    let c = super::super::catalog::Catalog::embedded();
    let m = c.model("llama-3.2-3b-instruct").unwrap();
    let q = &m.quants[0];
    let dir = temp_dir("inst");
    assert!(!is_installed(&dir, m, q));
    let f = final_path(&dir, m, q);
    std::fs::create_dir_all(f.parent().unwrap()).unwrap();
    std::fs::write(&f, b"too short").unwrap();
    assert!(!is_installed(&dir, m, q), "a wrong size must not count as installed");
    let file = std::fs::File::create(&f).unwrap();
    file.set_len(q.size_bytes).unwrap(); // sparse file of the exact size
    assert!(is_installed(&dir, m, q));
    delete_files(&dir, m, q).unwrap();
    assert!(!f.exists() && !f.parent().unwrap().exists());
  }
}
