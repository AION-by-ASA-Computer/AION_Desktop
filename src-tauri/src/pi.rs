//! pi child process owned by the shell.
//!
//! Spawns the official pi binary in RPC mode (`pi --mode rpc`), writes JSONL commands to its
//! stdin and forwards every record pi prints on stdout to the UI as the Tauri event
//! `pi://record`. The UI never talks to pi directly: it goes through the `pi_send` command.
//!
//! Scope: a single pi process for the whole app. Each conversation has its own session file
//! (`sessions/<chat folder>/.pi/<conversation>.jsonl`, see `session.rs`) and the UI moves pi between them with
//! `switch_session`. It can be restarted (after a crash, or when a provider key changes). One process per
//! conversation, idle shutdown and Windows Job Objects come later (architecture doc, "Ciclo di
//! vita di pi"). Protocol reference: `pi/bin/pi/docs/rpc.md`.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::{layout, secrets};

/// Event carrying one stdout record of pi (response, session event or extension UI request).
pub const RECORD_EVENT: &str = "pi://record";
/// Event emitted once when pi's stdout closes, i.e. the process exited or is exiting.
pub const EXIT_EVENT: &str = "pi://exit";

/// How long pi gets to finish pending work after stdin is closed before it is killed.
/// pi waits for in-flight work on shutdown (rpc.md "Shutdown"), so this must not be too short.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

/// Tools declared to the model: every built-in tool of pi (file access `read`/`edit`/`write`,
/// search `grep`/`find`/`ls`, shell `bash`) plus `codemode` (QuickJS sandbox). Enabled wholesale
/// for now by explicit product decision; the plan is to narrow this per profile later
/// (architecture doc, "Tool attivi"). Extension and MCP tools are kept by `--tools` regardless.
const PI_TOOLS: &str = "read,bash,edit,write,grep,find,ls,codemode";

/// Source of the `aion-prompt` extension, which adds the instructions of the chat's agent to the system
/// prompt. Embedded in the binary and written to disk at every start, so the extension always matches
/// this version of the shell and works the same in development and in a release.
const AION_PROMPT_EXTENSION: &str = include_str!("../../pi/extensions/aion-prompt.ts");

/// Variable telling `aion-prompt` which file holds the instructions of the agent about to answer.
const AGENT_PROMPT_FILE_ENV: &str = "AION_AGENT_PROMPT_FILE";

/// Source of the `aion-plugins` extension, embedded like [`AION_PROMPT_EXTENSION`]: it replaces the
/// skills pi puts in the prompt with the ones enabled for the chat's agent.
const AION_PLUGINS_EXTENSION: &str = include_str!("../../pi/extensions/aion-plugins.ts");

/// Environment variable through which `aion-plugins` finds the JSON file of the active skills.
const ACTIVE_PLUGINS_FILE_ENV: &str = "AION_ACTIVE_PLUGINS_FILE";

/// What `active-plugins.json` holds until an agent is activated: format version 1, no skills.
const NO_ACTIVE_SKILLS: &str = r#"{"version":1,"skills":[]}"#;

/// `<data>/pi/aion/active-plugins.json`: skills enabled for the agent answering the current turn.
fn active_plugins_file(data_dir: &Path) -> PathBuf {
  layout::pi_aion_dir(data_dir).join("active-plugins.json")
}

/// Managed Tauri state: the current pi process, or the reason it could not be started.
/// Keeping the error lets `pi_send` report it to the UI instead of failing silently.
/// The slot is behind a mutex because [`PiState::restart`] swaps the process.
pub struct PiState {
  app: AppHandle,
  slot: Mutex<Result<Arc<PiProcess>, String>>,
}

/// A running `pi --mode rpc` child and the write end of its stdin.
pub struct PiProcess {
  /// Shared with the stdout reader thread, which collects the exit status.
  child: Arc<Mutex<Child>>,
  /// `None` once shutdown has started: dropping stdin is how pi is asked to exit.
  stdin: Mutex<Option<ChildStdin>>,
  /// True while an agent run is in progress (between `agent_start` and `agent_settled`).
  /// Used to avoid restarting pi under a running turn.
  busy: Arc<AtomicBool>,
  /// Set when the shell itself ends this process (restart or app exit). The reader thread then
  /// stays silent: the UI must not show a "pi stopped" banner for a planned stop.
  retired: Arc<AtomicBool>,
}

/// Payload of [`EXIT_EVENT`]. `code` is `None` when the exit status is not known yet
/// or the process was ended by a signal.
#[derive(Clone, Serialize)]
struct ExitPayload {
  code: Option<i32>,
}

/// Answer of the `pi_status` command.
#[derive(Serialize)]
pub struct PiStatus {
  /// A pi process was started and its stdin is still open.
  running: bool,
  /// An agent run is in progress.
  busy: bool,
  /// Why pi could not be started, if that is the case.
  error: Option<String>,
}

impl PiState {
  /// Starts pi for the app. Never fails: a start error is stored and surfaced on first use.
  /// Called once from the Tauri `setup` hook.
  pub fn start(app: &AppHandle) -> Self {
    let slot = Self::spawn(app);
    Self { app: app.clone(), slot: Mutex::new(slot) }
  }

  /// Starts a process and logs a failure; shared by [`PiState::start`] and [`PiState::restart`].
  fn spawn(app: &AppHandle) -> Result<Arc<PiProcess>, String> {
    let result = PiProcess::start(app).map(Arc::new);
    if let Err(err) = &result {
      log::error!("pi failed to start: {err}");
    }
    result
  }

  /// Clones the current process handle so the slot lock is not held while writing.
  fn current(&self) -> Result<Arc<PiProcess>, String> {
    let slot = self.slot.lock().map_err(|_| "pi state lock poisoned".to_string())?;
    match &*slot {
      Ok(process) => Ok(process.clone()),
      Err(err) => Err(format!("pi failed to start: {err}")),
    }
  }

  /// Sends one RPC command to pi. See [`PiProcess::send`].
  pub fn send(&self, command: &Value) -> Result<(), String> {
    self.current()?.send(command)
  }

  /// Reports whether pi is running and whether a turn is in progress.
  pub fn status(&self) -> PiStatus {
    match self.slot.lock() {
      Ok(slot) => match &*slot {
        Ok(process) => PiStatus {
          running: process.is_running(),
          busy: process.busy.load(Ordering::SeqCst),
          error: None,
        },
        Err(err) => PiStatus { running: false, busy: false, error: Some(err.clone()) },
      },
      Err(_) => {
        PiStatus { running: false, busy: false, error: Some("pi state lock poisoned".into()) }
      }
    }
  }

  /// Stops the current pi (if any) and starts a new one with the keys now in the keychain.
  /// The slot lock is held throughout so no command reaches a half-stopped process.
  pub fn restart(&self) -> Result<(), String> {
    let mut slot = self.slot.lock().map_err(|_| "pi state lock poisoned".to_string())?;
    if let Ok(old) = &*slot {
      old.shutdown();
    }
    *slot = Self::spawn(&self.app);
    slot.as_ref().map(|_| ()).map_err(|e| e.clone())
  }

  /// Restarts pi only when no turn is running; returns whether it restarted. Used after a
  /// provider key change: an in-flight turn must not be killed for a settings edit, and the
  /// new key then applies at the next restart.
  pub fn restart_if_idle(&self) -> Result<bool, String> {
    if self.status().busy {
      return Ok(false);
    }
    self.restart()?;
    Ok(true)
  }

  /// Stops pi if it is running. Called when the app exits.
  pub fn shutdown(&self) {
    if let Ok(slot) = self.slot.lock()
      && let Ok(process) = &*slot
    {
      process.shutdown();
    }
  }
}

impl PiProcess {
  /// Spawns pi and starts the threads that read its stdout and stderr.
  fn start(app: &AppHandle) -> Result<Self, String> {
    let bin = resolve_binary()?;
    let data_dir =
      app.path().app_data_dir().map_err(|e| format!("cannot resolve the app data folder: {e}"))?;

    // Provider keys come from the OS keychain and reach pi only as environment variables.
    let mut provider_env = secrets::load_env(&secrets::Keychain);
    // While a local model is ready, pi's llama.cpp provider is pointed at it (endpoint and
    // session key come from memory, never from a file).
    if let Some(models) = app.try_state::<crate::models::ModelsState>() {
      provider_env.extend(models.runtime.pi_env());
    }
    let mut child = rpc_command(&bin, &data_dir, &provider_env)
      .map_err(|e| format!("cannot prepare pi folders in {}: {e}", data_dir.display()))?
      .spawn()
      .map_err(|e| format!("cannot run {}: {e}", bin.display()))?;

    // All three streams are piped by `rpc_command`, so they are always present here.
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().expect("pi stdout is piped");
    let stderr = child.stderr.take().expect("pi stderr is piped");
    let pid = child.id();
    let child = Arc::new(Mutex::new(child));
    let busy = Arc::new(AtomicBool::new(false));
    let retired = Arc::new(AtomicBool::new(false));
    spawn_stdout_reader(app.clone(), stdout, child.clone(), busy.clone(), retired.clone());
    spawn_stderr_logger(stderr);

    log::info!("pi started (pid {pid}) from {}", bin.display());
    Ok(Self { child, stdin: Mutex::new(stdin), busy, retired })
  }

  /// True while the OS process is alive (it has not been reaped yet).
  fn is_running(&self) -> bool {
    match self.child.lock() {
      Ok(mut child) => matches!(child.try_wait(), Ok(None)),
      Err(_) => false,
    }
  }

  /// Writes `command` to pi's stdin as one JSONL record.
  ///
  /// Only the write is checked here: pi answers asynchronously with a `response` record
  /// (matched by the command's `id`) that arrives through [`RECORD_EVENT`].
  fn send(&self, command: &Value) -> Result<(), String> {
    // serde_json escapes control characters inside strings, so a serialized value never
    // contains a raw LF: one value is always exactly one record.
    let mut line = serde_json::to_vec(command).map_err(|e| format!("invalid command: {e}"))?;
    line.push(b'\n');

    let mut guard = self.stdin.lock().map_err(|_| "pi stdin lock poisoned".to_string())?;
    let stdin = guard.as_mut().ok_or_else(|| "pi is shutting down".to_string())?;
    stdin
      .write_all(&line)
      .and_then(|()| stdin.flush())
      .map_err(|e| format!("cannot write to pi (has it exited?): {e}"))
  }

  /// Asks pi to exit by closing its stdin, then kills it if it is still alive after
  /// [`SHUTDOWN_GRACE`]. Blocks the caller for at most that long.
  fn shutdown(&self) {
    // Mark the stop as planned before anything else, so the reader thread does not report it.
    self.retired.store(true, Ordering::SeqCst);
    // Closing stdin requests an orderly shutdown (rpc.md "Shutdown").
    if let Ok(mut stdin) = self.stdin.lock() {
      stdin.take();
    }
    let Ok(mut child) = self.child.lock() else { return };

    let deadline = Instant::now() + SHUTDOWN_GRACE;
    loop {
      match child.try_wait() {
        Ok(Some(status)) => {
          log::info!("pi exited: {status}");
          return;
        }
        Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
        _ => {
          log::warn!("pi did not exit within {SHUTDOWN_GRACE:?}, killing it");
          let _ = child.kill();
          let _ = child.wait();
          return;
        }
      }
    }
  }
}

/// Finds the pi executable.
///
/// `AION_PI_BIN` overrides everything (useful to try another pi build). In debug builds the
/// default is the copy downloaded into `pi/bin/pi/` of the repository. Release builds will
/// use the binary bundled with the app, which is not wired yet.
fn resolve_binary() -> Result<PathBuf, String> {
  if let Some(path) = std::env::var_os("AION_PI_BIN") {
    return Ok(PathBuf::from(path));
  }
  if cfg!(debug_assertions) {
    let exe = if cfg!(windows) { "pi.exe" } else { "pi" };
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../pi/bin/pi").join(exe);
    return if path.is_file() {
      Ok(path)
    } else {
      Err(format!(
        "pi not found at {} (download it as described in pi/version.json, or set AION_PI_BIN)",
        path.display()
      ))
    };
  }
  Err("the bundled pi binary is not wired into release builds yet".to_string())
}

/// Writes the `aion-prompt` and `aion-plugins` extensions and, if missing, the files they read.
///
/// Returns the two extension paths for `--extension`. The files are created here because
/// `aion-prompt` treats a missing instructions file as an error; existing ones are kept, since pi can
/// be restarted between the activation of an agent and its prompt (a provider key was saved).
fn install_extensions(data_dir: &Path) -> std::io::Result<[PathBuf; 2]> {
  let dir = layout::pi_aion_dir(data_dir);
  std::fs::create_dir_all(&dir)?;
  let prompt = dir.join("aion-prompt.ts");
  std::fs::write(&prompt, AION_PROMPT_EXTENSION)?;
  let plugins = dir.join("aion-plugins.ts");
  std::fs::write(&plugins, AION_PLUGINS_EXTENSION)?;
  let instructions = layout::active_instructions_file(data_dir);
  if !instructions.exists() {
    std::fs::write(&instructions, "")?;
  }
  let skills = active_plugins_file(data_dir);
  if !skills.exists() {
    std::fs::write(&skills, NO_ACTIVE_SKILLS)?;
  }
  Ok([prompt, plugins])
}

/// Builds the command that starts pi in RPC mode, creating the folders and files it needs.
///
/// `data_dir` is the app data folder: pi's config, sessions and working folder all live
/// under it, so pi never reads or writes the user's own `~/.pi`. The chat folders themselves
/// (`sessions/<chat>/{uploads,workspace,.pi}`) are created per chat by `session.rs`, not here;
/// pi's process only needs the staging folder of `layout.rs`. The parent environment is
/// inherited on purpose, so a provider key exported in the terminal reaches pi during
/// development. `provider_env` holds the keys read from the OS keychain; they are applied last
/// so a key saved in the app wins over one exported in the terminal.
pub fn rpc_command(
  bin: &Path,
  data_dir: &Path,
  provider_env: &[(String, String)],
) -> std::io::Result<Command> {
  let agent_dir = layout::pi_dir(data_dir);
  // pi's own session directory is the STAGING folder `sessions/_pi/`, not `sessions/`: the files pi
  // creates by itself (the `fork` command) land there and `conv_set_session` moves them into the
  // chat's `.pi/` folder. Keeping them apart means pi never scatters files among the chat folders
  // and a stray name can never collide with a chat folder (`layout::is_reserved`).
  let session_dir = layout::staging_dir(data_dir);
  for dir in [&agent_dir, &session_dir] {
    std::fs::create_dir_all(dir)?;
  }
  let [prompt_extension, plugins_extension] = install_extensions(data_dir)?;

  let mut cmd = Command::new(bin);
  cmd
    // No `--no-session`: pi persists the chat contexts as JSONL files. The shell decides where the
    // main ones live (`session.rs`, `switch_session`); `session_dir` (staging) only receives the
    // files pi creates itself. It creates no file at startup (spike T0), only once a conversation
    // is switched to or prompted.
    .args(["--mode", "rpc", "--tools", PI_TOOLS])
    // Agent instructions go through an extension, not `--append-system-prompt`: this process serves
    // every chat, and a startup option would mean a restart whenever the agent changes.
    .arg("--extension")
    .arg(prompt_extension)
    .env(AGENT_PROMPT_FILE_ENV, layout::active_instructions_file(data_dir))
    // Same reasoning for skills: `aion-plugins` swaps in the skills of the agent about to answer.
    // `--no-skills` switches off pi's own discovery (`~/.agents/skills`, the project folders...), so
    // the only skills the model sees are the ones the user enabled for that agent in the app.
    .arg("--no-skills")
    .arg("--extension")
    .arg(plugins_extension)
    .env(ACTIVE_PLUGINS_FILE_ENV, active_plugins_file(data_dir))
    // Startup cwd only: `switch_session` moves pi to `sessions/<chat>/workspace/` before a chat's
    // first prompt. The staging folder is used so pi never starts in the folder the app was launched from.
    .current_dir(&session_dir)
    // Never contact pi.dev at startup (version checks, model catalog): see CLAUDE.md.
    .env("PI_OFFLINE", "1")
    .env("PI_CODING_AGENT_DIR", &agent_dir)
    .env("PI_CODING_AGENT_SESSION_DIR", &session_dir)
    .envs(provider_env.iter().map(|(k, v)| (k, v)))
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
  Ok(cmd)
}

/// Turns one raw stdout line into record text: drops the trailing LF and an optional CR
/// (rpc.md "Framing"). Returns `Ok(None)` for blank lines.
pub fn decode_record(raw: &[u8]) -> Result<Option<&str>, std::str::Utf8Error> {
  let raw = raw.strip_suffix(b"\n").unwrap_or(raw);
  let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
  let text = std::str::from_utf8(raw)?;
  Ok((!text.trim().is_empty()).then_some(text))
}

/// Reads pi's stdout until it closes and emits each record to the UI.
///
/// Records are split with `read_until(b'\n')`, i.e. on the LF byte only. A generic line
/// reader would be wrong: rpc.md warns that U+2028/U+2029 are valid inside JSON strings.
/// stdout must be read continuously, otherwise pi stalls on backpressure.
fn spawn_stdout_reader(
  app: AppHandle,
  stdout: impl Read + Send + 'static,
  child: Arc<Mutex<Child>>,
  busy: Arc<AtomicBool>,
  retired: Arc<AtomicBool>,
) {
  thread::spawn(move || {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
      buf.clear();
      match reader.read_until(b'\n', &mut buf) {
        Ok(0) => break,
        Ok(_) => {
          // After a planned stop nothing more may reach the UI: a new process may already
          // be running and its records must not be mixed with the old one's.
          if !retired.load(Ordering::SeqCst) {
            forward_record(&app, &buf, &busy);
          }
        }
        Err(err) => {
          log::error!("reading pi stdout failed: {err}");
          break;
        }
      }
    }
    busy.store(false, Ordering::SeqCst);
    let code = wait_exit_code(&child);
    log::info!("pi stdout closed (exit code {code:?})");
    // A planned stop (restart, app exit) is not a crash: no banner in the UI.
    if !retired.load(Ordering::SeqCst) {
      let _ = app.emit(EXIT_EVENT, ExitPayload { code });
    }
  });
}

/// Parses one stdout line and emits it as [`RECORD_EVENT`]. Malformed lines are logged and
/// dropped: stdout is reserved for protocol records, so they indicate a pi bug.
/// Also tracks `busy` from the run lifecycle events.
fn forward_record(app: &AppHandle, raw: &[u8], busy: &AtomicBool) {
  match decode_record(raw) {
    Ok(Some(text)) => match serde_json::from_str::<Value>(text) {
      Ok(record) => {
        match record["type"].as_str() {
          Some("agent_start") => busy.store(true, Ordering::SeqCst),
          // `agent_settled` (not `agent_end`) is the reliable end: retries and compaction
          // can still follow an `agent_end` (rpc.md).
          Some("agent_settled") => busy.store(false, Ordering::SeqCst),
          _ => {}
        }
        if let Err(err) = app.emit(RECORD_EVENT, record) {
          log::warn!("cannot forward pi record to the UI: {err}");
        }
      }
      Err(err) => log::warn!("pi stdout line is not JSON ({err}): {text}"),
    },
    Ok(None) => {}
    Err(err) => log::warn!("pi stdout line is not UTF-8: {err}"),
  }
}

/// Logs pi's stderr. It carries diagnostics only and is never parsed as protocol (rpc.md).
fn spawn_stderr_logger(stderr: impl Read + Send + 'static) {
  thread::spawn(move || {
    let mut reader = BufReader::new(stderr);
    let mut buf = Vec::new();
    while matches!(reader.read_until(b'\n', &mut buf), Ok(n) if n > 0) {
      log::warn!("pi stderr: {}", String::from_utf8_lossy(&buf).trim_end());
      buf.clear();
    }
  });
}

/// After stdout closes, waits up to ~2 s for the exit status. Locks are held only briefly so
/// that a concurrent [`PiProcess::shutdown`] is never blocked.
fn wait_exit_code(child: &Mutex<Child>) -> Option<i32> {
  for _ in 0..40 {
    if let Ok(mut child) = child.lock()
      && let Ok(Some(status)) = child.try_wait()
    {
      return status.code();
    }
    thread::sleep(Duration::from_millis(50));
  }
  None
}

/// Sends one RPC command (a JSON object such as `{"id":"1","type":"get_state"}`) to pi.
/// Invoked by the UI; the answer comes back asynchronously as a [`RECORD_EVENT`].
#[tauri::command]
pub fn pi_send(state: tauri::State<'_, PiState>, command: Value) -> Result<(), String> {
  state.send(&command)
}

/// Reports whether pi is running and whether a turn is in progress.
#[tauri::command]
pub fn pi_status(state: tauri::State<'_, PiState>) -> PiStatus {
  state.status()
}

/// Restarts pi (stop, then start again with the keychain keys). Invoked by the "Restart"
/// button of the UI after pi stopped; a successful return means the new process is spawned.
#[tauri::command]
pub fn pi_restart(state: tauri::State<'_, PiState>) -> Result<(), String> {
  state.restart()
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::mpsc;

  /// Framing: the trailing LF is removed.
  #[test]
  fn decode_strips_lf() {
    assert_eq!(decode_record(b"{\"a\":1}\n").unwrap(), Some("{\"a\":1}"));
  }

  /// Framing: CRLF input is accepted, as rpc.md requires.
  #[test]
  fn decode_strips_crlf() {
    assert_eq!(decode_record(b"{\"a\":1}\r\n").unwrap(), Some("{\"a\":1}"));
  }

  /// Blank lines produce no record instead of a JSON parse error.
  #[test]
  fn decode_skips_blank_lines() {
    assert_eq!(decode_record(b"\n").unwrap(), None);
    assert_eq!(decode_record(b"  \r\n").unwrap(), None);
  }

  /// U+2028/U+2029 inside a JSON string must not split a record: splitting on the LF byte
  /// keeps them inside, and the record still parses to the original text.
  #[test]
  fn unicode_separators_do_not_split_records() {
    let stream = "{\"t\":\"a\u{2028}b\u{2029}c\"}\n{\"t\":\"next\"}\n";
    let mut reader = BufReader::new(stream.as_bytes());
    let mut records = Vec::new();
    let mut buf = Vec::new();
    while reader.read_until(b'\n', &mut buf).unwrap() > 0 {
      records.push(decode_record(&buf).unwrap().unwrap().to_string());
      buf.clear();
    }
    assert_eq!(records.len(), 2);
    let first: Value = serde_json::from_str(&records[0]).unwrap();
    assert_eq!(first["t"], "a\u{2028}b\u{2029}c");
  }

  /// Scenario: pi's session directory and its startup cwd are both the staging folder
  /// `sessions/_pi/` (created), so pi's own files never land among the chat folders.
  #[test]
  fn pi_starts_in_the_staging_folder() {
    let data_dir = std::env::temp_dir().join(format!("aion-pi-layout-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data_dir);
    let cmd = rpc_command(Path::new("pi"), &data_dir, &[]).unwrap();
    let session_dir = cmd
      .get_envs()
      .find(|(k, _)| *k == "PI_CODING_AGENT_SESSION_DIR")
      .and_then(|(_, v)| v)
      .unwrap();
    assert_eq!(Path::new(session_dir), data_dir.join("sessions/_pi"));
    assert_eq!(cmd.get_current_dir(), Some(data_dir.join("sessions/_pi").as_path()));
    assert!(data_dir.join("sessions/_pi").is_dir());
    assert!(!data_dir.join("files").exists(), "the old files/ tree is no longer created");
    let _ = std::fs::remove_dir_all(&data_dir);
  }

  /// Scenario: pi is started with the `aion-prompt` and `aion-plugins` extensions, `--no-skills`, and the
  /// files they read, all on disk; a restart refreshes the extensions but keeps what was already activated.
  #[test]
  fn pi_starts_with_the_prompt_extension() {
    let data_dir = std::env::temp_dir().join(format!("aion-pi-ext-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data_dir);
    let cmd = rpc_command(Path::new("pi"), &data_dir, &[]).unwrap();
    let args: Vec<_> = cmd.get_args().collect();
    let extensions: Vec<&Path> = args
      .iter()
      .enumerate()
      .filter(|(_, a)| **a == "--extension")
      .map(|(i, _)| Path::new(args[i + 1]))
      .collect();
    let [prompt, plugins] = extensions[..] else { panic!("two --extension flags expected") };
    assert_eq!(std::fs::read_to_string(prompt).unwrap(), AION_PROMPT_EXTENSION);
    assert_eq!(std::fs::read_to_string(plugins).unwrap(), AION_PLUGINS_EXTENSION);
    assert!(args.iter().any(|a| *a == "--no-skills"), "pi's own skill discovery stays off");
    let env = |name: &str| cmd.get_envs().find(|(k, _)| *k == name).and_then(|(_, v)| v).unwrap();
    let file = Path::new(env(AGENT_PROMPT_FILE_ENV));
    assert_eq!(file, layout::active_instructions_file(&data_dir));
    assert_eq!(std::fs::read_to_string(file).unwrap(), "");
    let skills = Path::new(env(ACTIVE_PLUGINS_FILE_ENV));
    assert_eq!(skills, active_plugins_file(&data_dir));
    assert_eq!(std::fs::read_to_string(skills).unwrap(), NO_ACTIVE_SKILLS);

    std::fs::write(file, "active").unwrap();
    std::fs::write(skills, "active skills").unwrap();
    std::fs::write(prompt, "old version").unwrap();
    std::fs::write(plugins, "old version").unwrap();
    rpc_command(Path::new("pi"), &data_dir, &[]).unwrap();
    assert_eq!(std::fs::read_to_string(file).unwrap(), "active");
    assert_eq!(std::fs::read_to_string(skills).unwrap(), "active skills");
    assert_eq!(std::fs::read_to_string(prompt).unwrap(), AION_PROMPT_EXTENSION);
    assert_eq!(std::fs::read_to_string(plugins).unwrap(), AION_PLUGINS_EXTENSION);
    let _ = std::fs::remove_dir_all(&data_dir);
  }

  /// Minimal OpenAI-compatible server for the test below: answers "ok" to every request and sends the
  /// request bodies to `seen`, so the test can look at what the model would receive.
  fn fake_model_server(seen: mpsc::Sender<String>) -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
      for stream in listener.incoming() {
        let Ok(mut stream) = stream else { return };
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut length = 0;
        // Headers end at the first blank line; only the body length matters here.
        loop {
          let mut line = String::new();
          if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
            break;
          }
          if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = v.trim().parse().unwrap();
          }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let _ = seen.send(String::from_utf8(body).unwrap());
        let chunk = |delta: &str, finish: &str| {
          format!(
            "data: {{\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{{\"index\":0,\"delta\":{delta},\"finish_reason\":{finish}}}]}}\n\n"
          )
        };
        let _ = write!(
          stream,
          "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{}{}data: [DONE]\n\n",
          chunk("{\"role\":\"assistant\",\"content\":\"ok\"}", "null"),
          chunk("{}", "\"stop\"")
        );
      }
    });
    port
  }

  /// End-to-end with the real pi binary and a fake model server: the instructions activated before a
  /// prompt reach the model, the next prompt uses the new ones, and an agent without instructions
  /// leaves no trace of the previous one. Guards the contract with pi's extension API across pi
  /// upgrades. Skipped when pi is not downloaded.
  #[test]
  fn agent_instructions_reach_the_model() {
    let Ok(bin) = resolve_binary() else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    let data_dir = std::env::temp_dir().join(format!("aion-pi-prompt-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data_dir);
    let (seen_tx, seen) = mpsc::channel();
    let port = fake_model_server(seen_tx);
    let mut cmd = rpc_command(&bin, &data_dir, &[]).unwrap();
    let models = serde_json::json!({ "providers": { "fake": {
      "baseUrl": format!("http://127.0.0.1:{port}/v1"),
      "api": "openai-completions", "apiKey": "x", "models": [{ "id": "m" }],
    }}});
    std::fs::write(layout::pi_dir(&data_dir).join("models.json"), models.to_string()).unwrap();
    let mut child = cmd.spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let (tx, records) = mpsc::channel::<Value>();
    thread::spawn(move || {
      for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
        if let Ok(Some(text)) = decode_record(&line) {
          let _ = tx.send(serde_json::from_str(text).unwrap());
        }
      }
    });
    let wait_for = |what: &str, matches: &dyn Fn(&Value) -> bool| {
      let deadline = Instant::now() + Duration::from_secs(20);
      loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let record = records.recv_timeout(left).unwrap_or_else(|_| panic!("no {what} from pi"));
        if matches(&record) {
          break;
        }
      }
    };

    writeln!(stdin, r#"{{"id":"m","type":"set_model","provider":"fake","modelId":"m"}}"#).unwrap();
    wait_for("set_model response", &|r| r["id"] == "m" && r["success"] == true);
    let mut ask = |instructions: &str| {
      std::fs::write(layout::active_instructions_file(&data_dir), instructions).unwrap();
      writeln!(stdin, r#"{{"id":"p","type":"prompt","message":"hi"}}"#).unwrap();
      wait_for("agent_settled", &|r| r["type"] == "agent_settled");
      seen.recv_timeout(Duration::from_secs(1)).expect("the model was called")
    };
    let first = ask("RHYME-ALWAYS");
    let second = ask("NEVER-RHYME");
    let third = ask("");
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&data_dir);

    assert!(first.contains("RHYME-ALWAYS"));
    assert!(second.contains("NEVER-RHYME") && !second.contains("RHYME-ALWAYS"));
    assert!(!third.contains("RHYME") && !third.contains("agent_instructions"));
  }

  /// End-to-end with the real pi binary and a fake model server: the skills written to
  /// `active-plugins.json` before a prompt are the only ones the model is told about; the next prompt
  /// (same pi process, no restart) sees the new set, an empty set leaves no skill behind, and a skill
  /// in the user's own `~/.agents/skills` never shows up. Guards the assumption that a replaced
  /// `systemPromptOptions.skills` is honoured by pi. Skipped when pi is not downloaded.
  #[test]
  fn active_skills_reach_the_model() {
    let Ok(bin) = resolve_binary() else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    let root = std::env::temp_dir().join(format!("aion-pi-skills-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data_dir = root.join("data");
    // A skill of the user's, in the place pi would normally discover it from: must stay invisible.
    let home = root.join("home");
    let leak = home.join(".agents/skills/leaky-skill");
    std::fs::create_dir_all(&leak).unwrap();
    std::fs::write(
      leak.join("SKILL.md"),
      "---\nname: leaky-skill\ndescription: LEAK-MARKER\n---\nbody\n",
    )
    .unwrap();
    // Two skills of ours; their files exist, as the shell guarantees.
    let skill_file = |name: &str| {
      let dir = root.join("skills").join(name);
      std::fs::create_dir_all(&dir).unwrap();
      let file = dir.join("SKILL.md");
      std::fs::write(&file, format!("---\nname: {name}\ndescription: d\n---\nbody\n")).unwrap();
      file
    };
    let write_active = |names: &[&str]| {
      let skills: Vec<Value> = names
        .iter()
        .map(|n| {
          serde_json::json!({ "name": format!("aion:{n}"), "description": format!("DESC-{n}"),
            "filePath": skill_file(n) })
        })
        .collect();
      let doc = serde_json::json!({ "version": 1, "skills": skills });
      std::fs::write(active_plugins_file(&data_dir), doc.to_string()).unwrap();
    };

    let (seen_tx, seen) = mpsc::channel();
    let port = fake_model_server(seen_tx);
    let mut cmd = rpc_command(&bin, &data_dir, &[]).unwrap();
    cmd.env("HOME", &home);
    let models = serde_json::json!({ "providers": { "fake": {
      "baseUrl": format!("http://127.0.0.1:{port}/v1"),
      "api": "openai-completions", "apiKey": "x", "models": [{ "id": "m" }],
    }}});
    std::fs::write(layout::pi_dir(&data_dir).join("models.json"), models.to_string()).unwrap();
    let mut child = cmd.spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let (tx, records) = mpsc::channel::<Value>();
    thread::spawn(move || {
      for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
        if let Ok(Some(text)) = decode_record(&line) {
          let _ = tx.send(serde_json::from_str(text).unwrap());
        }
      }
    });
    let wait_for = |what: &str, matches: &dyn Fn(&Value) -> bool| {
      let deadline = Instant::now() + Duration::from_secs(20);
      loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let record = records.recv_timeout(left).unwrap_or_else(|_| panic!("no {what} from pi"));
        if matches(&record) {
          break;
        }
      }
    };

    writeln!(stdin, r#"{{"id":"m","type":"set_model","provider":"fake","modelId":"m"}}"#).unwrap();
    wait_for("set_model response", &|r| r["id"] == "m" && r["success"] == true);
    let mut ask = |names: &[&str]| {
      write_active(names);
      writeln!(stdin, r#"{{"id":"p","type":"prompt","message":"hi"}}"#).unwrap();
      wait_for("agent_settled", &|r| r["type"] == "agent_settled");
      seen.recv_timeout(Duration::from_secs(1)).expect("the model was called")
    };
    let first = ask(&["alpha"]);
    let second = ask(&["beta"]);
    let third = ask(&[]);
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&root);

    assert!(first.contains("aion:alpha") && first.contains("DESC-alpha"));
    assert!(first.contains("skills/alpha/SKILL.md"), "the model needs the path to read");
    assert!(second.contains("aion:beta") && !second.contains("aion:alpha"));
    assert!(!third.contains("aion:") && !third.contains("available_skills"));
    for body in [&first, &second, &third] {
      assert!(!body.contains("LEAK-MARKER") && !body.contains("leaky-skill"));
    }
  }

  /// Scenario: the asset protocol scope exposes only `uploads/` and `workspace/` of the chat
  /// folders (Tauri globs: `*` stays inside one path segment, `**` is recursive), never `.pi/`
  /// (pi's JSONL contexts) or `_pi/`, so the WebView cannot read the model context.
  #[test]
  fn asset_scope_exposes_only_uploads_and_workspace() {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let scope = conf["app"]["security"]["assetProtocol"]["scope"].as_array().unwrap();
    let scope: Vec<&str> = scope.iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(scope, ["$APPDATA/sessions/*/uploads/**", "$APPDATA/sessions/*/workspace/**"]);
  }

  /// End-to-end with the real pi binary: spawn it in RPC mode, send `get_state` and expect a
  /// successful response with the same id. Needs no API key. Skipped when pi is not downloaded.
  #[test]
  fn pi_answers_get_state() {
    let Ok(bin) = resolve_binary() else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    let data_dir = std::env::temp_dir().join(format!("aion-pi-test-{}", std::process::id()));
    let mut child = rpc_command(&bin, &data_dir, &[]).unwrap().spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();

    // Read on a separate thread so a misbehaving pi fails the test instead of hanging it.
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
      let mut reader = BufReader::new(stdout);
      let mut buf = Vec::new();
      while reader.read_until(b'\n', &mut buf).unwrap_or(0) > 0 {
        if let Ok(Some(text)) = decode_record(&buf) {
          let _ = tx.send(serde_json::from_str::<Value>(text).unwrap());
        }
        buf.clear();
      }
    });

    stdin.write_all(b"{\"id\":\"test-1\",\"type\":\"get_state\"}\n").unwrap();
    stdin.flush().unwrap();

    let deadline = Instant::now() + Duration::from_secs(20);
    let response = loop {
      let left = deadline.saturating_duration_since(Instant::now());
      let record = rx.recv_timeout(left).expect("no get_state response from pi within 20 s");
      if record["id"] == "test-1" {
        break record;
      }
    };
    assert_eq!(response["type"], "response");
    assert_eq!(response["command"], "get_state");
    assert_eq!(response["success"], true, "pi answered: {response}");

    // Orderly shutdown: closing stdin must make pi exit on its own.
    drop(stdin);
    let deadline = Instant::now() + SHUTDOWN_GRACE;
    while child.try_wait().unwrap().is_none() {
      if Instant::now() > deadline {
        let _ = child.kill();
        panic!("pi did not exit after stdin was closed");
      }
      thread::sleep(Duration::from_millis(50));
    }
    let _ = std::fs::remove_dir_all(&data_dir);
  }
}
