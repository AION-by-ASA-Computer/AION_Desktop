//! Lifecycle of the local inference engine (llama.cpp, oMLX or Strata).
//!
//! Role: starts the engine the model needs, waits until it answers, keeps its recent log, reports
//! every state change to the UI, and stops it. The shell is the only owner of the engine
//! (docs/architettura.md, "Il backend locale deve avere un unico proprietario"): it is stopped when
//! the model is stopped, replaced, or the app exits. Only one engine runs at a time, so starting a
//! model for a different engine first stops the current one: this is how the app "switches" engine.
//!
//! How each engine is run:
//! * llama.cpp: `llama-server` is our child process, answering `/health`.
//! * oMLX: `omlx serve` is our child process, serving every MLX folder of the models directory;
//!   ready when `/v1/models` answers.
//! * Strata: `strata launch` is a launcher that downloads the model files if needed, starts the
//!   Strata server in the background and exits. The server is therefore NOT our child: we stop it
//!   with `strata launch --stop` and watch it through its `/health`.
//!
//! Security: the server binds `127.0.0.1` only, on a random free port, and requires a random
//! API key generated at each start and kept in memory (never written to disk, per CLAUDE.md
//! "Secrets"): another local process cannot use the model without it. The engine reaches pi as one
//! custom OpenAI-compatible provider (`aion-local`) whose key is passed in `AION_LOCAL_API_KEY`
//! (see [`RuntimeManager::pi_env`] and [`RuntimeManager::local_provider`]).
//!
//! The core is independent of Tauri: state changes go through an `emit` callback, so the
//! lifecycle is tested against fake engine scripts.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use super::engines::Engine;
use crate::exec_path::prepare_child;

/// Event carrying a [`RuntimeStatus`] to the UI on every state change.
pub const EVENT: &str = "models://runtime";
/// How long an engine gets to load the model before the start is declared failed. Large models on
/// slow disks need minutes; 5 minutes covers a 30 GB file from a spinning disk.
const START_TIMEOUT: Duration = Duration::from_secs(300);
/// Strata's launcher may first download the model (tens of GB) and tune it, so its first start
/// is allowed hours; the log shows its progress meanwhile.
const STRATA_START_TIMEOUT: Duration = Duration::from_secs(3 * 3600);
/// After Strata's launcher exits successfully its server must answer within this time.
const STRATA_SERVER_GRACE: Duration = Duration::from_secs(90);
/// Name of the environment variable that carries the key of a non-llama.cpp engine to pi.
pub const LOCAL_KEY_ENV: &str = "AION_LOCAL_API_KEY";
/// Log lines kept in memory for diagnostics and the "why did it fail" message.
const LOG_LINES: usize = 400;

/// Lifecycle state shown by the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
  Stopped,
  /// Process spawned, model loading (not yet answering `/health`).
  Starting,
  Ready,
  Stopping,
  /// The start failed or the process died unexpectedly; see `error`.
  Failed,
}

/// Everything the UI shows about the engine. Never contains the API key.
#[derive(Debug, Clone, Serialize)]
pub struct RuntimeStatus {
  pub state: RunState,
  /// Engine running (or loading) the model.
  pub engine: Option<Engine>,
  pub model_id: Option<String>,
  pub quant_id: Option<String>,
  pub port: Option<u16>,
  pub context_tokens: Option<u64>,
  pub pid: Option<u32>,
  /// Unix seconds when the process was started.
  pub started_at: Option<u64>,
  /// Bytes the launch check estimated the model needs (shown as the model's footprint).
  pub need_bytes: Option<u64>,
  pub error: Option<String>,
}

impl RuntimeStatus {
  fn stopped() -> Self {
    Self {
      state: RunState::Stopped,
      engine: None,
      model_id: None,
      quant_id: None,
      port: None,
      context_tokens: None,
      pid: None,
      started_at: None,
      need_bytes: None,
      error: None,
    }
  }
}

/// Where the running engine listens right now. Used only inside the shell by the local gateway
/// (`gateway.rs`), which forwards authorised requests there: the engine's own port and per-run
/// key never reach the WebView or another application.
#[derive(Debug, Clone)]
pub struct Upstream {
  /// Loopback port of the engine.
  pub port: u16,
  /// Bearer key the engine requires. Random per run, kept in memory only.
  pub api_key: String,
  /// Name the engine serves the model under (what a request's `model` must be).
  pub model: String,
  pub engine: Engine,
}

/// What to run, per engine.
#[derive(Debug, Clone)]
pub enum Launch {
  /// `llama-server` on one GGUF file.
  LlamaCpp {
    engine: PathBuf,
    model_file: PathBuf,
    /// Layers offloaded to the GPU: 0 = CPU only, in between = hybrid. `None` (the default)
    /// passes no `-ngl`, so llama.cpp's own memory fit (`--fit`, on by default) decides how much
    /// fits the device. A hard-coded "all layers" would switch that safety net off and crash
    /// Metal/CUDA with an out-of-memory error whenever our KV estimate is too low (it is, for
    /// architectures whose GGUF header understates the layer count).
    gpu_layers: Option<u32>,
    /// Flags from the Advanced dialog (`options.rs`), already validated.
    extra: Vec<String>,
  },
  /// `omlx serve` over the folder that holds every MLX checkpoint.
  Omlx {
    engine: PathBuf,
    models_root: PathBuf,
    /// Folder for oMLX's own state (settings, caches, logs), inside AION's data folder. oMLX saves
    /// every command-line flag it receives, including the per-run API key, into `settings.json`
    /// there; with its default (`~/.omlx`) that would rewrite the user's own oMLX setup (port,
    /// models folder) and leave our key in their home folder.
    base_path: PathBuf,
  },
  /// `strata launch` for a model family and build (Compact, Balanced...).
  Strata {
    cli: PathBuf,
    family: String,
    build: String,
    /// Requests answered at the same time (1 unless the user asked for more).
    parallel: u32,
    /// Flags from the Advanced dialog (`options.rs`), already validated.
    extra: Vec<String>,
  },
}

impl Launch {
  pub fn engine_kind(&self) -> Engine {
    match self {
      Launch::LlamaCpp { .. } => Engine::LlamaCpp,
      Launch::Omlx { .. } => Engine::Omlx,
      Launch::Strata { .. } => Engine::Strata,
    }
  }

  /// The executable to spawn.
  fn exe(&self) -> &Path {
    match self {
      Launch::LlamaCpp { engine, .. } | Launch::Omlx { engine, .. } => engine,
      Launch::Strata { cli, .. } => cli,
    }
  }
}

/// What to run and how to label it.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
  pub launch: Launch,
  pub model_id: String,
  pub quant_id: String,
  pub context_tokens: u64,
  pub need_bytes: u64,
}

/// Command-line arguments for the engine (without the program name). Kept pure for testing.
pub fn build_args(spec: &LaunchSpec, port: u16, api_key: &str) -> Vec<String> {
  let s = |v: &str| v.to_owned();
  match &spec.launch {
    Launch::LlamaCpp { model_file, gpu_layers, extra, .. } => {
      let mut args = vec![
        s("-m"),
        model_file.display().to_string(),
        s("--host"),
        s("127.0.0.1"),
        s("--port"),
        port.to_string(),
        s("--api-key"),
        s(api_key),
        s("-c"),
        spec.context_tokens.to_string(),
      ];
      // Only an explicit placement is passed: otherwise llama.cpp fits the model to the free
      // device memory itself (see `Launch::LlamaCpp::gpu_layers`).
      if let Some(n) = gpu_layers {
        args.extend([s("-ngl"), n.to_string()]);
      }
      args.extend([
        // Alias = our model id, so pi and the OpenAI-compatible API see a stable name.
        s("--alias"),
        spec.model_id.clone(),
        // Needed for tool calling (chat template rendered by llama.cpp).
        s("--jinja"),
        s("--no-webui"),
      ]);
      args.extend(extra.iter().cloned());
      args
    }
    // The served model's name is its folder name, which is our model id (see `download::final_path`).
    Launch::Omlx { models_root, base_path, .. } => vec![
      s("serve"),
      s("--base-path"),
      base_path.display().to_string(),
      s("--model-dir"),
      models_root.display().to_string(),
      s("--host"),
      s("127.0.0.1"),
      s("--port"),
      port.to_string(),
      s("--api-key"),
      s(api_key),
      // API only: AION has its own UI, and the admin web page would be one more local surface.
      s("--headless"),
    ],
    Launch::Strata { family, build, parallel, extra, .. } => [
      vec![
        s("launch"),
        s("--family"),
        family.clone(),
        s("--model"),
        build.clone(),
        s("--context"),
        spec.context_tokens.to_string(),
        // One user at a time: more slots would only take memory the context could use. The
        // drafter (MTP / DFlash2) stays on `auto`, Strata's own default, so its acceleration applies.
        s("--parallel"),
        parallel.to_string(),
        // This computer only, protected by the per-session key.
        s("--access"),
        s("local"),
        s("--port"),
        port.to_string(),
        s("--api-key"),
        s(api_key),
        // No questions and no screens; replace a server left by an earlier run; machine-readable.
        s("--yes"),
        s("--no-tui"),
        s("--restart"),
        s("--output"),
        s("json"),
      ],
      extra.clone(),
    ]
    .concat(),
  }
}

/// Arguments that stop the Strata server a launcher left running.
fn strata_stop_args() -> Vec<String> {
  ["launch", "--stop"].map(str::to_owned).to_vec()
}

/// Path of the endpoint that tells the engine is ready to answer requests.
fn ready_path(engine: Engine) -> &'static str {
  match engine {
    Engine::LlamaCpp | Engine::Strata => "/health",
    // oMLX loads models on demand: listing them proves the server is up and the key is accepted.
    Engine::Omlx => "/v1/models",
  }
}

/// Finds the llama-server executable, in order: `AION_LLAMA_SERVER`, the engine installed by
/// the app (`installer.rs`), a manually placed `<runtime>/llama-server`, the usual install
/// locations and `PATH`. The engine AION installs wins over a system one because it is the build
/// chosen for this hardware and the one the app was tested with.
pub fn find_engine(runtime_dir: &Path) -> Option<PathBuf> {
  let exe = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };
  if let Some(p) = std::env::var_os("AION_LLAMA_SERVER").map(PathBuf::from)
    && p.is_file()
  {
    return Some(p);
  }
  if let Some((_, path)) = super::installer::installed(runtime_dir) {
    return Some(path);
  }
  let mut candidates = vec![runtime_dir.join(exe)];
  for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
    candidates.push(Path::new(dir).join(exe));
  }
  if let Some(path) = std::env::var_os("PATH") {
    candidates.extend(std::env::split_paths(&path).map(|d| d.join(exe)));
  }
  candidates.into_iter().find(|p| p.is_file())
}

/// A random 32-hex-digit key. Built from the OS random source through `RandomState` hashing
/// plus time and pid; it only has to be unguessable by other local programs for one session.
fn random_key() -> String {
  use std::hash::{BuildHasher, Hasher};
  let mut out = String::new();
  for i in 0..2u64 {
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u64(
      i ^ SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos() as u64),
    );
    h.write_u32(std::process::id());
    out.push_str(&format!("{:016x}", h.finish()));
  }
  out
}

/// A free TCP port on loopback (bind to port 0 and read it back).
fn free_port() -> std::io::Result<u16> {
  Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

/// `GET <path>` on loopback with a bare TCP request and the bearer key. Returns the HTTP status
/// and the body, `None` if the server is unreachable. (A hand-rolled request keeps the readiness
/// probe synchronous and free of the async runtime; answers are small JSON documents.)
fn http_get(port: u16, path: &str, key: &str) -> Option<(u16, String)> {
  let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
  let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
  s.set_read_timeout(Some(Duration::from_millis(1500))).ok()?;
  let req = format!(
    "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {key}\r\nConnection: close\r\n\r\n"
  );
  s.write_all(req.as_bytes()).ok()?;
  let mut raw = Vec::new();
  // A read timeout after some bytes still leaves a usable answer; take what arrived (max 64 KiB).
  let _ = s.take(64 * 1024).read_to_end(&mut raw);
  let text = String::from_utf8_lossy(&raw).into_owned();
  let status = text.get(9..12)?.parse().ok()?;
  let body = text.split_once("\r\n\r\n").map(|(_, b)| b.to_owned()).unwrap_or_default();
  Some((status, body))
}

/// HTTP status of the readiness endpoint, `None` if unreachable.
fn probe(engine: Engine, port: u16, key: &str) -> Option<u16> {
  http_get(port, ready_path(engine), key).map(|(status, _)| status)
}

/// Name the server reports for its loaded model (first entry of `/v1/models`). Strata picks its
/// own name, so pi must be told what the server calls the model.
fn served_model_id(port: u16, key: &str) -> Option<String> {
  let (status, body) = http_get(port, "/v1/models", key)?;
  if status != 200 {
    return None;
  }
  // The body may be chunk-encoded: cut to the JSON object before parsing.
  let json = body.get(body.find('{')?..=body.rfind('}')?)?;
  let v: serde_json::Value = serde_json::from_str(json).ok()?;
  v["data"][0]["id"].as_str().map(str::to_owned)
}

struct Inner {
  status: RuntimeStatus,
  child: Option<Child>,
  /// Command that stops an engine that is not our child (Strata's server).
  stop_cmd: Option<(PathBuf, Vec<String>)>,
  /// File deleted when the engine stops: oMLX's `settings.json`, which holds the per-run API key.
  scrub_file: Option<PathBuf>,
  /// Name the server gives the loaded model (what pi must request).
  served_id: Option<String>,
  api_key: String,
  log: VecDeque<String>,
  /// Bumped at every start/stop so threads of an older run do not touch the newer state.
  generation: u64,
}

/// Owner of the (single) engine process.
#[derive(Clone)]
pub struct RuntimeManager {
  inner: Arc<Mutex<Inner>>,
  emit: Arc<dyn Fn(&RuntimeStatus) + Send + Sync>,
}

impl RuntimeManager {
  /// `emit` is called with every new status (the shell wires it to the Tauri event).
  pub fn new(emit: impl Fn(&RuntimeStatus) + Send + Sync + 'static) -> Self {
    Self {
      inner: Arc::new(Mutex::new(Inner {
        status: RuntimeStatus::stopped(),
        child: None,
        stop_cmd: None,
        scrub_file: None,
        served_id: None,
        api_key: String::new(),
        log: VecDeque::new(),
        generation: 0,
      })),
      emit: Arc::new(emit),
    }
  }

  pub fn status(&self) -> RuntimeStatus {
    self.inner.lock().unwrap().status.clone()
  }

  /// Last log lines of the engine (oldest first).
  pub fn logs(&self) -> Vec<String> {
    self.inner.lock().unwrap().log.iter().cloned().collect()
  }

  /// Environment for pi while a model is ready: only the engine's key, under [`LOCAL_KEY_ENV`];
  /// the `aion-local` provider written from [`RuntimeManager::local_provider`] refers to it as
  /// `${AION_LOCAL_API_KEY}`, so the key never reaches a file.
  ///
  /// Every engine goes through that one custom OpenAI-compatible provider, llama.cpp included. pi's
  /// built-in llama.cpp provider targets llama.cpp's multi-model router and does not list (or does not
  /// drive correctly) the single-model `llama-server -m` AION starts: the model never showed up for
  /// pi, or turns went out and nothing came back. Through `/v1/chat/completions` the same server
  /// streams normally (checked against a real run with a draft model).
  pub fn pi_env(&self) -> Vec<(String, String)> {
    let g = self.inner.lock().unwrap();
    match (g.status.state, g.status.port, g.status.engine) {
      (RunState::Ready, Some(_), Some(_)) => vec![(LOCAL_KEY_ENV.into(), g.api_key.clone())],
      _ => Vec::new(),
    }
  }

  /// The OpenAI-compatible base URL (`.../v1`) and the model name to request, while the model is
  /// ready, for whichever engine runs it; `None` otherwise. llama.cpp serves the model under the
  /// model id (`--alias`), the other engines under the name they report.
  pub fn local_provider(&self) -> Option<(String, String)> {
    let g = self.inner.lock().unwrap();
    match (g.status.state, g.status.port, g.status.engine) {
      (RunState::Ready, Some(port), Some(_)) => {
        let id = g.served_id.clone().or_else(|| g.status.model_id.clone())?;
        Some((format!("http://127.0.0.1:{port}/v1"), id))
      }
      _ => None,
    }
  }

  /// The engine behind the running model, for the local gateway. Unlike
  /// [`RuntimeManager::local_provider`] it also covers llama.cpp, which is served under the
  /// model id (`--alias`). `None` unless ready.
  pub fn upstream(&self) -> Option<Upstream> {
    let g = self.inner.lock().unwrap();
    match (g.status.state, g.status.port, g.status.engine) {
      (RunState::Ready, Some(port), Some(engine)) => {
        let model = g.served_id.clone().or_else(|| g.status.model_id.clone())?;
        Some(Upstream { port, api_key: g.api_key.clone(), model, engine })
      }
      _ => None,
    }
  }

  /// Base URL and key for direct calls from the shell (benchmark). `None` unless ready.
  pub fn endpoint(&self) -> Option<(String, String)> {
    let g = self.inner.lock().unwrap();
    match (g.status.state, g.status.port) {
      (RunState::Ready, Some(port)) => {
        Some((format!("http://127.0.0.1:{port}"), g.api_key.clone()))
      }
      _ => None,
    }
  }

  fn set(&self, g: &mut Inner, f: impl FnOnce(&mut RuntimeStatus)) {
    f(&mut g.status);
    (self.emit)(&g.status);
  }

  /// Stops the running engine (if any) and starts a new one for `spec`. Returns as soon as the
  /// process is spawned; readiness is reported through the status events.
  pub fn start(&self, spec: LaunchSpec) -> Result<(), String> {
    self.stop();
    // Cheap sanity checks before anything is spawned.
    if let Launch::LlamaCpp { model_file, .. } = &spec.launch
      && !model_file.is_file()
    {
      return Err(format!("model file not found: {}", model_file.display()));
    }
    if let Launch::Omlx { models_root, .. } = &spec.launch
      && !models_root.join(&spec.model_id).is_dir()
    {
      return Err(format!(
        "model folder not found: {}",
        models_root.join(&spec.model_id).display()
      ));
    }
    // oMLX keeps its settings (with the API key we pass) in its base folder: start from a clean
    // file so nothing from an older run, or from the user's own use of that folder, leaks in.
    let scrub_file = if let Launch::Omlx { base_path, .. } = &spec.launch {
      std::fs::create_dir_all(base_path)
        .map_err(|e| format!("cannot create the oMLX data folder: {e}"))?;
      let f = base_path.join("settings.json");
      let _ = std::fs::remove_file(&f);
      Some(f)
    } else {
      None
    };
    let engine_kind = spec.launch.engine_kind();
    let port = free_port().map_err(|e| format!("no free local port: {e}"))?;
    let key = random_key();
    let mut cmd = Command::new(spec.launch.exe());
    // Console-less on Windows and free of AppImage libraries on Linux (llama-server must load the
    // system's libraries, not the bundle's).
    prepare_child(&mut cmd);
    cmd
      .args(build_args(&spec, port, &key))
      .stdin(Stdio::null())
      .stdout(Stdio::piped())
      .stderr(Stdio::piped());
    let mut child =
      cmd.spawn().map_err(|e| format!("cannot run {}: {e}", spec.launch.exe().display()))?;
    let pid = child.id();
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    // Strata's server outlives its launcher, so it needs its own stop command.
    let stop_cmd = matches!(spec.launch, Launch::Strata { .. })
      .then(|| (spec.launch.exe().to_path_buf(), strata_stop_args()));

    let generation = {
      let mut g = self.inner.lock().unwrap();
      g.generation += 1;
      g.api_key = key.clone();
      g.served_id = None;
      g.stop_cmd = stop_cmd;
      g.scrub_file = scrub_file;
      g.log.clear();
      g.child = Some(child);
      let gen_now = g.generation;
      self.set(&mut g, |s| {
        *s = RuntimeStatus {
          state: RunState::Starting,
          engine: Some(engine_kind),
          model_id: Some(spec.model_id.clone()),
          quant_id: Some(spec.quant_id.clone()),
          port: Some(port),
          context_tokens: Some(spec.context_tokens),
          pid: Some(pid),
          started_at: SystemTime::now().duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs()),
          need_bytes: Some(spec.need_bytes),
          error: None,
        }
      });
      gen_now
    };

    // Keep the engine's output: it is the only explanation when a load fails.
    for stream in [
      stdout.map(|s| Box::new(s) as Box<dyn Read + Send>),
      stderr.map(|s| Box::new(s) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
      let inner = self.inner.clone();
      std::thread::spawn(move || {
        for line in BufReader::new(stream).lines().map_while(Result::ok) {
          let mut g = inner.lock().unwrap();
          if g.generation != generation {
            return;
          }
          if g.log.len() == LOG_LINES {
            g.log.pop_front();
          }
          g.log.push_back(line);
        }
      });
    }

    // Watcher: wait for readiness, then for an unexpected exit.
    let me = self.clone();
    std::thread::spawn(move || me.watch(generation, engine_kind, port, key));
    Ok(())
  }

  /// Background loop of one run: `Starting` -> `Ready` (or `Failed`), then detects a crash.
  ///
  /// For Strata the process we spawned is only a launcher: its clean exit is expected and the
  /// server that remains is then watched through its `/health` alone.
  fn watch(&self, generation: u64, engine: Engine, port: u16, key: String) {
    let daemon = engine == Engine::Strata;
    let timeout = if daemon { STRATA_START_TIMEOUT } else { START_TIMEOUT };
    let began = Instant::now();
    let mut ready = false;
    // Strata: when its launcher exited successfully (the server must answer soon after).
    let mut launcher_done: Option<Instant> = None;
    // Strata: consecutive failed health checks after the model was ready.
    let mut misses = 0u32;
    let mut tick = 0u64;
    loop {
      std::thread::sleep(Duration::from_millis(300));
      tick += 1;
      // Probe BEFORE taking the lock: a slow answer must not block `status()`. Once ready, only
      // a Strata server (not our child) needs periodic checks; the others are watched by pid.
      let probe_now = !ready || (daemon && tick.is_multiple_of(10));
      let health = if probe_now { probe(engine, port, &key) } else { None };
      // Strata names its model itself; ask once, right when it becomes ready.
      let served =
        if !ready && daemon && health == Some(200) { served_model_id(port, &key) } else { None };
      let mut g = self.inner.lock().unwrap();
      if g.generation != generation {
        return; // stopped or replaced meanwhile
      }
      // Did the process we spawned exit?
      let exited = g.child.as_mut().and_then(|c| c.try_wait().ok().flatten());
      if let Some(status) = exited {
        g.child = None;
        if daemon && status.success() && !ready {
          launcher_done = Some(Instant::now());
        } else if !daemon || !status.success() || !ready {
          let tail: Vec<String> = g.log.iter().rev().take(6).rev().cloned().collect();
          let msg = if ready {
            format!("the engine stopped unexpectedly ({status})")
          } else {
            format!("the engine exited while loading the model ({status}): {}", tail.join(" | "))
          };
          self.set(&mut g, |s| {
            s.state = RunState::Failed;
            s.error = Some(msg);
          });
          return;
        }
      }
      if !ready {
        if health == Some(200) {
          ready = true;
          g.served_id = served;
          self.set(&mut g, |s| s.state = RunState::Ready);
        } else if launcher_done.is_some_and(|t| t.elapsed() > STRATA_SERVER_GRACE) {
          let tail: Vec<String> = g.log.iter().rev().take(6).rev().cloned().collect();
          self.set(&mut g, |s| {
            s.state = RunState::Failed;
            s.error = Some(format!(
              "Strata finished launching but its server does not answer: {}",
              tail.join(" | ")
            ));
          });
          return;
        } else if began.elapsed() > timeout {
          if let Some(mut c) = g.child.take() {
            let _ = c.kill();
            let _ = c.wait();
          }
          self.set(&mut g, |s| {
            s.state = RunState::Failed;
            s.error = Some("timed out while loading the model".into());
          });
          return;
        }
      } else if daemon && probe_now {
        misses = if health == Some(200) { 0 } else { misses + 1 };
        if misses >= 3 {
          self.set(&mut g, |s| {
            s.state = RunState::Failed;
            s.error = Some("the Strata server stopped answering".into());
          });
          return;
        }
      }
    }
  }

  /// Stops the engine and waits for it to exit. No-op when nothing is running.
  pub fn stop(&self) {
    let (child, stop_cmd, scrub_file) = {
      let mut g = self.inner.lock().unwrap();
      g.generation += 1; // silences the watcher and log threads of the old run
      let child = g.child.take();
      let stop_cmd = g.stop_cmd.take();
      let scrub_file = g.scrub_file.take();
      if child.is_some() || stop_cmd.is_some() {
        self.set(&mut g, |s| s.state = RunState::Stopping);
      }
      (child, stop_cmd, scrub_file)
    };
    if let Some(mut c) = child {
      let _ = c.kill();
      let _ = c.wait();
    }
    // Strata's server is not our child: ask its own CLI to stop it (bounded wait).
    if let Some((exe, args)) = stop_cmd {
      let mut stop = Command::new(exe);
      prepare_child(&mut stop);
      stop.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
      if let Ok(mut c) = stop.spawn() {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(30) && matches!(c.try_wait(), Ok(None)) {
          std::thread::sleep(Duration::from_millis(50));
        }
        let _ = c.kill();
        let _ = c.wait();
      }
    }
    // The run's API key must not outlive the run on disk (see `Launch::Omlx::base_path`).
    if let Some(f) = scrub_file {
      let _ = std::fs::remove_file(f);
    }
    let mut g = self.inner.lock().unwrap();
    if g.status.state != RunState::Stopped {
      g.api_key.clear();
      g.served_id = None;
      self.set(&mut g, |s| *s = RuntimeStatus::stopped());
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicUsize, Ordering};

  /// True when this machine can run the fake engines of these tests: Python scripts started
  /// directly through their `#!/usr/bin/env python3` line. Windows cannot start a script that way
  /// ("not a valid Win32 application") and the Strata fake also relies on POSIX signals and
  /// sessions, so the process tests run on Linux and macOS (CI) and are skipped on Windows, as
  /// they are on a machine without Python. Real engines on Windows are `.exe` files.
  fn can_run_fake_engines() -> bool {
    cfg!(unix) && Command::new("python3").arg("--version").output().is_ok()
  }

  /// Writes a fake `llama-server` (a Python script) that parses --port, answers 503 for
  /// `load_secs` seconds then 200 on /health, or exits at once when `die` is set.
  fn fake_engine(tag: &str, load_secs: f32, die: bool) -> Option<(PathBuf, PathBuf)> {
    if !can_run_fake_engines() {
      return None; // no Python on this machine: skip the process tests
    }
    let dir = std::env::temp_dir().join(format!("aion-rt-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("llama-server");
    let body = format!(
      r#"#!/usr/bin/env python3
import sys, time, http.server
a = sys.argv
if {die}:
    print("error: failed to load model", file=sys.stderr, flush=True); sys.exit(3)
port = int(a[a.index("--port") + 1])
t0 = time.time()
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok = time.time() - t0 >= {load}
        self.send_response(200 if ok else 503); self.send_header("Content-Length", "2"); self.end_headers(); self.wfile.write(b"{{}}")
    def log_message(self, *x): pass
print("loading model", flush=True)
http.server.HTTPServer(("127.0.0.1", port), H).serve_forever()
"#,
      die = if die { "True" } else { "False" },
      load = load_secs
    );
    std::fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let model = dir.join("m.gguf");
    std::fs::write(&model, b"x").unwrap();
    Some((script, model))
  }

  fn spec(engine: PathBuf, model: PathBuf) -> LaunchSpec {
    LaunchSpec {
      launch: Launch::LlamaCpp { engine, model_file: model, gpu_layers: Some(99), extra: vec![] },
      model_id: "m".into(),
      quant_id: "Q4".into(),
      context_tokens: 4096,
      need_bytes: 1,
    }
  }

  fn wait_for(m: &RuntimeManager, want: RunState, secs: u64) -> bool {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(secs) {
      if m.status().state == want {
        return true;
      }
      std::thread::sleep(Duration::from_millis(50));
    }
    false
  }

  /// Arguments: loopback only, the API key and our alias are always passed.
  #[test]
  fn args_bind_loopback_with_key() {
    let a = build_args(&spec("e".into(), "m.gguf".into()), 8123, "KEY");
    let pos = |k: &str| a.iter().position(|x| x == k).unwrap();
    assert_eq!(a[pos("--host") + 1], "127.0.0.1");
    assert_eq!(a[pos("--port") + 1], "8123");
    assert_eq!(a[pos("--api-key") + 1], "KEY");
    assert_eq!(a[pos("--alias") + 1], "m");
    assert!(a.contains(&"--jinja".to_string()));
  }

  /// `-ngl` is passed only when the placement is explicit: with `None` llama.cpp fits the model
  /// to the free memory itself, which is what keeps an under-estimated KV cache from crashing Metal.
  #[test]
  fn ngl_is_passed_only_when_explicit() {
    let mut sp = spec("e".into(), "m.gguf".into());
    if let Launch::LlamaCpp { gpu_layers, .. } = &mut sp.launch {
      *gpu_layers = None;
    }
    let a = build_args(&sp, 1, "K");
    assert!(!a.contains(&"-ngl".to_owned()), "auto placement must leave -ngl to llama.cpp");
    if let Launch::LlamaCpp { gpu_layers, .. } = &mut sp.launch {
      *gpu_layers = Some(12);
    }
    let a = build_args(&sp, 1, "K");
    let i = a.iter().position(|x| x == "-ngl").expect("explicit -ngl");
    assert_eq!(a[i + 1], "12");
  }

  /// Starting -> Ready after the load delay, pi gets the endpoint and key only while Ready,
  /// and stop returns to Stopped with the key forgotten.
  #[test]
  fn lifecycle_start_ready_stop() {
    let Some((engine, model)) = fake_engine("ok", 0.8, false) else { return };
    let seen = Arc::new(AtomicUsize::new(0));
    let s2 = seen.clone();
    let m = RuntimeManager::new(move |_| {
      s2.fetch_add(1, Ordering::SeqCst);
    });
    m.start(spec(engine, model)).unwrap();
    assert_eq!(m.status().state, RunState::Starting);
    assert!(m.pi_env().is_empty(), "no endpoint is exposed before the model is ready");
    assert!(m.upstream().is_none(), "no upstream for the gateway before the model is ready");
    assert!(wait_for(&m, RunState::Ready, 15));
    let up = m.upstream().expect("upstream once ready");
    assert!(up.port > 0);
    assert_eq!(up.api_key.len(), 32);
    assert!(!up.model.is_empty());
    // llama.cpp reaches pi like every other engine: the key under LOCAL_KEY_ENV and a custom
    // provider pointing at /v1 (not pi's router-oriented llama.cpp provider).
    let env = m.pi_env();
    assert_eq!(env.len(), 1);
    assert_eq!(env[0].0, LOCAL_KEY_ENV);
    assert_eq!(env[0].1.len(), 32);
    let (base, served) = m.local_provider().expect("a provider once ready");
    assert!(base.starts_with("http://127.0.0.1:") && base.ends_with("/v1"));
    assert!(!served.is_empty());
    m.stop();
    assert!(m.local_provider().is_none());
    assert_eq!(m.status().state, RunState::Stopped);
    assert!(m.pi_env().is_empty());
    assert!(m.upstream().is_none(), "the engine key is forgotten once the engine stops");
    assert!(seen.load(Ordering::SeqCst) >= 3, "Starting, Ready and Stopped were all emitted");
  }

  /// An engine that dies while loading ends in Failed, with its last output in the message.
  #[test]
  fn load_failure_reports_engine_output() {
    let Some((engine, model)) = fake_engine("die", 0.0, true) else { return };
    let m = RuntimeManager::new(|_| {});
    m.start(spec(engine, model)).unwrap();
    assert!(wait_for(&m, RunState::Failed, 10));
    let err = m.status().error.unwrap();
    assert!(err.contains("failed to load model"), "{err}");
  }

  /// Starting a second model replaces the first (one engine at a time).
  #[test]
  fn second_start_replaces_first() {
    let Some((engine, model)) = fake_engine("two", 0.0, false) else { return };
    let m = RuntimeManager::new(|_| {});
    m.start(spec(engine.clone(), model.clone())).unwrap();
    assert!(wait_for(&m, RunState::Ready, 15));
    let first = m.status().pid;
    m.start(spec(engine, model)).unwrap();
    assert!(wait_for(&m, RunState::Ready, 15));
    assert_ne!(m.status().pid, first);
    m.stop();
  }

  /// A missing model file is refused before anything is spawned.
  #[test]
  fn missing_model_file_is_refused() {
    let m = RuntimeManager::new(|_| {});
    let err = m.start(spec("/bin/true".into(), "/nonexistent/m.gguf".into())).unwrap_err();
    assert!(err.contains("model file not found"));
    assert_eq!(m.status().state, RunState::Stopped);
  }

  /// Writes a fake engine of the given kind into a fresh folder and returns the folder.
  ///
  /// * `omlx`: `omlx serve --model-dir D --port P --api-key K --headless`; `/v1/models` answers
  ///   200 only with the right bearer key (like the real server) and lists the folders of D.
  /// * `strata`: `strata launch ... --port P --api-key K ...` starts a detached server and exits 0
  ///   after printing the JSON a real launch prints; `strata launch --stop` kills that server.
  fn fake_cli(tag: &str, kind: &str) -> Option<PathBuf> {
    if !can_run_fake_engines() {
      return None;
    }
    let dir = std::env::temp_dir().join(format!("aion-rt-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join(kind);
    let body = r#"#!/usr/bin/env python3
import sys, os, json, time, subprocess, http.server
a = sys.argv[1:]
here = os.path.dirname(os.path.abspath(__file__))
def arg(name):
    return a[a.index(name) + 1] if name in a else None
def serve(port, key, model_dir, served):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/health":
                body, code = b"{}", 200
            elif self.path == "/v1/models" and self.headers.get("Authorization") == "Bearer " + key:
                ids = sorted(os.listdir(model_dir)) if model_dir else [served]
                body, code = json.dumps({"data": [{"id": i} for i in ids]}).encode(), 200
            else:
                body, code = b"{}", 401
            self.send_response(code); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        def log_message(self, *x): pass
    http.server.HTTPServer(("127.0.0.1", int(port)), H).serve_forever()
if a[:1] == ["serve"]:                                  # oMLX
    print("omlx starting", flush=True)
    serve(arg("--port"), arg("--api-key"), arg("--model-dir"), None)
elif a[:2] == ["launch", "--stop"]:                     # Strata stop
    pid = open(os.path.join(here, "server.pid")).read().strip()
    os.kill(int(pid), 15)
elif a[:1] == ["launch"]:                               # Strata launcher
    print("downloading model...", file=sys.stderr, flush=True)
    child = subprocess.Popen([sys.executable, os.path.abspath(__file__), "--daemon", arg("--port"), arg("--api-key")], start_new_session=True)
    open(os.path.join(here, "server.pid"), "w").write(str(child.pid))
    open(os.path.join(here, "launch-args.json"), "w").write(json.dumps(a))
    time.sleep(0.5)
    print(json.dumps({"schema_version": 1, "ok": True, "urls": ["http://127.0.0.1:" + arg("--port")]}), flush=True)
elif a[:1] == ["--daemon"]:
    serve(a[1], a[2], None, "strata-served-name")
"#;
    std::fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    Some(script)
  }

  /// oMLX: arguments serve the models folder on loopback with the key, and the engine becomes
  /// Ready only because `/v1/models` accepted that key (a wrong key would stay Starting).
  #[test]
  fn omlx_lifecycle_uses_models_endpoint_with_key() {
    let Some(cli) = fake_cli("omlx", "omlx") else { return };
    let root = cli.parent().unwrap().join("mlx");
    std::fs::create_dir_all(root.join("m")).unwrap();
    let spec = LaunchSpec {
      launch: Launch::Omlx {
        engine: cli,
        models_root: root.clone(),
        base_path: root.parent().unwrap().join("omlx-data"),
      },
      model_id: "m".into(),
      quant_id: "4bit".into(),
      context_tokens: 8192,
      need_bytes: 1,
    };
    let args = build_args(&spec, 8123, "KEY");
    assert_eq!(args[0], "serve");
    assert!(
      args.windows(2).any(|w| w == ["--host", "127.0.0.1"])
        && args.windows(2).any(|w| w == ["--api-key", "KEY"])
    );
    assert!(args.contains(&"--headless".to_string()));
    assert!(
      args.windows(2).any(|w| w[0] == "--base-path" && w[1].ends_with("omlx-data")),
      "oMLX state must stay in AION's folder"
    );

    // A settings file left by an older run (it would hold an old key) is removed at start, and the
    // file oMLX writes during the run, with this run's key, is removed again at stop.
    let settings = root.parent().unwrap().join("omlx-data").join("settings.json");
    std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
    std::fs::write(&settings, "stale").unwrap();
    let m = RuntimeManager::new(|_| {});
    m.start(spec).unwrap();
    assert!(!settings.exists(), "a stale oMLX settings file must not survive into a new run");
    assert!(wait_for(&m, RunState::Ready, 15), "oMLX never became ready: {:?}", m.logs());
    std::fs::write(&settings, "{\"auth\":{\"api_key\":\"run-key\"}}").unwrap();
    assert_eq!(m.status().engine, Some(Engine::Omlx));
    // Not llama.cpp: pi gets the key only and a custom provider pointing at /v1.
    assert_eq!(m.pi_env().len(), 1);
    assert_eq!(m.pi_env()[0].0, LOCAL_KEY_ENV);
    let (base, model) = m.local_provider().unwrap();
    assert!(base.starts_with("http://127.0.0.1:") && base.ends_with("/v1"));
    assert_eq!(model, "m");
    m.stop();
    assert!(!settings.exists(), "the run's API key must not stay on disk after stop");
    assert_eq!(m.status().state, RunState::Stopped);
    assert!(m.local_provider().is_none());
  }

  /// oMLX refuses to start when the model folder does not exist (nothing is spawned).
  #[test]
  fn omlx_missing_model_folder_is_refused() {
    let m = RuntimeManager::new(|_| {});
    let spec = LaunchSpec {
      launch: Launch::Omlx {
        engine: "/bin/true".into(),
        models_root: "/nonexistent".into(),
        base_path: "/nonexistent/omlx".into(),
      },
      model_id: "m".into(),
      quant_id: "q".into(),
      context_tokens: 1,
      need_bytes: 0,
    };
    assert!(m.start(spec).unwrap_err().contains("model folder not found"));
  }

  /// Strata: the launcher exits cleanly (expected), the detached server is detected through
  /// `/health`, the model name the server reports is used for pi, the launch arguments carry the
  /// family, build and key, and stop() runs `launch --stop` so no server is left behind.
  #[test]
  fn strata_launcher_exits_but_server_stays_until_stopped() {
    let Some(cli) = fake_cli("strata", "strata") else { return };
    let spec = LaunchSpec {
      launch: Launch::Strata {
        cli: cli.clone(),
        family: "qwen4-35b-a3b".into(),
        build: "Compact".into(),
        parallel: 1,
        extra: vec![],
      },
      model_id: "x".into(),
      quant_id: "Compact".into(),
      context_tokens: 32768,
      need_bytes: 1,
    };
    let args = build_args(&spec, 9001, "KEY");
    for pair in [
      ["--family", "qwen4-35b-a3b"],
      ["--model", "Compact"],
      ["--access", "local"],
      ["--api-key", "KEY"],
      ["--context", "32768"],
    ] {
      assert!(args.windows(2).any(|w| w == pair), "missing {pair:?} in {args:?}");
    }
    assert!(
      args.contains(&"--yes".to_string())
        && args.contains(&"--no-tui".to_string())
        && args.contains(&"--restart".to_string())
    );

    let m = RuntimeManager::new(|_| {});
    m.start(spec).unwrap();
    assert!(
      wait_for(&m, RunState::Ready, 20),
      "Strata never became ready: {:?} {:?}",
      m.status().error,
      m.logs()
    );
    // The launcher is gone but the state stays Ready: the server is what counts.
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(m.status().state, RunState::Ready);
    // Strata goes through the same `aion-local` provider as every engine: its served name, the
    // /v1 base URL, and the session key in the environment (never in a file).
    let (base, served) = m.local_provider().unwrap();
    assert_eq!(served, "strata-served-name");
    assert!(base.starts_with("http://127.0.0.1:") && base.ends_with("/v1"), "{base}");
    assert_eq!(m.pi_env().len(), 1);
    assert_eq!(m.pi_env()[0].0, LOCAL_KEY_ENV);
    // The real flags reached the launcher.
    let launched: Vec<String> = serde_json::from_str(
      &std::fs::read_to_string(cli.parent().unwrap().join("launch-args.json")).unwrap(),
    )
    .unwrap();
    assert!(launched.windows(2).any(|w| w == ["--family", "qwen4-35b-a3b"]));
    let port = m.status().port.unwrap();
    m.stop();
    assert_eq!(m.status().state, RunState::Stopped);
    // The detached server must be gone after stop().
    std::thread::sleep(Duration::from_millis(500));
    assert!(probe(Engine::Strata, port, "KEY").is_none(), "the Strata server was left running");
  }

  /// A Strata launcher that fails (non-zero exit) is reported with its output, not as ready.
  #[test]
  fn strata_launcher_failure_is_reported() {
    if !can_run_fake_engines() {
      return;
    }
    let dir = std::env::temp_dir().join(format!("aion-rt-strata-fail-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let cli = dir.join("strata");
    std::fs::write(&cli, "#!/usr/bin/env python3\nimport sys\nprint('no engine for this card', file=sys.stderr)\nsys.exit(4)\n").unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let m = RuntimeManager::new(|_| {});
    m.start(LaunchSpec {
      launch: Launch::Strata {
        cli,
        family: "f".into(),
        build: "b".into(),
        parallel: 1,
        extra: vec![],
      },
      model_id: "x".into(),
      quant_id: "b".into(),
      context_tokens: 1,
      need_bytes: 0,
    })
    .unwrap();
    assert!(wait_for(&m, RunState::Failed, 10));
    assert!(m.status().error.unwrap().contains("no engine for this card"));
  }

  /// Starts the REAL engine given by `AION_LIVE_ENGINE` with the GGUF in `AION_LIVE_MODEL`
  /// (read-only) and checks Starting -> Ready -> Stopped:
  /// `AION_LIVE_ENGINE=... AION_LIVE_MODEL=... cargo test live_engine -- --ignored --nocapture`.
  #[test]
  #[ignore]
  fn live_engine() {
    let engine = PathBuf::from(std::env::var("AION_LIVE_ENGINE").expect("set AION_LIVE_ENGINE"));
    let model = PathBuf::from(std::env::var("AION_LIVE_MODEL").expect("set AION_LIVE_MODEL"));
    let m = RuntimeManager::new(|s| println!("state {:?} err={:?}", s.state, s.error));
    m.start(LaunchSpec {
      launch: Launch::LlamaCpp { engine, model_file: model, gpu_layers: Some(99), extra: vec![] },
      model_id: "live".into(),
      quant_id: "Q".into(),
      context_tokens: 2048,
      need_bytes: 0,
    })
    .unwrap();
    let ready = wait_for(&m, RunState::Ready, 90);
    println!("--- engine log ---\n{}", m.logs().join("\n"));
    let (url, _) = m.endpoint().unwrap_or_default();
    println!("endpoint {url} pid {:?}", m.status().pid);
    m.stop();
    assert_eq!(m.status().state, RunState::Stopped);
    assert!(ready, "the engine never became ready");
  }
}
