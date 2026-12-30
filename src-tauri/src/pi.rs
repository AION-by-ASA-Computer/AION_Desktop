//! pi child processes owned by the shell.
//!
//! Spawns the official pi binary in RPC mode (`pi --mode rpc`), writes JSONL commands to its
//! stdin and forwards every record pi prints on stdout to the UI as the Tauri event
//! `pi://record`. The UI never talks to pi directly: it goes through the `pi_send` command.
//!
//! Scope: one pi per *lane* (`lane.rs`). A pi process runs one turn at a time, so chats
//! and side threads that answer together are spread over the `main` lane and up to three `side-N`
//! lanes (the UI chooses, `ui/src/data/adapters/pi/lanes.ts`). `main` runs for the whole life of the
//! app; a side lane starts at its first command and is stopped when it has been idle for
//! [`SIDE_IDLE`]. Each conversation has its own session file
//! (`sessions/<chat folder>/.pi/<conversation>.jsonl`, see `session.rs`) and the UI moves a lane between
//! them with `switch_session`. A lane can be restarted (after a crash, or when a provider key changes).
//! Windows Job Objects come later (architecture doc, "Ciclo di vita di pi"). Protocol reference:
//! `pi/bin/pi/docs/rpc.md`.
//!
//! Other modules run a pi of their own next to these: `agent_writer.rs` and
//! `command_explainer.rs` (short-lived), `automations/runner.rs` (one per run, through
//! [`PiProcess::start_run`]). They share the binary lookup, the environment ([`pi_environment`]) and the keys ([`provider_env`]).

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

use crate::lane::{Caller, Lane};
use crate::mcp_bridge::{self, Bridge};
use crate::permissions::gate::{self, ChatStore, Gate, IndexStore};
use crate::{exec_path, layout, secrets};

/// Event carrying one stdout record of pi (response, session event or extension UI request). This is
/// the name for the main lane; a side lane adds its id ([`Lane::event`]).
pub const RECORD_EVENT: &str = "pi://record";
/// Event emitted once when pi's stdout closes, i.e. the process exited or is exiting. Named per lane
/// like [`RECORD_EVENT`].
pub const EXIT_EVENT: &str = "pi://exit";

/// How long pi gets to finish pending work after stdin is closed before it is killed.
/// pi waits for in-flight work on shutdown (rpc.md "Shutdown"), so this must not be too short.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

/// How long a side lane may stay unused before it is stopped to give its memory back. Long enough to
/// read an answer and write the next question without waiting for pi to start again.
const SIDE_IDLE: Duration = Duration::from_secs(5 * 60);

/// Quiet time after which a side lane is safe to stop even though its keys or models changed. A turn
/// is prepared with several commands in a row (open the session, choose the model, prompt) during
/// which pi is not "busy" yet: stopping it in between would send the prompt to an empty session.
const SIDE_QUIET: Duration = Duration::from_secs(10);

/// How often the side lanes are checked against the two limits above.
const SIDE_CHECK: Duration = Duration::from_secs(15);

/// Tools declared to the model: every built-in tool of pi (file access `read`/`edit`/`write`,
/// search `grep`/`find`/`ls`, shell `bash`) plus `codemode` (QuickJS sandbox). Enabled wholesale
/// for now by explicit product decision; the plan is to narrow this per profile later
/// (architecture doc, "Tool attivi").
///
/// `mcp__*` keeps the tools of the plugins' MCP servers, including the agent browser (the `browser`
/// server of the built-in plugin). It is required: `mcp.md` says `--tools` leaves MCP tools alone,
/// but pi 1.10 drops the tools of servers an extension registers at run time (`aion-mcp` does, on
/// every message) when no entry starts with `mcp__`; the model then never sees them (checked with
/// the real pi and `aion-mcp`). Which MCP tools may run is still decided by `aion-permissions`.
///
/// `sandbox_install` and `apply_file` are registered by the `aion-permissions` extension (Python
/// packages for the chat, `python/packages.rs`; documents of the user, `documents/`): pi 1.10
/// declares an extension's tool only when `--tools` names it.
const PI_TOOLS: &str = "read,bash,edit,write,grep,find,ls,codemode,sandbox_install,apply_file,plan_step_done,render_chart,ask_user,mcp__*";

/// Source of the `aion-prompt` extension, which adds the instructions of the chat's agent to the system
/// prompt. Embedded in the binary and written to disk at every start, so the extension always matches
/// this version of the shell and works the same in development and in a release.
const AION_PROMPT_EXTENSION: &str = include_str!("../../pi/extensions/aion-prompt.ts");

/// Variable telling `aion-prompt` which file holds the instructions of the agent about to answer.
const AGENT_PROMPT_FILE_ENV: &str = "AION_AGENT_PROMPT_FILE";

/// Variable telling `aion-prompt` which file lists the folders attached to the chat about to answer.
const ATTACHED_FOLDERS_FILE_ENV: &str = "AION_ATTACHED_FOLDERS_FILE";

/// Variable telling `aion-prompt` which file describes the project of the chat about to answer
/// (`null` for a chat outside projects; written by `projects::active::write_active_project`).
const ACTIVE_PROJECT_FILE_ENV: &str = "AION_ACTIVE_PROJECT_FILE";
/// Same channel for the passage a side thread was opened from.
const ACTIVE_SIDE_THREAD_FILE_ENV: &str = "AION_ACTIVE_SIDE_THREAD_FILE";

/// Source of the `aion-plugins` extension, embedded like [`AION_PROMPT_EXTENSION`]: it replaces the
/// skills pi puts in the prompt with the ones enabled for the chat's agent.
const AION_PLUGINS_EXTENSION: &str = include_str!("../../pi/extensions/aion-plugins.ts");

/// Source of the `aion-mcp` extension: runs pi's MCP support with the servers of the agent's
/// plugins and keeps OAuth tokens in the keychain. It talks to the
/// shell through `mcp_bridge.rs`. Embedded like the other extensions.
const AION_MCP_EXTENSION: &str = include_str!("../../pi/extensions/aion-mcp.ts");
/// Lock between pi processes, imported by `aion-mcp` as `./aion-mcp-lock.ts`: written next to it.
const AION_MCP_LOCK: &str = include_str!("../../pi/extensions/aion-mcp-lock.ts");

/// Source of the `aion-permissions` extension: asks the shell before every tool call. It talks to
/// `permissions/gate.rs`. Embedded like the other extensions.
const AION_PERMISSIONS_EXTENSION: &str = include_str!("../../pi/extensions/aion-permissions.ts");

/// Source of the `aion-plan` extension (Plan Mode: read-only planning, plan widget, execution
/// progress). Embedded like the other extensions.
const AION_PLAN_EXTENSION: &str = include_str!("../../pi/extensions/aion-plan.ts");

/// Pure helpers of `aion-plan`, imported by it as `./aion-plan-utils.ts`: it must be written next
/// to the extension under exactly that name. It is not an extension, so no `--extension` flag.
const AION_PLAN_UTILS: &str = include_str!("../../pi/extensions/aion-plan-utils.ts");

/// Source of the `aion-charts` extension (the `render_chart` tool: inline charts in the chat).
/// Embedded like the other extensions.
const AION_CHARTS_EXTENSION: &str = include_str!("../../pi/extensions/aion-charts.ts");

/// Pure helpers of `aion-charts`, imported by it as `./aion-charts-utils.ts`: written next to the
/// extension under exactly that name; not an extension, so no `--extension` flag.
const AION_CHARTS_UTILS: &str = include_str!("../../pi/extensions/aion-charts-utils.ts");

/// Source of the `aion-ask` extension (the `ask_user` tool: questions to the user as a card in the
/// chat). Embedded like the other extensions.
const AION_ASK_EXTENSION: &str = include_str!("../../pi/extensions/aion-ask.ts");

/// Pure helpers of `aion-ask`, imported by it and by `aion-plan` as `./aion-ask-utils.ts`: written next
/// to the extensions under exactly that name; not an extension, so no `--extension` flag.
const AION_ASK_UTILS: &str = include_str!("../../pi/extensions/aion-ask-utils.ts");

/// Source of the `aion-context` extension (what fills the model's context, for the meter in the
/// composer). Embedded like the other extensions.
const AION_CONTEXT_EXTENSION: &str = include_str!("../../pi/extensions/aion-context.ts");

/// Helper module of `aion-context.ts` (its relative import): written beside it, no `--extension` flag.
const AION_CONTEXT_UTILS: &str = include_str!("../../pi/extensions/aion-context-utils.ts");

/// Tells `aion-ask` whether somebody can answer: `1` for an automation run, where the agent gets no
/// `ask_user` tool and is told to decide by itself. Always set, so a value inherited from the
/// environment of the app never counts.
const UNATTENDED_ENV: &str = "AION_UNATTENDED";

/// Environment variable through which `aion-plugins` finds the JSON file of the active skills.
const ACTIVE_PLUGINS_FILE_ENV: &str = "AION_ACTIVE_PLUGINS_FILE";

/// What `active-plugins.json` holds until an agent is activated: format version 1, no skills.
const NO_ACTIVE_SKILLS: &str = r#"{"version":1,"skills":[]}"#;

/// `<data>/pi/aion/active-plugins.json`: skills enabled for the agent answering the current turn.
#[cfg(test)]
fn active_plugins_file(data_dir: &Path) -> PathBuf {
  layout::pi_aion_dir(data_dir).join("active-plugins.json")
}

/// Starts the pi of a lane. A parameter of [`PiState`] so its rules can be tested without an app.
type Spawner = Box<dyn Fn(Lane) -> Result<PiProcess, String> + Send + Sync>;

/// Managed Tauri state: the pi processes of the lanes.
pub struct PiState {
  spawner: Spawner,
  /// One entry per lane, by [`Lane::index`].
  slots: Vec<Slot>,
  /// Set while the app is exiting or being updated: no side lane may start again then.
  closed: AtomicBool,
}

/// The process of one lane.
struct Slot {
  /// `None` for a side lane that is not needed now. An error is kept so `pi_send` reports it to the
  /// UI instead of failing silently. Behind a mutex because [`PiState::restart`] swaps the process.
  process: Mutex<Option<Result<Arc<PiProcess>, String>>>,
  /// Last time a command was sent, for the idle limits.
  last_used: Mutex<Instant>,
  /// Side lanes only: the keys or models changed while it was in use, stop it as soon as it is quiet
  /// (the next command starts it again with the new ones).
  stale: AtomicBool,
}

impl Slot {
  fn new() -> Self {
    Self {
      process: Mutex::new(None),
      last_used: Mutex::new(Instant::now()),
      stale: AtomicBool::new(false),
    }
  }

  fn touch(&self) {
    if let Ok(mut last) = self.last_used.lock() {
      *last = Instant::now();
    }
  }

  /// True when no turn is running and nothing was sent for `limit`.
  fn quiet_for(&self, process: &PiProcess, limit: Duration) -> bool {
    !process.busy.load(Ordering::SeqCst)
      && self.last_used.lock().is_ok_and(|last| last.elapsed() >= limit)
  }
}

/// A running `pi --mode rpc` child and the write end of its stdin.
pub struct PiProcess {
  /// Shared with the stdout reader thread, which collects the exit status.
  child: Arc<Mutex<Child>>,
  /// `None` once shutdown has started: dropping stdin is how pi is asked to exit.
  /// Shared with the MCP bridge, which answers pi's private requests from its own threads.
  stdin: Arc<Mutex<Option<ChildStdin>>>,
  /// Private channel to the `aion-mcp` extension (see `mcp_bridge.rs`); one per process because
  /// its nonce is only valid for the pi it was given to.
  bridge: Arc<Bridge>,
  /// Private channel to the `aion-permissions` extension, which decides what may run.
  gate: Arc<Gate>,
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
  pub busy: bool,
  /// Why pi could not be started, if that is the case.
  error: Option<String>,
}

impl PiState {
  /// Starts the main pi of the app. Never fails: a start error is stored and surfaced on first use.
  /// Called once from the Tauri `setup` hook, which then manages the state; the thread started here
  /// stops the side lanes that are no longer needed.
  pub fn start(app: &AppHandle) -> Self {
    let handle = app.clone();
    let state = Self::with_spawner(Box::new(move |lane| PiProcess::start(&handle, lane)));
    let handle = app.clone();
    thread::spawn(move || {
      loop {
        thread::sleep(SIDE_CHECK);
        if let Some(state) = handle.try_state::<PiState>() {
          state.stop_unused(SIDE_IDLE, SIDE_QUIET);
        }
      }
    });
    state
  }

  /// The state with its main lane running, whatever starts the processes.
  fn with_spawner(spawner: Spawner) -> Self {
    let state = Self {
      spawner,
      slots: Lane::all().map(|_| Slot::new()).collect(),
      closed: AtomicBool::new(false),
    };
    if let Ok(mut slot) = state.slot(Lane::MAIN).process.lock() {
      *slot = Some(state.spawn(Lane::MAIN));
    }
    state
  }

  fn slot(&self, lane: Lane) -> &Slot {
    &self.slots[lane.index()]
  }

  /// Starts the process of a lane and logs a failure.
  fn spawn(&self, lane: Lane) -> Result<Arc<PiProcess>, String> {
    let result = (self.spawner)(lane).map(Arc::new);
    if let Err(err) = &result {
      log::error!("pi ({}) failed to start: {err}", lane.id());
    }
    result
  }

  /// Clones the process handle of a lane so the slot lock is not held while writing.
  ///
  /// A side lane that is not running (never used, stopped for being idle, crashed) is started here:
  /// it holds nothing the UI cannot set again, because every turn first checks which session pi has
  /// open. The main lane is restarted only by the user, from the "pi stopped" banner.
  fn current(&self, lane: Lane) -> Result<Arc<PiProcess>, String> {
    let mut slot =
      self.slot(lane).process.lock().map_err(|_| "pi state lock poisoned".to_string())?;
    let running = matches!(&*slot, Some(Ok(process)) if process.is_running());
    if !lane.is_main() && !running {
      if self.closed.load(Ordering::SeqCst) {
        return Err("pi is shutting down".into());
      }
      self.slot(lane).stale.store(false, Ordering::SeqCst);
      *slot = Some(self.spawn(lane));
    }
    match &*slot {
      Some(Ok(process)) => Ok(process.clone()),
      Some(Err(err)) => Err(format!("pi failed to start: {err}")),
      None => Err("pi is not running".into()),
    }
  }

  /// Sends one RPC command to the pi of a lane, starting a side lane if needed. See
  /// [`PiProcess::send`].
  pub fn send(&self, lane: Lane, command: &Value) -> Result<(), String> {
    self.slot(lane).touch();
    self.current(lane)?.send(command)
  }

  /// The MCP bridge of the main process, for the commands that start an MCP action.
  pub fn bridge(&self) -> Result<Arc<Bridge>, String> {
    Ok(self.current(Lane::MAIN)?.bridge.clone())
  }

  /// The permission gate of a lane, or `None` when its pi is not running (a side lane is started).
  pub fn running_gate(&self, lane: Lane) -> Option<Arc<Gate>> {
    self.slot(lane).touch();
    self.current(lane).ok().filter(|p| p.is_running()).map(|p| p.gate.clone())
  }

  /// Reports whether the pi of a lane is running and whether a turn is in progress. A side lane that
  /// is not needed now is reported as not running, without an error.
  pub fn status(&self, lane: Lane) -> PiStatus {
    match self.slot(lane).process.lock() {
      Ok(slot) => match &*slot {
        Some(Ok(process)) => PiStatus {
          running: process.is_running(),
          busy: process.busy.load(Ordering::SeqCst),
          error: None,
        },
        Some(Err(err)) => PiStatus { running: false, busy: false, error: Some(err.clone()) },
        None => PiStatus { running: false, busy: false, error: None },
      },
      Err(_) => {
        PiStatus { running: false, busy: false, error: Some("pi state lock poisoned".into()) }
      }
    }
  }

  /// True while any lane is answering. Used by the updater: an installation stops every pi.
  pub fn any_busy(&self) -> bool {
    Lane::all().any(|lane| self.status(lane).busy)
  }

  /// Stops the pi of a lane (if any) and starts a new one with the keys now in the keychain.
  /// The slot lock is held throughout so no command reaches a half-stopped process.
  pub fn restart(&self, lane: Lane) -> Result<(), String> {
    // Also reached when an update failed after everything was stopped: the lanes work again.
    self.closed.store(false, Ordering::SeqCst);
    let mut slot =
      self.slot(lane).process.lock().map_err(|_| "pi state lock poisoned".to_string())?;
    if let Some(Ok(old)) = &*slot {
      old.shutdown();
    }
    self.slot(lane).stale.store(false, Ordering::SeqCst);
    let new = self.spawn(lane);
    let outcome = new.as_ref().map(|_| ()).map_err(|e| e.clone());
    *slot = Some(new);
    outcome
  }

  /// Makes a change of provider keys or models reach every lane without killing a running turn.
  /// The main pi is restarted now when it is idle; the return value tells whether it was, and if not
  /// the change applies at its next restart. Side lanes are only marked: they are stopped as soon as
  /// they are quiet and start again, with the new keys, when a thread needs them.
  pub fn restart_if_idle(&self) -> Result<bool, String> {
    for lane in Lane::all().filter(|lane| !lane.is_main()) {
      self.slot(lane).stale.store(true, Ordering::SeqCst);
    }
    self.stop_unused(SIDE_IDLE, SIDE_QUIET);
    if self.status(Lane::MAIN).busy {
      return Ok(false);
    }
    self.restart(Lane::MAIN)?;
    Ok(true)
  }

  /// Stops the side lanes unused for `idle`, and the stale ones quiet for `quiet`. Called every
  /// [`SIDE_CHECK`] with the limits of this module (tests pass shorter ones). It is a planned stop,
  /// so the UI is not told: the next command simply starts the lane again.
  fn stop_unused(&self, idle: Duration, quiet: Duration) {
    for lane in Lane::all().filter(|lane| !lane.is_main()) {
      let state = self.slot(lane);
      let limit = if state.stale.load(Ordering::SeqCst) { quiet } else { idle };
      let Ok(mut slot) = state.process.lock() else { continue };
      // The lock stays held during the stop, so a command that arrives now waits and then starts
      // a new process instead of being written to one that is closing.
      if let Some(Ok(process)) = &*slot
        && state.quiet_for(process, limit)
      {
        log::info!("pi ({}) stopped: not in use", lane.id());
        process.shutdown();
        *slot = None;
      }
    }
  }

  /// Stops every pi that is running. Called when the app exits. In parallel: each one may take up to
  /// [`SHUTDOWN_GRACE`].
  pub fn shutdown(&self) {
    self.closed.store(true, Ordering::SeqCst);
    thread::scope(|scope| {
      for slot in &self.slots {
        scope.spawn(|| {
          if let Ok(slot) = slot.process.lock()
            && let Some(Ok(process)) = &*slot
          {
            process.shutdown();
          }
        });
      }
    });
  }
}

/// Receiver of the records of a pi process: called from the stdout reader thread, in order, for every
/// record the private channels did not take. For an automation run it owns whatever it needs
/// (typically an `mpsc::Sender`); when pi's stdout closes the reader drops it, so a disconnected
/// channel tells the runner that pi is gone.
pub(crate) type Sink = Box<dyn FnMut(Value) + Send>;

/// Called once when a process ends by itself, with its exit code when known.
type OnExit = Box<dyn FnOnce(Option<i32>) + Send>;

/// How the pi of an automation run differs from the ones of the chats (see `automations/runner.rs`):
/// its files live in a private folder, nobody answers permission questions, and its records must
/// never reach the UI stream or they would corrupt the open chat.
pub(crate) struct RunOptions {
  /// Folder holding this process's `active-*` files (instead of the shared `pi/aion`).
  pub aion_dir: PathBuf,
  /// False: a permission question is refused (see [`Gate::for_run`]).
  pub interactive: bool,
  /// The chat of the run, the only one this pi serves: it uses the browser tabs of that chat.
  pub chat: String,
  /// Where the records go instead of [`RECORD_EVENT`].
  pub sink: Sink,
}

/// Everything that distinguishes one pi process from another; the rest of the start is common.
struct Launch {
  /// Folder with the `active-*` files this process reads.
  aion_dir: PathBuf,
  /// False: a permission question is refused instead of asked (see [`Gate::for_run`]).
  interactive: bool,
  /// Where the records go.
  sink: Sink,
  /// Told about an unplanned exit; `None` when nobody shows it.
  on_exit: Option<OnExit>,
  /// The chats' Python environments for `bash`; `None` for an automation run.
  python: Option<Arc<crate::python::PythonEnvs>>,
  /// Who this pi is for the agent browser, which is shared by all of them.
  caller: Caller,
  /// Whether the user is away, for the agent's questions; `None` for an automation run, which has none.
  away: Option<gate::Away>,
  /// The only chat it serves; `None` for a lane, whose chat changes ([`crate::mcp_bridge::Env::chat`]).
  chat: Option<String>,
}

impl PiProcess {
  /// Spawns the pi of a lane: its records and its exit go to the UI, under the lane's own events.
  fn start(app: &AppHandle, lane: Lane) -> Result<Self, String> {
    let bin = resolve_binary(app)?;
    let data_dir =
      app.path().app_data_dir().map_err(|e| format!("cannot resolve the app data folder: {e}"))?;
    let home = app.path().home_dir().map_err(|e| format!("cannot resolve the home folder: {e}"))?;
    let record_event = lane.event(RECORD_EVENT);
    let exit_event = lane.event(EXIT_EVENT);
    let (records, exits, presence) = (app.clone(), app.clone(), app.clone());
    let launch = Launch {
      aion_dir: lane.aion_dir(&data_dir),
      interactive: true,
      sink: Box::new(move |record| {
        if let Err(err) = records.emit(&record_event, record) {
          log::warn!("cannot forward pi record to the UI: {err}");
        }
      }),
      on_exit: Some(Box::new(move |code| {
        let _ = exits.emit(&exit_event, ExitPayload { code });
      })),
      // Managed by `lib.rs` before the main pi starts.
      python: app.try_state::<Arc<crate::python::PythonEnvs>>().map(|s| s.inner().clone()),
      caller: Caller::Lane(lane),
      away: Some(Arc::new(move || crate::lifecycle::user_away(&presence))),
      chat: None,
    };
    let chats = Arc::new(IndexStore(app.clone()));
    Self::spawn(&bin, &data_dir, &home, &provider_env(app), chats, launch)
  }

  /// Spawns a dedicated pi for one automation run. Same binary, environment and keys as the shared
  /// one, but with the private folder, sink and permission behaviour of `options`. No `AppHandle`
  /// is needed, which keeps the runner testable against the real pi.
  pub(crate) fn start_run(
    bin: &Path,
    data_dir: &Path,
    home: &Path,
    provider_env: &[(String, String)],
    chats: Arc<dyn ChatStore>,
    options: RunOptions,
  ) -> Result<Self, String> {
    let RunOptions { aion_dir, interactive, chat, sink } = options;
    let launch = Launch {
      aion_dir,
      interactive,
      sink,
      on_exit: None,
      python: None,
      caller: Caller::Automation,
      away: None,
      chat: Some(chat),
    };
    Self::spawn(bin, data_dir, home, provider_env, chats, launch)
  }

  /// The common start of every pi process that serves a conversation.
  fn spawn(
    bin: &Path,
    data_dir: &Path,
    home: &Path,
    provider_env: &[(String, String)],
    chats: Arc<dyn ChatStore>,
    launch: Launch,
  ) -> Result<Self, String> {
    let Launch { aion_dir, interactive, sink, on_exit, python, caller, away, chat } = launch;
    // The nonce of the private MCP channel is valid for this process only. Local MCP servers must
    // not inherit the provider keys pi holds, so the bridge also learns which variables to blank.
    let nonce = mcp_bridge::new_nonce();
    let mut command = rpc_command_in(bin, data_dir, provider_env, &aion_dir)
      .map_err(|e| format!("cannot prepare pi folders in {}: {e}", data_dir.display()))?;
    command.env(mcp_bridge::NONCE_ENV, &nonce);
    let gate_nonce = mcp_bridge::new_nonce();
    command.env(gate::NONCE_ENV, &gate_nonce);
    command.env(UNATTENDED_ENV, if interactive { "0" } else { "1" });
    let mut child = command.spawn().map_err(|e| format!("cannot run {}: {e}", bin.display()))?;

    // All three streams are piped by `rpc_command`, so they are always present here.
    let stdin = Arc::new(Mutex::new(child.stdin.take()));
    let stdout = child.stdout.take().expect("pi stdout is piped");
    let stderr = child.stderr.take().expect("pi stderr is piped");
    let pid = child.id();
    let child = Arc::new(Mutex::new(child));
    let busy = Arc::new(AtomicBool::new(false));
    let retired = Arc::new(AtomicBool::new(false));
    let writer_stdin = stdin.clone();
    let write: mcp_bridge::Writer = Arc::new(move |record| write_record(&writer_stdin, record));
    let hidden_env = mcp_bridge::blank_env(provider_env);
    let plugins_file = layout::active_plugins_file_in(&aion_dir);
    let gate = Arc::new(
      Gate::new(
        gate_nonce,
        data_dir.to_path_buf(),
        home.to_path_buf(),
        hidden_env.clone(),
        write.clone(),
        chats,
        python,
      )
      .for_run(plugins_file.clone(), interactive)
      .with_presence(away),
    );
    let bridge = Arc::new(
      Bridge::new(
        nonce,
        data_dir.to_path_buf(),
        hidden_env,
        write,
        Arc::new(crate::plugins::secrets_store()),
        Arc::new(crate::plugins::oauth_store()),
      )
      .for_process(plugins_file, caller, chat),
    );
    spawn_stdout_reader(
      on_exit,
      sink,
      stdout,
      child.clone(),
      busy.clone(),
      retired.clone(),
      bridge.clone(),
      gate.clone(),
    );
    spawn_stderr_logger(stderr);

    log::info!("pi started (pid {pid}) from {}", bin.display());
    Ok(Self { child, stdin, bridge, gate, busy, retired })
  }

  /// The permission gate of this process (the runner activates the chat on it and collects the
  /// refused confirmations from it).
  pub(crate) fn gate(&self) -> &Arc<Gate> {
    &self.gate
  }

  /// Kills the process at once (a run that exceeded its time limit) and reaps it. Marks the stop
  /// as planned first, like [`PiProcess::shutdown`].
  pub(crate) fn kill(&self) {
    self.retired.store(true, Ordering::SeqCst);
    if let Ok(mut stdin) = self.stdin.lock() {
      stdin.take();
    }
    if let Ok(mut child) = self.child.lock() {
      let _ = child.kill();
      let _ = child.wait();
    }
  }

  /// True while the OS process is alive (it has not been reaped yet).
  pub(crate) fn is_running(&self) -> bool {
    match self.child.lock() {
      Ok(mut child) => matches!(child.try_wait(), Ok(None)),
      Err(_) => false,
    }
  }

  /// Writes `command` to pi's stdin as one JSONL record.
  ///
  /// Only the write is checked here: pi answers asynchronously with a `response` record
  /// (matched by the command's `id`) that arrives through [`RECORD_EVENT`].
  pub(crate) fn send(&self, command: &Value) -> Result<(), String> {
    write_record(&self.stdin, command)
  }

  /// Asks pi to exit by closing its stdin, then kills it if it is still alive after
  /// [`SHUTDOWN_GRACE`]. Blocks the caller for at most that long.
  pub(crate) fn shutdown(&self) {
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

/// Writes `command` to pi's stdin as one JSONL record. Shared by [`PiProcess::send`] and the MCP
/// bridge, which both write from different threads: the mutex keeps records from interleaving.
fn write_record(stdin: &Mutex<Option<ChildStdin>>, command: &Value) -> Result<(), String> {
  // serde_json escapes control characters inside strings, so a serialized value never
  // contains a raw LF: one value is always exactly one record.
  let mut line = serde_json::to_vec(command).map_err(|e| format!("invalid command: {e}"))?;
  line.push(b'\n');

  let mut guard = stdin.lock().map_err(|_| "pi stdin lock poisoned".to_string())?;
  let stdin = guard.as_mut().ok_or_else(|| "pi is shutting down".to_string())?;
  stdin
    .write_all(&line)
    .and_then(|()| stdin.flush())
    .map_err(|e| format!("cannot write to pi (has it exited?): {e}"))
}

/// Environment variables that let pi reach the model providers.
///
/// The keys of the enabled remote connections come from the OS keychain and reach pi only as environment variables. While a local
/// model is ready, its session key is added too (it comes from memory, never from a file). Read at
/// every spawn, so each process gets the keys saved at that moment.
pub(crate) fn provider_env(app: &AppHandle) -> Vec<(String, String)> {
  // Called before every pi spawn (chat and agent writer): the picker must offer only Hub models
  // and AION remote connections, so drop leftovers (foreign providers, default model, credentials)
  // pi would otherwise list. Best effort, never blocks pi. Not in `pi_environment`: the
  // integration tests there deliberately use a fake provider.
  if let Ok(dir) = app.path().app_data_dir() {
    let _ = crate::models::pi_config::sanitize(&dir.join("pi"));
  }
  let mut env = secrets::load_env(&secrets::Keychain, &crate::models::remote::active_ids(app));
  if let Some(models) = app.try_state::<crate::models::ModelsState>() {
    env.extend(models.runtime.pi_env());
  }
  env
}

/// Finds the pi executable.
///
/// `AION_PI_BIN` overrides everything (useful to try another pi build). Debug builds use the copy
/// downloaded into `pi/bin/pi/` of the repository (`pnpm setup:pi`). Release builds use the pi
/// that ships inside the app, in the `pi/` folder of the bundle's resource directory (staged by
/// `build/fetch-sidecars.mjs`, mapped by `tauri.release.conf.json`).
pub(crate) fn resolve_binary(app: &AppHandle) -> Result<PathBuf, String> {
  locate_binary(
    std::env::var_os("AION_PI_BIN"),
    app.path().resource_dir().ok().as_deref(),
    cfg!(debug_assertions),
  )
}

/// [`resolve_binary`] without an `AppHandle`, for the integration tests (which run as debug
/// builds and therefore only ever need the override or the repository copy).
#[cfg(test)]
pub(crate) fn resolve_dev_binary() -> Result<PathBuf, String> {
  locate_binary(std::env::var_os("AION_PI_BIN"), None, true)
}

/// Name of the pi executable on this OS.
fn pi_exe_name() -> &'static str {
  if cfg!(windows) { "pi.exe" } else { "pi" }
}

/// The lookup behind [`resolve_binary`], with its inputs passed in so tests can cover the release
/// layout without a running app or process-wide environment changes.
///
/// Order: `env_override` (the value of `AION_PI_BIN`), then, when `debug`, the repository copy
/// in `pi/bin/pi/`, otherwise `<resource_dir>/pi/pi[.exe]`. The error names the path that was
/// searched, since "pi not found" is the first thing a broken installation shows.
fn locate_binary(
  env_override: Option<std::ffi::OsString>,
  resource_dir: Option<&Path>,
  debug: bool,
) -> Result<PathBuf, String> {
  if let Some(path) = env_override {
    return Ok(PathBuf::from(path));
  }
  if debug {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../pi/bin/pi").join(pi_exe_name());
    return if path.is_file() {
      Ok(path)
    } else {
      Err(format!(
        "pi not found at {} (run `pnpm setup:pi` to download it, or set AION_PI_BIN)",
        path.display()
      ))
    };
  }
  // Release: pi travels inside the app, in a folder of its own because it needs the files beside it
  // (theme/, package.json, the .wasm and native/ parts), so it cannot be a lone sidecar binary.
  let Some(dir) = resource_dir else {
    return Err("cannot locate the app's resource folder, so the bundled pi is unreachable".into());
  };
  let path = dir.join("pi").join(pi_exe_name());
  if path.is_file() {
    Ok(path)
  } else {
    Err(format!("the bundled pi is missing at {} (the installation looks damaged)", path.display()))
  }
}

/// Writes the eight AION extensions (plus the helper modules `aion-plan-utils.ts`,
/// `aion-charts-utils.ts`, `aion-ask-utils.ts`, `aion-context-utils.ts` and `aion-mcp-lock.ts`) and, if missing, the files they read.
///
/// Returns the extension paths for `--extension`. The files are created here because
/// `aion-prompt` treats a missing instructions file as an error; existing ones are kept, since pi can
/// be restarted between the activation of an agent and its prompt (a provider key was saved).
fn install_extensions(data_dir: &Path, aion_dir: &Path) -> std::io::Result<[PathBuf; 8]> {
  let dir = layout::pi_aion_dir(data_dir);
  std::fs::create_dir_all(&dir)?;
  let prompt = dir.join("aion-prompt.ts");
  std::fs::write(&prompt, AION_PROMPT_EXTENSION)?;
  let plugins = dir.join("aion-plugins.ts");
  std::fs::write(&plugins, AION_PLUGINS_EXTENSION)?;
  let mcp = dir.join("aion-mcp.ts");
  std::fs::write(&mcp, AION_MCP_EXTENSION)?;
  let permissions = dir.join("aion-permissions.ts");
  std::fs::write(&permissions, AION_PERMISSIONS_EXTENSION)?;
  let plan = dir.join("aion-plan.ts");
  std::fs::write(&plan, AION_PLAN_EXTENSION)?;
  // Helper modules imported by `aion-mcp.ts` and `aion-plan.ts`; not passed to pi.
  std::fs::write(dir.join("aion-mcp-lock.ts"), AION_MCP_LOCK)?;
  std::fs::write(dir.join("aion-plan-utils.ts"), AION_PLAN_UTILS)?;
  let charts = dir.join("aion-charts.ts");
  std::fs::write(&charts, AION_CHARTS_EXTENSION)?;
  // Helper module imported by `aion-charts.ts` via `./aion-charts-utils.ts`; not passed to pi.
  std::fs::write(dir.join("aion-charts-utils.ts"), AION_CHARTS_UTILS)?;
  let ask = dir.join("aion-ask.ts");
  std::fs::write(&ask, AION_ASK_EXTENSION)?;
  // Helper module imported by `aion-ask.ts` and by the two `aion-plan` files; not passed to pi.
  std::fs::write(dir.join("aion-ask-utils.ts"), AION_ASK_UTILS)?;
  let context = dir.join("aion-context.ts");
  std::fs::write(&context, AION_CONTEXT_EXTENSION)?;
  // Helper module imported by `aion-context.ts`; not passed to pi.
  std::fs::write(dir.join("aion-context-utils.ts"), AION_CONTEXT_UTILS)?;
  // The extensions are identical for every pi and stay in the shared folder; only the files
  // they read live in `aion_dir`, which is private for a side lane and for an automation run.
  std::fs::create_dir_all(aion_dir)?;
  let instructions = layout::active_instructions_file_in(aion_dir);
  if !instructions.exists() {
    std::fs::write(&instructions, "")?;
  }
  let folders = layout::attached_folders_file_in(aion_dir);
  if !folders.exists() {
    std::fs::write(&folders, "[]")?;
  }
  // `null` = no project: until the first turn of a project chat, nothing is added to the prompt.
  let project = layout::active_project_file_in(aion_dir);
  if !project.exists() {
    std::fs::write(&project, "null")?;
  }
  let side_thread = layout::active_side_thread_file_in(aion_dir);
  if !side_thread.exists() {
    std::fs::write(&side_thread, "")?;
  }
  let skills = layout::active_plugins_file_in(aion_dir);
  if !skills.exists() {
    std::fs::write(&skills, NO_ACTIVE_SKILLS)?;
  }
  Ok([prompt, plugins, mcp, plan, charts, ask, context, permissions])
}

/// Applies to `cmd` what every pi process of the app needs, whatever its mode: folders (created here),
/// working folder, environment and piped streams.
///
/// `data_dir` is the app data folder: pi's config, sessions and working folder all live
/// under it, so pi never reads or writes the user's own `~/.pi`. The chat folders themselves
/// (`sessions/<chat>/{uploads,workspace,.pi}`) are created per chat by `session.rs`, not here;
/// pi's process only needs the staging folder of `layout.rs`. The parent environment is
/// inherited, except the provider API-key variables (`pi_config::PROVIDER_ENV_VARS`): models come
/// only from the Hub and the app's remote connections. `provider_env` holds AION's own keys
/// (keychain, local engine), applied after that removal.
pub(crate) fn pi_environment(
  cmd: &mut Command,
  data_dir: &Path,
  provider_env: &[(String, String)],
) -> std::io::Result<()> {
  // Every pi process (chat and agent writer) is a console program started by a GUI app: no
  // terminal window on Windows, no AppImage libraries on Linux. Done before the `.env` calls
  // below so the values set there are never undone.
  exec_path::prepare_child(cmd);
  let agent_dir = layout::pi_dir(data_dir);
  // pi's own session directory is the STAGING folder `sessions/_pi/`, not `sessions/`: the files pi
  // creates by itself (the `fork` command) land there and `conv_set_session` moves them into the
  // chat's `.pi/` folder. Keeping them apart means pi never scatters files among the chat folders
  // and a stray name can never collide with a chat folder (`layout::is_reserved`).
  let session_dir = layout::staging_dir(data_dir);
  for dir in [&agent_dir, &session_dir] {
    std::fs::create_dir_all(dir)?;
  }
  // Provider keys inherited from the user's shell would unlock pi's built-in providers; remove
  // them BEFORE `provider_env` below, which carries AION's own keys.
  for var in crate::models::pi_config::PROVIDER_ENV_VARS {
    cmd.env_remove(var);
  }
  cmd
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
  Ok(())
}

/// Builds the command that starts pi in RPC mode, creating the folders and files it needs.
/// Folders, environment and the meaning of the parameters: see [`pi_environment`].
/// Only the tests use this shared-folder form; the app starts pi through [`PiProcess::spawn`].
#[cfg(test)]
pub fn rpc_command(
  bin: &Path,
  data_dir: &Path,
  provider_env: &[(String, String)],
) -> std::io::Result<Command> {
  rpc_command_in(bin, data_dir, provider_env, &layout::pi_aion_dir(data_dir))
}

/// [`rpc_command`] with the `active-*` files in `aion_dir`: the shared `pi/aion` folder for the
/// main pi, a private folder for a side lane or an automation run.
pub(crate) fn rpc_command_in(
  bin: &Path,
  data_dir: &Path,
  provider_env: &[(String, String)],
  aion_dir: &Path,
) -> std::io::Result<Command> {
  let [
    prompt_extension,
    plugins_extension,
    mcp_extension,
    plan_extension,
    charts_extension,
    ask_extension,
    context_extension,
    permissions_extension,
  ] = install_extensions(data_dir, aion_dir)?;

  let mut cmd = Command::new(bin);
  pi_environment(&mut cmd, data_dir, provider_env)?;
  cmd
    // No `--no-session`: pi persists the chat contexts as JSONL files. The shell decides where the
    // main ones live (`session.rs`, `switch_session`); the staging folder only receives the
    // files pi creates itself. It creates no file at startup (spike T0), only once a conversation
    // is switched to or prompted.
    .args(["--mode", "rpc", "--tools", PI_TOOLS])
    // Agent instructions go through an extension, not `--append-system-prompt`: this process serves
    // every chat, and a startup option would mean a restart whenever the agent changes.
    .arg("--extension")
    .arg(prompt_extension)
    .env(AGENT_PROMPT_FILE_ENV, layout::active_instructions_file_in(aion_dir))
    // Same file channel for the folders the user attached to the chat (see `profile_activate`).
    .env(ATTACHED_FOLDERS_FILE_ENV, layout::attached_folders_file_in(aion_dir))
    // ...and for the project of a project chat: its folder, instructions and documents.
    .env(ACTIVE_PROJECT_FILE_ENV, layout::active_project_file_in(aion_dir))
    // ...and for what a side thread was opened from.
    .env(ACTIVE_SIDE_THREAD_FILE_ENV, layout::active_side_thread_file_in(aion_dir))
    // Same reasoning for skills: `aion-plugins` swaps in the skills of the agent about to answer.
    // `--no-skills` switches off pi's own discovery (`~/.agents/skills`, the project folders...), so
    // the only skills the model sees are the ones the user enabled for that agent in the app.
    .arg("--no-skills")
    .arg("--extension")
    .arg(plugins_extension)
    .env(ACTIVE_PLUGINS_FILE_ENV, layout::active_plugins_file_in(aion_dir))
    // MCP: pi's own startup (which reads `mcp.json` files and keeps OAuth tokens in `mcp-auth.json`)
    // is switched off; `aion-mcp` runs the same support with the plugins' servers only and the
    // tokens in the keychain. The channel nonce is added by `PiProcess::start`.
    .arg("--no-mcp")
    .arg("--extension")
    .arg(mcp_extension)
    // Plan Mode: loaded BEFORE `aion-permissions`. pi docs (extensions.md, "Handlers run in
    // extension load order"; `tool_call` "Can block" with `{ block: true }`) say `tool_call`
    // handlers run in load order, so plan mode vetoes a mutating call first and the user never
    // sees a permission card for a call that plan mode refuses anyway.
    .arg("--extension")
    .arg(plan_extension)
    // Inline charts: only registers the `render_chart` tool (no hooks), so its position relative to
    // the permission gate does not matter; the gate lets the tool through (`ALWAYS_ALLOWED`).
    .arg("--extension")
    .arg(charts_extension)
    // Questions to the user: the `ask_user` tool. Like the charts, the gate lets it through.
    .arg("--extension")
    .arg(ask_extension)
    // Context meter: only observes the requests, so its position does not matter.
    .arg("--extension")
    .arg(context_extension)
    // Permissions: loaded last, so its check sees the arguments as they will really run. Its
    // nonce is added by `PiProcess::start`; without one it blocks every tool.
    .arg("--extension")
    .arg(permissions_extension);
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
///
/// Records go to `emit` (the lane's UI event, or the runner's sink for a run). `on_exit` is told
/// about an unplanned exit.
#[allow(clippy::too_many_arguments)]
fn spawn_stdout_reader(
  on_exit: Option<OnExit>,
  mut emit: Sink,
  stdout: impl Read + Send + 'static,
  child: Arc<Mutex<Child>>,
  busy: Arc<AtomicBool>,
  retired: Arc<AtomicBool>,
  bridge: Arc<Bridge>,
  gate: Arc<Gate>,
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
            forward_record(&mut emit, &buf, &busy, &bridge, &gate);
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
    if !retired.load(Ordering::SeqCst)
      && let Some(on_exit) = on_exit
    {
      on_exit(code);
    }
  });
}

/// Parses one stdout line and emits it as [`RECORD_EVENT`]. Malformed lines are logged and
/// dropped: stdout is reserved for protocol records, so they indicate a pi bug.
/// Also tracks `busy` from the run lifecycle events and diverts the requests of the private channels.
fn forward_record(
  emit: &mut Sink,
  raw: &[u8],
  busy: &AtomicBool,
  bridge: &Arc<Bridge>,
  gate: &Arc<Gate>,
) {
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
        // Requests of the private channels (MCP configuration, permissions) are answered by the
        // shell: the WebView never sees them.
        if bridge.intercept(&record) || gate.intercept(&record) {
          return;
        }
        emit(record);
      }
      // Only the size: a stray stdout line may be (part of) a chat message, which must not reach the
      // log file (see `log_redact.rs`).
      Err(err) => log::warn!("pi stdout line is not JSON ({err}); {} bytes dropped", text.len()),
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
      // stderr is free text and a provider error can echo a key or a piece of the request: mask
      // credentials and cap the length before it reaches the log file.
      log::warn!("pi stderr: {}", crate::log_redact::redact_line(&String::from_utf8_lossy(&buf)));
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

/// Sends one RPC command (a JSON object such as `{"id":"1","type":"get_state"}`) to the pi of `lane`
/// (`main` when missing). Invoked by the UI; the answer comes back asynchronously as the lane's
/// [`RECORD_EVENT`]. An `abort` also ends the lane's browser actions and approvals.
#[tauri::command]
pub fn pi_send(
  app: AppHandle,
  state: tauri::State<'_, PiState>,
  command: Value,
  lane: Option<Lane>,
) -> Result<(), String> {
  let lane = lane.unwrap_or(Lane::MAIN);
  // Stops are logged so a Stop that "did nothing" can be told apart: never reached the shell, or
  // reached pi without effect.
  if command["type"] == "abort" {
    log::info!("pi ({}): abort requested by the UI", lane.id());
    // A browser tool may be waiting for the user (a confirmation, a sign-in) or for the page: end
    // the wait too, and tell the Browser panel. Only this lane's calls: the other chats go on.
    crate::browser::mcp::cancel_calls(Caller::Lane(lane));
    crate::browser::bridge::agent_stopped(&app, Caller::Lane(lane));
    // Likewise an approval asked by a connected service (Gmail): it counts as a refusal.
    crate::connectors::approval::cancel_calls(Caller::Lane(lane));
  }
  state.send(lane, &command)
}

/// Reports whether the pi of `lane` (`main` when missing) is running and whether a turn is in progress.
#[tauri::command]
pub fn pi_status(state: tauri::State<'_, PiState>, lane: Option<Lane>) -> PiStatus {
  state.status(lane.unwrap_or(Lane::MAIN))
}

/// Restarts the pi of `lane` (`main` when missing) with the keychain keys. Invoked by the "Restart"
/// button of the UI after pi stopped; a successful return means the new process is spawned.
#[tauri::command]
pub fn pi_restart(state: tauri::State<'_, PiState>, lane: Option<Lane>) -> Result<(), String> {
  state.restart(lane.unwrap_or(Lane::MAIN))
}

// Visible to the crate: the tests of `agent_writer.rs` reuse the fake model server.
#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use crate::permissions::Mode;
  use crate::permissions::gate::tests::Memory;
  use std::sync::mpsc;

  /// A fresh, empty folder standing in for a bundle's resource directory.
  fn temp_resources(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aion-pi-locate-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("pi")).unwrap();
    dir
  }

  /// Scenario: a release build finds the pi shipped in `<resources>/pi/` (the layout produced by
  /// `tauri.release.conf.json`), whatever the debug copy in the repository is.
  #[test]
  fn release_uses_the_bundled_pi() {
    let res = temp_resources("bundled");
    let bin = res.join("pi").join(pi_exe_name());
    std::fs::write(&bin, "").unwrap();
    assert_eq!(locate_binary(None, Some(&res), false).unwrap(), bin);
    let _ = std::fs::remove_dir_all(&res);
  }

  /// Scenario: the bundle lost its pi (damaged install): a release build reports the exact path
  /// it looked at instead of silently using a developer copy.
  #[test]
  fn release_reports_a_missing_bundled_pi() {
    let res = temp_resources("missing");
    let err = locate_binary(None, Some(&res), false).unwrap_err();
    assert!(err.contains(&res.join("pi").display().to_string()), "{err}");
    let _ = std::fs::remove_dir_all(&res);
  }

  /// Scenario: no resource folder can be resolved in a release build: an error, not a panic.
  #[test]
  fn release_without_resource_dir_is_an_error() {
    assert!(locate_binary(None, None, false).is_err());
  }

  /// Scenario: the user's shell exports provider credentials → pi starts without any of them, bearer
  /// token of Anthropic gateways included, while the keys AION itself passes are kept.
  #[test]
  fn provider_credentials_of_the_shell_do_not_reach_pi() {
    let root = std::env::temp_dir().join(format!("aion-pienv-{}", uuid::Uuid::new_v4().simple()));
    let own = [("OPENAI_API_KEY".to_string(), "from-aion".to_string())];
    let mut cmd = Command::new("pi");
    pi_environment(&mut cmd, &root, &own).unwrap();
    // What the command changes in the inherited environment: `None` = removed.
    let envs: std::collections::HashMap<_, _> = cmd.get_envs().collect();
    let value = |name: &str| envs.get(std::ffi::OsStr::new(name)).copied();
    assert_eq!(value("ANTHROPIC_AUTH_TOKEN"), Some(None));
    assert_eq!(value("ANTHROPIC_API_KEY"), Some(None));
    assert_eq!(value("OPENAI_API_KEY"), Some(Some(std::ffi::OsStr::new("from-aion"))));
    assert_eq!(value("PI_OFFLINE"), Some(Some(std::ffi::OsStr::new("1"))));
    std::fs::remove_dir_all(&root).unwrap();
  }

  /// Scenario: `AION_PI_BIN` wins over both the bundled pi and the repository copy, and is not
  /// checked for existence (the user asked for exactly that path).
  #[test]
  fn env_override_wins() {
    let res = temp_resources("override");
    std::fs::write(res.join("pi").join(pi_exe_name()), "").unwrap();
    let custom = std::ffi::OsString::from("/custom/pi");
    for debug in [true, false] {
      assert_eq!(
        locate_binary(Some(custom.clone()), Some(&res), debug).unwrap(),
        PathBuf::from("/custom/pi")
      );
    }
    let _ = std::fs::remove_dir_all(&res);
  }

  /// Scenario: a debug build ignores the resource folder; it looks only in the repository's
  /// `pi/bin/pi/`, and says so when pi has not been downloaded.
  #[test]
  fn debug_ignores_the_resource_dir() {
    let res = temp_resources("debug");
    std::fs::write(res.join("pi").join(pi_exe_name()), "").unwrap();
    match locate_binary(None, Some(&res), true) {
      Ok(path) => assert!(path.starts_with(env!("CARGO_MANIFEST_DIR")), "{path:?}"),
      Err(err) => assert!(err.contains("pnpm setup:pi"), "{err}"),
    }
    let _ = std::fs::remove_dir_all(&res);
  }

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

  /// Scenario: the tools allowlist keeps the plugins' MCP tools (the agent browser among them).
  /// Without an `mcp__` entry pi 1.10 hides the tools of servers registered by `aion-mcp`, and the
  /// model answered "the browser tools are not available".
  #[test]
  fn tools_allowlist_keeps_mcp_tools() {
    let data_dir = std::env::temp_dir().join(format!("aion-pi-tools-test-{}", std::process::id()));
    let cmd = rpc_command(Path::new("pi"), &data_dir, &[]).unwrap();
    let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    let tools = &args[args.iter().position(|a| a == "--tools").unwrap() + 1];
    assert!(tools.split(',').any(|t| t == "mcp__*"), "{tools}");
    let _ = std::fs::remove_dir_all(&data_dir);
  }

  /// Scenario: pi is started with the eight AION extensions (`aion-plan` before `aion-permissions`, its utils file beside it), `--no-mcp`, `--no-skills`, and the
  /// files they read, all on disk; a restart refreshes the extensions but keeps what was already activated.
  #[test]
  fn pi_starts_with_the_aion_extensions() {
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
    // The plan-step tool must be in the `--tools` selection or the model never sees it.
    assert!(
      PI_TOOLS.split(',').any(|t| t == "plan_step_done"),
      "plan_step_done must be in PI_TOOLS"
    );
    // The chart tool must be in the `--tools` selection or the model never sees it.
    assert!(PI_TOOLS.split(',').any(|t| t == "render_chart"), "render_chart must be in PI_TOOLS");
    // Same for the tool that asks the user questions.
    assert!(PI_TOOLS.split(',').any(|t| t == "ask_user"), "ask_user must be in PI_TOOLS");
    let [prompt, plugins, mcp, plan, charts, ask, context, permissions] = extensions[..] else {
      panic!("eight --extension flags expected")
    };
    assert_eq!(std::fs::read_to_string(ask).unwrap(), AION_ASK_EXTENSION);
    let ask_utils = ask.with_file_name("aion-ask-utils.ts");
    assert_eq!(std::fs::read_to_string(ask_utils).unwrap(), AION_ASK_UTILS);
    assert_eq!(std::fs::read_to_string(context).unwrap(), AION_CONTEXT_EXTENSION);
    let context_utils = context.with_file_name("aion-context-utils.ts");
    assert_eq!(std::fs::read_to_string(context_utils).unwrap(), AION_CONTEXT_UTILS);
    assert_eq!(std::fs::read_to_string(charts).unwrap(), AION_CHARTS_EXTENSION);
    let charts_utils = charts.with_file_name("aion-charts-utils.ts");
    assert_eq!(std::fs::read_to_string(&charts_utils).unwrap(), AION_CHARTS_UTILS);
    // Load order matters: plan mode must veto before the permission card can open.
    assert_eq!(plan.file_name().unwrap(), "aion-plan.ts");
    assert_eq!(std::fs::read_to_string(plan).unwrap(), AION_PLAN_EXTENSION);
    let utils = plan.with_file_name("aion-plan-utils.ts");
    assert_eq!(std::fs::read_to_string(&utils).unwrap(), AION_PLAN_UTILS);
    assert_eq!(std::fs::read_to_string(permissions).unwrap(), AION_PERMISSIONS_EXTENSION);
    assert_eq!(std::fs::read_to_string(mcp).unwrap(), AION_MCP_EXTENSION);
    assert!(args.iter().any(|a| *a == "--no-mcp"), "pi's own MCP startup stays off");
    assert_eq!(std::fs::read_to_string(prompt).unwrap(), AION_PROMPT_EXTENSION);
    assert_eq!(std::fs::read_to_string(plugins).unwrap(), AION_PLUGINS_EXTENSION);
    assert!(args.iter().any(|a| *a == "--no-skills"), "pi's own skill discovery stays off");
    let env = |name: &str| cmd.get_envs().find(|(k, _)| *k == name).and_then(|(_, v)| v).unwrap();
    let file = Path::new(env(AGENT_PROMPT_FILE_ENV));
    assert_eq!(file, layout::active_instructions_file(&data_dir));
    assert_eq!(std::fs::read_to_string(file).unwrap(), "");
    let folders = Path::new(env(ATTACHED_FOLDERS_FILE_ENV));
    assert_eq!(folders, layout::attached_folders_file(&data_dir));
    assert_eq!(std::fs::read_to_string(folders).unwrap(), "[]");
    let project = Path::new(env(ACTIVE_PROJECT_FILE_ENV));
    assert_eq!(project, layout::active_project_file(&data_dir));
    assert_eq!(std::fs::read_to_string(project).unwrap(), "null");
    let skills = Path::new(env(ACTIVE_PLUGINS_FILE_ENV));
    assert_eq!(skills, active_plugins_file(&data_dir));
    assert_eq!(std::fs::read_to_string(skills).unwrap(), NO_ACTIVE_SKILLS);

    std::fs::write(file, "active").unwrap();
    std::fs::write(skills, "active skills").unwrap();
    std::fs::write(prompt, "old version").unwrap();
    std::fs::write(plugins, "old version").unwrap();
    std::fs::write(plan, "old version").unwrap();
    std::fs::write(&utils, "old version").unwrap();
    rpc_command(Path::new("pi"), &data_dir, &[]).unwrap();
    assert_eq!(std::fs::read_to_string(file).unwrap(), "active");
    assert_eq!(std::fs::read_to_string(skills).unwrap(), "active skills");
    assert_eq!(std::fs::read_to_string(prompt).unwrap(), AION_PROMPT_EXTENSION);
    assert_eq!(std::fs::read_to_string(plugins).unwrap(), AION_PLUGINS_EXTENSION);
    assert_eq!(std::fs::read_to_string(plan).unwrap(), AION_PLAN_EXTENSION);
    assert_eq!(std::fs::read_to_string(&utils).unwrap(), AION_PLAN_UTILS);
    let _ = std::fs::remove_dir_all(&data_dir);
  }

  /// Minimal OpenAI-compatible server for the test below: answers "ok" to every request and sends the
  /// request bodies to `seen`, so the test can look at what the model would receive.
  pub(crate) fn fake_model_server(seen: mpsc::Sender<String>) -> u16 {
    scripted_model_server(seen, Arc::new(Mutex::new(std::collections::VecDeque::new())))
  }

  /// What the fake model does: each entry is one of its messages, i.e. the tools it calls at once
  /// (name and arguments).
  pub(crate) type Script = Arc<Mutex<std::collections::VecDeque<Vec<(String, Value)>>>>;

  /// Like [`fake_model_server`], but while `script` has entries the model answers with the calls of
  /// the next one (pi then sends the results back and the model goes on, finally with "ok").
  pub(crate) fn scripted_model_server(seen: mpsc::Sender<String>, script: Script) -> u16 {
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
        let calls = script.lock().unwrap().pop_front();
        let (first, last) = match calls {
          Some(calls) => {
            let calls: Vec<Value> = calls
              .iter()
              .enumerate()
              .map(|(i, (name, args))| {
                serde_json::json!({ "index": i, "id": format!("call_{i}"), "type": "function",
                  "function": { "name": name, "arguments": args.to_string() } })
              })
              .collect();
            let call = serde_json::json!({ "role": "assistant", "tool_calls": calls });
            (chunk(&call.to_string(), "null"), chunk("{}", "\"tool_calls\""))
          }
          None => {
            (chunk("{\"role\":\"assistant\",\"content\":\"ok\"}", "null"), chunk("{}", "\"stop\""))
          }
        };
        let _ = write!(
          stream,
          "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{first}{last}data: [DONE]\n\n",
        );
      }
    });
    port
  }

  /// Fake model for the lane tests: answers "ok" to every request, each on its own thread, but keeps
  /// the ones whose last message contains `HOLD` waiting until `release` is set. That keeps one lane
  /// in the middle of its turn while the test uses another.
  fn holding_model_server(seen: mpsc::Sender<Value>, release: Arc<AtomicBool>) -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
      for stream in listener.incoming().map_while(Result::ok) {
        let (seen, release) = (seen.clone(), release.clone());
        thread::spawn(move || {
          let mut stream = stream;
          let mut reader = BufReader::new(stream.try_clone().unwrap());
          let mut length = 0;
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
          let body: Value = serde_json::from_slice(&body).unwrap();
          let last = body["messages"].as_array().and_then(|m| m.last()).cloned();
          let hold = last.is_some_and(|m| m.to_string().contains("HOLD"));
          let _ = seen.send(body);
          while hold && !release.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(20));
          }
          let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n\
             data: {{\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{{\"index\":0,\"delta\":{{\"role\":\"assistant\",\"content\":\"ok\"}},\"finish_reason\":\"stop\"}}]}}\n\n\
             data: [DONE]\n\n",
          );
        });
      }
    });
    port
  }

  /// The lanes of [`PiState`] with the real pi and [`holding_model_server`].
  struct Lanes {
    state: PiState,
    data: PathBuf,
    /// Records of every lane, in order of arrival.
    records: mpsc::Receiver<(Lane, Value)>,
    /// Request bodies the model received.
    seen: mpsc::Receiver<Value>,
    release: Arc<AtomicBool>,
  }

  impl Lanes {
    /// `None` when the pi binary is not downloaded (the test is then skipped).
    fn new(tag: &str) -> Option<Self> {
      let Ok(bin) = resolve_dev_binary() else {
        eprintln!("skipped: pi binary not found");
        return None;
      };
      let data = std::env::temp_dir().join(format!("aion-pi-lanes-{tag}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&data);
      let (seen_tx, seen) = mpsc::channel();
      let release = Arc::new(AtomicBool::new(false));
      let port = holding_model_server(seen_tx, release.clone());
      std::fs::create_dir_all(layout::pi_dir(&data)).unwrap();
      let models = serde_json::json!({ "providers": { "fake": {
        "baseUrl": format!("http://127.0.0.1:{port}/v1"), "api": "openai-completions",
        "apiKey": "x", "models": [{ "id": "m1" }, { "id": "m2" }],
      }}});
      std::fs::write(layout::pi_dir(&data).join("models.json"), models.to_string()).unwrap();
      let (tx, records) = mpsc::channel();
      let dir = data.clone();
      let state = PiState::with_spawner(Box::new(move |lane| {
        let tx = tx.clone();
        let launch = Launch {
          aion_dir: lane.aion_dir(&dir),
          interactive: true,
          sink: Box::new(move |record| {
            let _ = tx.send((lane, record));
          }),
          on_exit: None,
          python: None,
          caller: Caller::Lane(lane),
          away: None,
          chat: None,
        };
        PiProcess::spawn(&bin, &dir, &dir, &[], Arc::new(Memory::default()), launch)
      }));
      Some(Self { state, data, records, seen, release })
    }

    fn send(&self, lane: Lane, command: Value) {
      self.state.send(lane, &command).unwrap();
    }

    /// Selects a model and sends a prompt, as the UI does for every turn.
    fn prompt(&self, lane: Lane, model: &str, text: &str) {
      self.send(
        lane,
        serde_json::json!({"id":"model","type":"set_model","provider":"fake","modelId":model}),
      );
      self.send(lane, serde_json::json!({"id":"prompt","type":"prompt","message":text}));
    }

    /// Waits for a record of type `kind` from `lane`; fails if another lane settles meanwhile.
    fn wait(&self, lane: Lane, kind: &str) -> Value {
      let deadline = Instant::now() + Duration::from_secs(30);
      while let Ok((from, record)) =
        self.records.recv_timeout(deadline.saturating_duration_since(Instant::now()))
      {
        if from == lane && record["type"] == kind {
          return record;
        }
        assert!(record["type"] != "agent_settled", "{} settled: {record}", from.id());
      }
      panic!("no {kind} from {}", lane.id());
    }

    /// The next request the model received.
    fn request(&self) -> Value {
      self.seen.recv_timeout(Duration::from_secs(30)).expect("a request to the model")
    }
  }

  impl Drop for Lanes {
    fn drop(&mut self) {
      self.state.shutdown();
      let _ = std::fs::remove_dir_all(&self.data);
    }
  }

  /// Scenario (real pi, fake model): the main chat is in the middle of its answer; a side thread
  /// answers meanwhile, is stopped in its next turn, and the main answer still ends normally. Each
  /// lane keeps the model chosen for it although both share pi's settings folder.
  #[test]
  fn a_side_lane_answers_while_main_is_busy() {
    let Some(lanes) = Lanes::new("parallel") else { return };
    let (main, side) = (Lane::MAIN, Lane::SIDE_1);
    lanes.prompt(main, "m1", "HOLD the main answer");
    assert_eq!(lanes.request()["model"], "m1");
    assert!(lanes.state.status(main).busy);
    assert!(!lanes.state.status(side).running, "a side lane starts only when needed");

    lanes.prompt(side, "m2", "quick question");
    assert_eq!(lanes.request()["model"], "m2");
    lanes.wait(side, "agent_settled");
    assert!(lanes.state.status(main).busy && !lanes.state.status(side).busy);

    lanes.prompt(side, "m2", "HOLD the side answer");
    lanes.request();
    lanes.send(side, serde_json::json!({"id":"stop","type":"abort"}));
    lanes.wait(side, "agent_settled");
    assert!(lanes.state.status(main).busy, "stopping the thread left the chat alone");

    lanes.release.store(true, Ordering::SeqCst);
    lanes.wait(main, "agent_settled");
    assert!(!lanes.state.any_busy());
    // The side lane's choice of model did not leak into the main process.
    lanes.send(main, serde_json::json!({"id":"p","type":"prompt","message":"again"}));
    assert_eq!(lanes.request()["model"], "m1");
    lanes.wait(main, "agent_settled");
  }

  /// Scenario (real pi, fake model): an idle side lane is stopped and starts again at its next
  /// command; a busy one is not touched, not even after a key change, and is replaced once quiet.
  /// After the app shut everything down no side lane comes back.
  #[test]
  fn unused_side_lanes_stop_and_come_back() {
    let Some(lanes) = Lanes::new("idle") else { return };
    let side = Lane::SIDE_1;
    let hour = Duration::from_secs(3600);
    lanes.prompt(side, "m1", "HOLD it");
    lanes.request();
    lanes.state.stop_unused(Duration::ZERO, Duration::ZERO);
    assert!(lanes.state.status(side).busy, "a running turn is never stopped");

    // A key changed: main restarts at once, the busy side lane waits for the end of its turn.
    assert_eq!(lanes.state.restart_if_idle(), Ok(true));
    assert!(lanes.state.status(side).busy);
    lanes.release.store(true, Ordering::SeqCst);
    lanes.wait(side, "agent_settled");
    lanes.state.stop_unused(hour, hour);
    assert!(lanes.state.status(side).running, "just used: maybe a turn is being prepared");
    lanes.state.stop_unused(hour, Duration::ZERO);
    assert!(!lanes.state.status(side).running);
    assert!(lanes.state.status(Lane::MAIN).running, "main is never stopped for being idle");

    lanes.prompt(side, "m2", "back again");
    assert_eq!(lanes.request()["model"], "m2");
    lanes.wait(side, "agent_settled");
    lanes.state.stop_unused(hour, Duration::ZERO);
    assert!(lanes.state.status(side).running, "the new process already has the new keys");

    lanes.state.shutdown();
    assert!(lanes.state.send(side, &serde_json::json!({"type":"get_state"})).is_err());
  }

  /// End-to-end with the real pi binary and a fake model server: the instructions activated before a
  /// prompt reach the model, the next prompt uses the new ones, and an agent without instructions
  /// leaves no trace of the previous one. Attached folders and the project of a project chat travel
  /// the same way and disappear once the file says there are none. Guards the contract with pi's
  /// extension API across pi upgrades. Skipped when pi is not downloaded.
  #[test]
  fn agent_instructions_reach_the_model() {
    let Ok(bin) = resolve_dev_binary() else {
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
    // Last record of the `aion-context` extension: what the composer's meter shows.
    let context = std::cell::RefCell::new(Value::Null);
    let mut ask = |instructions: &str| {
      std::fs::write(layout::active_instructions_file(&data_dir), instructions).unwrap();
      writeln!(stdin, r#"{{"id":"p","type":"prompt","message":"hi"}}"#).unwrap();
      wait_for("agent_settled", &|r| {
        if r["widgetKey"] == "aion-context" {
          *context.borrow_mut() =
            serde_json::from_str(r["widgetLines"][0].as_str().unwrap()).unwrap();
        }
        r["type"] == "agent_settled"
      });
      seen.recv_timeout(Duration::from_secs(1)).expect("the model was called")
    };
    let first = ask("RHYME-ALWAYS");
    let reading = context.borrow().clone();
    let second = ask("NEVER-RHYME");
    let third = ask("");
    // Attached folders travel the same way: listed while attached, gone once the chat has none.
    let folders = layout::attached_folders_file(&data_dir);
    std::fs::write(&folders, r#"["/work/my site"]"#).unwrap();
    let fourth = ask("");
    std::fs::write(&folders, "[]").unwrap();
    let fifth = ask("");
    // The project of a project chat travels the same way, and `null` removes it again.
    let project = layout::active_project_file(&data_dir);
    std::fs::write(
      &project,
      r#"{"version":1,"name":"Bilancio 2026","description":"","root":"/Users/me/Documents/AION/Bilancio 2026","instructions":"ALWAYS-EUROS","documents":[{"path":"q1.pdf","kind":"pdf","status":"ready","text_path":".aion/derived/x/text.md"}],"truncated":false}"#,
    )
    .unwrap();
    let sixth = ask("");
    std::fs::write(&project, "null").unwrap();
    let seventh = ask("");
    // What a side thread was opened from travels the same way, and an empty file removes it again.
    let thread = layout::active_side_thread_file_in(&layout::pi_aion_dir(&data_dir));
    std::fs::write(&thread, "<side-thread-context>PASSAGE</side-thread-context>").unwrap();
    let eighth = ask("");
    std::fs::write(&thread, "").unwrap();
    let ninth = ask("");
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_dir_all(&data_dir);

    assert!(first.contains("RHYME-ALWAYS"));
    // The context meter sees the same request: a window, and the agent's instructions as their own entry.
    assert!(
      reading["window"].as_u64() > Some(0) && reading["total"].as_u64() > Some(0),
      "{reading}"
    );
    let prompt =
      reading["parts"].as_array().unwrap().iter().find(|p| p["key"] == "prompt").unwrap();
    assert!(prompt["items"].as_array().unwrap().iter().any(|i| i["key"] == "agent"), "{reading}");
    assert!(second.contains("NEVER-RHYME") && !second.contains("RHYME-ALWAYS"));
    assert!(!third.contains("RHYME") && !third.contains("agent_instructions"));
    assert!(!third.contains("attached_folders"));
    assert!(fourth.contains("attached_folders") && fourth.contains("/work/my site"), "{fourth}");
    assert!(!fifth.contains("attached_folders") && !fifth.contains("/work/my site"));
    assert!(!fifth.contains("project_workspace"));
    assert!(sixth.contains("project_workspace") && sixth.contains("Bilancio 2026"), "{sixth}");
    assert!(sixth.contains("ALWAYS-EUROS") && sixth.contains("q1.pdf"), "{sixth}");
    assert!(!seventh.contains("project_workspace") && !seventh.contains("ALWAYS-EUROS"));
    assert!(!seventh.contains("side_thread"));
    assert!(eighth.contains("side_thread") && eighth.contains("PASSAGE"), "{eighth}");
    assert!(!ninth.contains("side_thread") && !ninth.contains("PASSAGE"));
  }

  /// End-to-end with the real pi binary and a fake model server: the skills written to
  /// `active-plugins.json` before a prompt are the only ones the model is told about; the next prompt
  /// (same pi process, no restart) sees the new set, an empty set leaves no skill behind, and a skill
  /// in the user's own `~/.agents/skills` never shows up. Guards the assumption that a replaced
  /// `systemPromptOptions.skills` is honoured by pi. Skipped when pi is not downloaded.
  #[test]
  fn active_skills_reach_the_model() {
    let Ok(bin) = resolve_dev_binary() else {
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
    // The model needs the skill file's path to read it. pi gives the native absolute path
    // (backslashes on Windows); the request body is JSON, so compare with the JSON-escaped form.
    let alpha_file = root.join("skills").join("alpha").join("SKILL.md");
    let escaped = serde_json::to_string(&alpha_file.display().to_string()).unwrap();
    assert!(first.contains(escaped.trim_matches('"')), "the model needs the path to read");
    assert!(second.contains("aion:beta") && !second.contains("aion:alpha"));
    assert!(!third.contains("aion:") && !third.contains("available_skills"));
    for body in [&first, &second, &third] {
      assert!(!body.contains("LEAK-MARKER") && !body.contains("leaky-skill"));
    }
  }

  /// A real pi process wired to a real [`Bridge`], a real [`Gate`] and the fake model, as the app wires
  /// them, but with in-memory keychains and permissions and no WebView. pi works in the session of one
  /// chat, [`CHAT`]. Records that neither channel takes reach `records`, which is what the WebView
  /// would receive: tests look there for leaks.
  struct McpPi {
    child: Child,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    bridge: Arc<Bridge>,
    gate: Arc<Gate>,
    /// Mode and grants of the chat.
    chats: Arc<Memory>,
    /// Set by a test to play the app hidden in the tray.
    away: Arc<AtomicBool>,
    records: mpsc::Receiver<Value>,
    seen: mpsc::Receiver<String>,
    /// What the model will do, one entry per request (see [`scripted_model_server`]).
    script: Script,
    /// Everything that reached `records`, as text, for leak checks.
    forwarded: Arc<Mutex<String>>,
    data_dir: PathBuf,
    /// Working folder of the chat.
    workspace: PathBuf,
  }

  /// Id of the only chat of the tests that use [`McpPi`].
  const CHAT: &str = "c1";

  impl McpPi {
    /// Starts pi for `data_dir` (which already holds the plugins and agents of the test).
    fn start(root: &Path, provider_env: &[(String, String)]) -> McpPi {
      let pi = Self::start_with_gate(root, provider_env, mcp_bridge::new_nonce());
      pi.gate.wait_ready().unwrap();
      pi
    }

    /// Like [`Self::start`], with the nonce the gate expects given by the caller: a different one
    /// from pi's plays a channel that does not answer. The gate may then never be ready.
    fn start_with_gate(root: &Path, provider_env: &[(String, String)], expected: String) -> McpPi {
      let data_dir = root.join("data");
      let bin = resolve_dev_binary().unwrap();
      let (seen_tx, seen) = mpsc::channel();
      let script = Arc::new(Mutex::new(std::collections::VecDeque::new()));
      let port = scripted_model_server(seen_tx, script.clone());
      let nonce = mcp_bridge::new_nonce();
      let mut cmd = rpc_command(&bin, &data_dir, provider_env).unwrap();
      cmd.env(mcp_bridge::NONCE_ENV, &nonce);
      // "wrong" is the only value the tests use for a gate that will not recognise pi.
      let given = if expected == "wrong" { mcp_bridge::new_nonce() } else { expected.clone() };
      cmd.env(gate::NONCE_ENV, &given);
      let models = serde_json::json!({ "providers": { "fake": {
        "baseUrl": format!("http://127.0.0.1:{port}/v1"),
        "api": "openai-completions", "apiKey": "x", "models": [{ "id": "m" }],
      }}});
      std::fs::write(layout::pi_dir(&data_dir).join("models.json"), models.to_string()).unwrap();
      let mut child = cmd.spawn().unwrap();
      let stdin = Arc::new(Mutex::new(child.stdin.take()));
      let stdout = child.stdout.take().unwrap();
      let writer = stdin.clone();
      let write: mcp_bridge::Writer = Arc::new(move |record| write_record(&writer, record));
      let stores =
        || -> mcp_bridge::SharedStore { Arc::new(mcp_bridge::tests::SyncFake::default()) };
      let bridge = Arc::new(Bridge::new(
        nonce,
        data_dir.clone(),
        mcp_bridge::blank_env(provider_env),
        write.clone(),
        stores(),
        stores(),
      ));
      let chats = Arc::new(Memory::default());
      let away = Arc::new(AtomicBool::new(false));
      let is_away = away.clone();
      let gate = Gate::new(
        expected,
        data_dir.clone(),
        root.join("home"),
        mcp_bridge::blank_env(provider_env),
        write.clone(),
        chats.clone(),
        // Python support without uv: `bash` gets the chat's folders and variables, no `.venv`.
        Some(Arc::new(crate::python::PythonEnvs::with_uv(data_dir.clone(), None))),
      );
      let gate =
        Arc::new(gate.with_presence(Some(Arc::new(move || is_away.load(Ordering::SeqCst)))));
      let (tx, records) = mpsc::channel::<Value>();
      let forwarded = Arc::new(Mutex::new(String::new()));
      let (reader_bridge, reader_gate) = (bridge.clone(), gate.clone());
      let reader_log = forwarded.clone();
      // The same loop as `forward_record`, minus the Tauri event.
      thread::spawn(move || {
        for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
          let Ok(Some(text)) = decode_record(&line) else { continue };
          let record: Value = serde_json::from_str(text).unwrap();
          if reader_bridge.intercept(&record) || reader_gate.intercept(&record) {
            continue;
          }
          // The WebView cancels text questions, except those of `ask_user`, which the test answers.
          let of_agent =
            record["title"].as_str().is_some_and(|title| title.starts_with("aion-question:"));
          if record["type"] == "extension_ui_request" && record["method"] == "input" && !of_agent {
            let id = &record["id"];
            let no =
              serde_json::json!({ "type": "extension_ui_response", "id": id, "cancelled": true });
            write(&no).unwrap();
          }
          reader_log.lock().unwrap().push_str(text);
          let _ = tx.send(record);
        }
      });
      // The chat's session, created the way the app does before the first prompt.
      let conn = crate::store::open_in_memory().unwrap();
      let session = crate::session::session_info(&conn, &data_dir, CHAT, false).unwrap();
      let workspace = PathBuf::from(&session.cwd);
      let pi = McpPi {
        child,
        stdin,
        bridge,
        gate,
        chats,
        away,
        records,
        seen,
        script,
        forwarded,
        data_dir,
        workspace,
      };
      let path = session.session_path.unwrap();
      let switch = serde_json::json!({ "id": "s", "type": "switch_session", "sessionPath": path });
      write_record(&pi.stdin, &switch).unwrap();
      pi.wait_for("switch_session response", &|r| r["id"] == "s" && r["success"] == true);
      pi.send(r#"{"id":"m","type":"set_model","provider":"fake","modelId":"m"}"#);
      pi.wait_for("set_model response", &|r| r["id"] == "m" && r["success"] == true);
      pi
    }

    fn send(&self, line: &str) {
      write_record(&self.stdin, &serde_json::from_str(line).unwrap()).unwrap();
    }

    fn wait_for(&self, what: &str, matches: &dyn Fn(&Value) -> bool) {
      let deadline = Instant::now() + Duration::from_secs(30);
      loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let record = self.records.recv_timeout(left).unwrap_or_else(|e| {
          panic!("no {what} from pi ({e}); it sent: {}", self.forwarded.lock().unwrap())
        });
        if matches(&record) {
          return;
        }
      }
    }

    /// Activates `agent` and the chat, as `profile_activate` does before a prompt.
    fn activate(&self, agent: &str) {
      crate::profiles::activate(&self.data_dir, agent).unwrap();
      self.gate.activate(CHAT, CHAT, None).unwrap();
    }

    /// Sends "hi" to `agent` and returns the request the model received.
    fn ask(&self, agent: &str) -> String {
      self.activate(agent);
      self.send(r#"{"id":"p","type":"prompt","message":"hi"}"#);
      self.wait_for("agent_settled", &|r| r["type"] == "agent_settled");
      self.seen.recv_timeout(Duration::from_secs(1)).expect("the model was called")
    }

    /// Makes the model run `code` in `codemode`: see [`Self::run`].
    fn run_code(
      &self,
      agent: &str,
      code: &str,
      choose: &dyn Fn(&Value) -> Option<&'static str>,
    ) -> (String, Vec<Value>) {
      self.run(agent, vec![vec![("codemode", serde_json::json!({ "code": code }))]], choose)
    }

    /// Makes the model call the tools of `script` (one entry per message) as the answer to the next
    /// message of `agent`, and answers every permission question with `choose(details)` (`None`
    /// cancels it, as closing the card would). Returns what the model received at the end (it holds
    /// the tools' results) and the details of the questions that were asked.
    fn run(
      &self,
      agent: &str,
      script: Vec<Vec<(&str, Value)>>,
      choose: &dyn Fn(&Value) -> Option<&'static str>,
    ) -> (String, Vec<Value>) {
      let own =
        |calls: Vec<(&str, Value)>| calls.into_iter().map(|(n, a)| (n.to_string(), a)).collect();
      self.script.lock().unwrap().extend(script.into_iter().map(own));
      self.activate(agent);
      self.send(r#"{"id":"p","type":"prompt","message":"do it"}"#);
      let asked = std::cell::RefCell::new(Vec::new());
      self.wait_for("agent_settled", &|r| {
        if r["type"] == "extension_ui_request" && r["method"] == "select" {
          let title = r["title"].as_str().unwrap_or_default();
          let details = title.strip_prefix("aion-permission:").expect("a permission question");
          let details: Value = serde_json::from_str(details).unwrap();
          assert_eq!(details["options"], r["options"], "the card offers what the shell decided");
          let answer = match choose(&details) {
            Some(v) => serde_json::json!({ "type": "extension_ui_response", "id": r["id"], "value": v }),
            None => serde_json::json!({ "type": "extension_ui_response", "id": r["id"], "cancelled": true }),
          };
          write_record(&self.stdin, &answer).unwrap();
          asked.borrow_mut().push(details);
        }
        r["type"] == "agent_settled"
      });
      let mut bodies = Vec::new();
      while let Ok(b) = self.seen.recv_timeout(Duration::from_millis(500)) {
        bodies.push(b);
      }
      (bodies.pop().expect("the model was called"), asked.into_inner())
    }

    /// Runs `/aion-mcp <action>` for `name`, as `mcp_action` does, and returns the extension's report.
    fn action(&self, action: &str, name: &str) -> Value {
      let (rid, rx) = self.bridge.begin();
      self.send(&format!(r#"{{"type":"prompt","message":"/aion-mcp {action} {rid} {name}"}}"#));
      let result = rx.recv_timeout(Duration::from_secs(60)).expect("the action reported back");
      self.bridge.end(&rid);
      result
    }
  }

  impl Drop for McpPi {
    fn drop(&mut self) {
      let _ = self.child.kill();
      let _ = self.child.wait();
    }
  }

  /// Scenario (real pi, fake model): `ask_user` in a normal chat sends the question to the WebView with
  /// the 5 minutes of timeout, waits, and gives the model the answer in the same run. Five questions in
  /// one request still go through (the limit of 4 is soft) but the model is told to stop asking.
  /// With the app in the tray no question is shown and the agent decides by itself.
  /// In Plan Mode nothing is asked during the run: the questions are published with the plan widget and
  /// the next user message clears them.
  #[test]
  fn the_agent_asks_the_user() {
    if resolve_dev_binary().is_err() {
      eprintln!("skipped: pi binary not found");
      return;
    }
    let root = std::env::temp_dir().join(format!("aion-pi-ask-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("data")).unwrap();
    let pi = McpPi::start(&root, &[]);
    pi.gate.activate(CHAT, CHAT, None).unwrap();
    let ask = |n: usize| {
      let questions: Vec<Value> = (0..n)
        .map(|i| {
          serde_json::json!({ "question": format!("Which format {i}?"),
            "options": [{ "label": "PDF" }, { "label": "Word" }] })
        })
        .collect();
      pi.script
        .lock()
        .unwrap()
        .push_back(vec![("ask_user".to_string(), serde_json::json!({ "questions": questions }))]);
    };
    // Last request the model received: it holds the result of the tool.
    let last_body = || {
      let mut last = None;
      while let Ok(body) = pi.seen.recv_timeout(Duration::from_millis(500)) {
        last = Some(body);
      }
      last.expect("the model was called")
    };

    for n in [1, 5] {
      ask(n);
      pi.send(r#"{"id":"p","type":"prompt","message":"do it"}"#);
      pi.wait_for("a question", &|r| {
        if r["type"] != "extension_ui_request" || r["method"] != "input" {
          return false;
        }
        assert_eq!(r["timeout"], 300_000, "{r}");
        let answers = vec![serde_json::json!({ "selected": ["Word"], "text": "in A4" }); n];
        let value = serde_json::json!({ "answers": answers }).to_string();
        let reply =
          serde_json::json!({ "type": "extension_ui_response", "id": r["id"], "value": value });
        write_record(&pi.stdin, &reply).unwrap();
        true
      });
      pi.wait_for("agent_settled", &|r| r["type"] == "agent_settled");
      let body = last_body();
      assert!(body.contains("Word") && body.contains("in A4"), "{body}");
      assert_eq!(body.contains("You have asked 5 questions"), n == 5, "{body}");
    }

    // The window is closed during the same pi process, so the state cannot be a startup setting.
    pi.away.store(true, Ordering::SeqCst);
    ask(1);
    pi.send(r#"{"id":"p","type":"prompt","message":"do it"}"#);
    pi.wait_for("agent_settled", &|r| {
      assert_ne!(r["method"], "input", "no card while the user is away: {r}");
      r["type"] == "agent_settled"
    });
    assert!(last_body().contains("The user is away"));
    pi.away.store(false, Ordering::SeqCst);

    pi.send(r#"{"id":"mode","type":"prompt","message":"/aion-plan mode plan"}"#);
    ask(1);
    pi.send(r#"{"id":"p","type":"prompt","message":"plan it"}"#);
    let published = std::cell::Cell::new(false);
    pi.wait_for("agent_settled", &|r| {
      assert_ne!(r["method"], "input", "no card while planning: {r}");
      if r["widgetKey"] == "aion-plan" && r["widgetLines"].to_string().contains("Which format 0?") {
        published.set(true);
      }
      r["type"] == "agent_settled"
    });
    assert!(published.get(), "the questions are published with the plan");
    assert!(last_body().contains("Recorded. The user will answer after reading the plan"));

    // The answers arrive as a normal message: the open questions are gone.
    pi.send(r#"{"id":"p","type":"prompt","message":"Word"}"#);
    let cleared = std::cell::Cell::new(false);
    pi.wait_for("agent_settled", &|r| {
      if r["widgetKey"] == "aion-plan" {
        cleared.set(!r["widgetLines"].to_string().contains("Which format"));
      }
      r["type"] == "agent_settled"
    });
    assert!(cleared.get(), "the next message clears the questions");
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// Installs plugin `acme` with one local server (`fake`, the script of `tests/fake-mcp.mjs`) that
  /// needs one secret value, `TOKEN`, and creates two agents: one that uses the plugin and one that
  /// does not. Returns the data folder's root, the agents' slugs and the file the server reports to.
  fn mcp_fixture(root: &Path) -> (String, String, PathBuf) {
    let data = root.join("data");
    let script = root.join("fake-mcp.mjs");
    let report = root.join("report.json");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(&script, include_str!("../tests/fake-mcp.mjs")).unwrap();
    let plugin = data.join("plugins/acme");
    std::fs::create_dir_all(&plugin).unwrap();
    let mcp = serde_json::json!({ "mcpServers": { "fake": {
      "command": "node",
      "args": [script, report],
      "env": { "TOKEN": "${TOKEN}" },
    }}});
    std::fs::write(plugin.join(".mcp.json"), mcp.to_string()).unwrap();
    let make = |name: &str, on: bool| {
      let plugins = on.then(|| {
        crate::profiles::PluginSelection::from([(
          "acme".to_string(),
          crate::profiles::PluginChoice::new(true),
        )])
      });
      let input = crate::profiles::ProfileInput {
        name: name.into(),
        description: String::new(),
        instructions: String::new(),
        plugins: Some(plugins.unwrap_or_default()),
        ..Default::default()
      };
      crate::profiles::create(&data, input, "2026-01-01T00:00:00Z").unwrap().slug
    };
    let (with, without) = (make("With", true), make("Without", false));
    (with, without, report)
  }

  /// All files under `dir`, as text (lossy), for leak checks.
  fn all_files_text(dir: &Path) -> String {
    let mut out = String::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
      for entry in std::fs::read_dir(&d).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
          stack.push(path);
        } else if let Ok(bytes) = std::fs::read(&path) {
          out.push_str(&String::from_utf8_lossy(&bytes));
        }
      }
    }
    out
  }

  /// End-to-end with the real pi binary, the real bridge and a local MCP server (needs `node`):
  /// the servers of the agent about to answer are registered right before its prompt and gone for
  /// an agent without the plugin; the server gets the secret the user typed but never the provider
  /// keys pi holds; neither the secret nor the channel's records reach what the WebView receives
  /// or any file in the data folder; `/aion-mcp check` reports the server's tools and which of
  /// them are read-only. Skipped when pi or node is missing.
  #[test]
  fn mcp_servers_follow_the_agent() {
    let (Ok(_), true) = (
      resolve_dev_binary(),
      Command::new("node").arg("--version").output().is_ok_and(|o| o.status.success()),
    ) else {
      eprintln!("skipped: pi binary or node not found");
      return;
    };
    let root = std::env::temp_dir().join(format!("aion-pi-mcp-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (with, without, report) = mcp_fixture(&root);
    let provider_env = vec![("ANTHROPIC_API_KEY".to_string(), "LEAK-PROVIDER-KEY".to_string())];
    let pi = McpPi::start(&root, &provider_env);

    // The user typed the plugin's secret in the app: it lives in the (fake) keychain only.
    let fields = crate::plugins::manifest::load(&layout::plugin_dir(&pi.data_dir, "acme").unwrap())
      .unwrap()
      .config_fields;
    let secret = "SECRET-TOKEN-VALUE";
    crate::plugins::config::set(
      &pi.data_dir,
      &*pi.bridge.secrets_for_tests(),
      "acme",
      &fields,
      &std::collections::BTreeMap::from([("TOKEN".to_string(), Some(secret.to_string()))]),
    )
    .unwrap();

    // An agent that uses the plugin: the model is told about the server (the extension registered
    // it inside this very turn), and the local server received the secret but not the provider key.
    let first = pi.ask(&with);
    assert!(first.contains("plugin_acme_fake"), "the server is declared to the model");
    let started = Instant::now();
    let env: Value = loop {
      if let Some(env) =
        std::fs::read_to_string(&report).ok().and_then(|t| serde_json::from_str(&t).ok())
      {
        break env;
      }
      assert!(started.elapsed() < Duration::from_secs(30), "the MCP server never started");
      thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(env["token"], secret);
    assert_eq!(env["anthropic"], "", "the provider key pi holds is blanked for the server");

    // The page's "Check" action: the tools and which ones may run without asking.
    let checked = pi.action("check", "plugin_acme_fake");
    assert_eq!(checked["ok"], true, "{checked}");
    assert_eq!(checked["status"], "connected", "{checked}");
    let tools: Vec<(String, bool)> = checked["tools"]
      .as_array()
      .unwrap()
      .iter()
      .map(|t| (t["name"].as_str().unwrap().to_string(), t["readOnly"] == true))
      .collect();
    assert!(
      tools.contains(&("echo".to_string(), true)) && tools.contains(&("wipe".to_string(), false)),
      "{tools:?}"
    );

    // An agent without the plugin: the server is unregistered and the model hears nothing of it.
    let second = pi.ask(&without);
    assert!(!second.contains("plugin_acme_fake"), "{second}");

    let forwarded = pi.forwarded.lock().unwrap().clone();
    let files = all_files_text(&pi.data_dir);
    for (what, text) in
      [("records for the WebView", &forwarded), ("files in the data folder", &files)]
    {
      assert!(!text.contains(secret), "the secret leaked into the {what}");
      assert!(!text.contains("LEAK-PROVIDER-KEY"), "a provider key leaked into the {what}");
    }
    for prefix in [mcp_bridge::CHANNEL_PREFIX, gate::CHANNEL_PREFIX] {
      assert!(!forwarded.contains(prefix), "channel requests must not reach the WebView");
    }
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary: the model reaches an MCP tool through `codemode`. A tool
  /// that declares itself read-only runs without a question; one that may change something waits for
  /// the user, and does not run when refused. Needs `node`.
  #[test]
  fn mcp_tools_of_the_agent_follow_the_chat_permissions() {
    let (Ok(_), true) = (
      resolve_dev_binary(),
      Command::new("node").arg("--version").output().is_ok_and(|o| o.status.success()),
    ) else {
      eprintln!("skipped: pi binary or node not found");
      return;
    };
    let root = std::env::temp_dir().join(format!("aion-pi-mcp-ask-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (with, _without, report) = mcp_fixture(&root);
    let pi = McpPi::start(&root, &[]);
    let fields = crate::plugins::manifest::load(&layout::plugin_dir(&pi.data_dir, "acme").unwrap())
      .unwrap()
      .config_fields;
    crate::plugins::config::set(
      &pi.data_dir,
      &*pi.bridge.secrets_for_tests(),
      "acme",
      &fields,
      &std::collections::BTreeMap::from([("TOKEN".to_string(), Some("t".to_string()))]),
    )
    .unwrap();
    let wiped = || report.with_extension("json.wipe-called").exists();
    let call = |tool: &str| format!("return await tools.mcp__plugin_acme_fake__{tool}({{}});");
    let never = |q: &Value| -> Option<&'static str> { panic!("no question expected: {q}") };

    // Read-only tool: no question, and the server's answer reaches the model.
    let (body, _) = pi.run_code(&with, &call("echo"), &never);
    assert!(body.contains("ECHO-RESULT-MARKER"), "{body}");

    // A tool that does not declare itself read-only (it "wipes"): refused, then allowed for the
    // chat, then free.
    let (body, asked) = pi.run_code(&with, &call("wipe"), &|_| Some("deny"));
    assert!(!wiped() && body.contains("Not allowed"), "{body}");
    assert_eq!(asked[0]["kind"], "plugin");
    pi.run_code(&with, &call("wipe"), &|_| Some("chat_tool"));
    let (body, _) = pi.run_code(&with, &call("wipe"), &never);
    assert!(wiped() && body.contains("WIPE-RESULT-MARKER"), "{body}");
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary: pi's own tools go through the gate whether the model calls
  /// them directly, several at once or from `codemode`. A refused write leaves no file, a grant for
  /// the chat's folder covers the next one, a mode changed during the turn counts at once, and a
  /// long output can be read back without a question. Skipped when pi is missing.
  #[cfg(unix)]
  #[test]
  fn built_in_tools_ask_before_running() {
    if resolve_dev_binary().is_err() {
      eprintln!("skipped: pi binary not found");
      return;
    }
    let root = std::env::temp_dir().join(format!("aion-pi-gate-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("home")).unwrap();
    let provider_env = vec![("ANTHROPIC_API_KEY".to_string(), "LEAK-PROVIDER-KEY".to_string())];
    let pi = McpPi::start(&root, &provider_env);
    let agent = crate::store::DEFAULT_PROFILE;
    let write = |name: &str| ("write", serde_json::json!({ "path": name, "content": "x" }));
    let bash = |command: &str| ("bash", serde_json::json!({ "command": command }));
    let exists = |name: &str| pi.workspace.join(name).exists();
    let never = |q: &Value| -> Option<&'static str> { panic!("no question expected: {q}") };

    // New chats start in `Auto`, which lets a write in the chat's own folder pass: this test is about
    // the questions, so it starts from the mode that asks.
    pi.chats.set_mode(CHAT, Mode::Ask);
    let (body, asked) = pi.run(agent, vec![vec![write("no.txt")]], &|_| Some("deny"));
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0]["path"], pi.workspace.join("no.txt").to_str().unwrap());
    assert!(!exists("no.txt") && body.contains("Not allowed"), "{body}");

    // Two calls at once: the second waits for the answer to the first, which covers it too.
    let both = vec![vec![write("a.txt"), write("b.txt")]];
    let (_, asked) = pi.run(agent, both, &|_| Some("chat_folder"));
    assert_eq!(asked.len(), 1, "one question for both: {asked:?}");
    assert!(exists("a.txt") && exists("b.txt"));
    pi.run(agent, vec![vec![write("c.txt")]], &never);
    assert!(exists("c.txt"));

    // Calls made inside a script are judged one by one.
    let code = "return await tools.bash({ command: 'touch from-script' });";
    let (_, asked) = pi.run_code(agent, code, &|_| Some("deny"));
    assert_eq!(asked[0]["command"], "touch from-script");
    assert!(!exists("from-script"));

    // The second command of the turn runs without a question: the mode changed in between.
    let turn = vec![vec![bash("touch one")], vec![bash("touch two")]];
    let (_, asked) = pi.run(agent, turn, &|_| {
      pi.chats.set_mode(CHAT, Mode::Full);
      Some("once")
    });
    assert_eq!(asked.len(), 1, "{asked:?}");
    assert!(exists("one") && exists("two"));

    // Even in full access `bash` sees neither the provider keys nor the app's own variables.
    let (body, _) =
      pi.run(agent, vec![vec![bash("env | cut -d= -f1 > names.txt; echo done")]], &never);
    // Only the names are written and compared: the values are those of whoever runs the tests.
    let names = std::fs::read_to_string(pi.workspace.join("names.txt")).unwrap();
    assert!(names.lines().any(|n| n == "PATH") && body.contains("done"));
    let leaked = names.lines().find(|n| *n == "ANTHROPIC_API_KEY" || n.starts_with("AION_"));
    assert_eq!(leaked, None);

    // An output too long for the model is saved by pi in the temporary folder: back in the strictest
    // mode, the model can still read it.
    let (body, _) = pi.run(agent, vec![vec![bash("seq 1 20000")]], &never);
    let name = body.find("pi-bash-").expect("pi names the file");
    let start = body[..name].rfind(['"', ' ', '[']).unwrap() + 1;
    let end = name + body[name..].find(".log").expect("a log file") + 4;
    pi.chats.set_mode(CHAT, Mode::Ask);
    pi.run(agent, vec![vec![("read", serde_json::json!({ "path": &body[start..end] }))]], &never);
    let _ = std::fs::remove_file(&body[start..end]);
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary, on every platform: `bash` runs with the chat's environment
  /// (its temporary folder is inside the chat, the Python variables are set) and the
  /// `sandbox_install` tool is declared to the model, asks before running, refuses a blocked package
  /// without asking and reaches the shell's installer once approved. Skipped when pi is missing.
  #[test]
  fn bash_gets_the_chat_environment_and_packages_ask() {
    if resolve_dev_binary().is_err() {
      eprintln!("skipped: pi binary not found");
      return;
    }
    let root = std::env::temp_dir().join(format!("aion-pi-python-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("home")).unwrap();
    let provider_env = vec![("ANTHROPIC_API_KEY".to_string(), "LEAK-PROVIDER-KEY".to_string())];
    let pi = McpPi::start(&root, &provider_env);
    let agent = crate::store::DEFAULT_PROFILE;
    let never = |q: &Value| -> Option<&'static str> { panic!("no question expected: {q}") };
    pi.chats.set_mode(CHAT, Mode::Full);

    // Git Bash shows `$TMP` in its own form, so the check is where a file written there lands.
    // The chat's variables are added on top: the provider keys stay hidden (Fase 1 gate).
    let probe = r#"touch "$TMP/probe" && echo "nousersite=$PYTHONNOUSERSITE keys=$(env | grep -c LEAK-PROVIDER)""#;
    let (body, _) =
      pi.run(agent, vec![vec![("bash", serde_json::json!({ "command": probe }))]], &never);
    assert!(body.contains("nousersite=1") && body.contains("keys=0"), "{body}");
    assert!(layout::tmp_dir(&pi.data_dir, CHAT).unwrap().join("probe").is_file(), "{body}");

    // The model is told to describe its commands, and the card gets the description. A command
    // without one (above, and here from a script) still runs or asks: the shell sees no description.
    assert!(body.contains("The agent asks permission to"), "{body}");
    pi.chats.set_mode(CHAT, Mode::Ask);
    let described = serde_json::json!({ "command": "touch x", "description": "Create the file x" });
    let (_, asked) = pi.run(agent, vec![vec![("bash", described)]], &|_| Some("deny"));
    assert_eq!(asked[0]["description"], "Create the file x");
    assert_eq!(asked[0]["command"], "touch x");
    let code = "return await tools.bash({ command: 'touch from-script' });";
    let (_, asked) = pi.run_code(agent, code, &|_| Some("deny"));
    assert_eq!(asked[0]["command"], "touch from-script");
    assert!(asked[0]["description"].is_null(), "{asked:?}");
    pi.chats.set_mode(CHAT, Mode::Full);

    // A licence-blocked package is refused even in full access, without a card.
    let install = |pkgs: Value| ("sandbox_install", serde_json::json!({ "packages": pkgs }));
    let (body, _) = pi.run(agent, vec![vec![install(serde_json::json!(["PyMuPDF"]))]], &never);
    assert!(body.contains("licence"), "{body}");

    // In Ask it shows the packages; once approved the shell runs it (no uv in this test).
    pi.chats.set_mode(CHAT, Mode::Ask);
    let (body, asked) =
      pi.run(agent, vec![vec![install(serde_json::json!(["seaborn"]))]], &|_| Some("once"));
    assert_eq!(asked.len(), 1, "{asked:?}");
    assert_eq!(asked[0]["kind"], "packages");
    assert_eq!(asked[0]["packages"], serde_json::json!(["seaborn"]));
    assert!(body.contains("uv is not available"), "{body}");
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary: "Spiegami meglio" while a command waits for its permission. The
  /// agent stays paused during the explanation, which comes from a pi of its own that reads the script;
  /// after the answer the same turn goes on, and nothing of the explanation is in the chat's context.
  #[test]
  fn a_command_can_be_explained_while_the_agent_waits() {
    let Ok(bin) = resolve_dev_binary() else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    let root = std::env::temp_dir().join(format!("aion-pi-explain-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("home")).unwrap();
    let pi = McpPi::start(&root, &[]);
    std::fs::write(pi.workspace.join("job.sh"), "# SCRIPT-MARKER\ntouch done.txt\n").unwrap();
    let input: crate::command_explainer::ExplainInput = serde_json::from_value(serde_json::json!({
      "conversationId": CHAT, "model": "fake/m", "command": "bash job.sh", "language": "it",
    }))
    .unwrap();
    let places =
      gate::chat_places(&pi.data_dir, &root.join("home"), CHAT, None, Vec::new()).unwrap();
    let done = || pi.workspace.join("done.txt").exists();
    let sent = std::cell::RefCell::new(Vec::new());

    let turn = vec![vec![("bash", serde_json::json!({ "command": "bash job.sh" }))]];
    let (body, asked) = pi.run(crate::store::DEFAULT_PROFILE, turn, &|_| {
      while pi.seen.try_recv().is_ok() {}
      let job = crate::agent_writer::Job::new("e");
      let text =
        crate::command_explainer::explain(&job, &bin, &pi.data_dir, &[], &input, &places, &|_| {});
      assert_eq!(text.unwrap(), "ok");
      while let Ok(body) = pi.seen.try_recv() {
        sent.borrow_mut().push(body);
      }
      assert!(!done(), "the command waits for the answer");
      Some("once")
    });
    assert_eq!(asked.len(), 1, "the explanation asks nothing: {asked:?}");
    assert!(done(), "the agent went on after the answer: {body}");
    let sent = sent.into_inner();
    assert_eq!(sent.len(), 1, "only the explanation reached the model meanwhile");
    assert!(sent[0].contains("SCRIPT-MARKER") && sent[0].contains("explain a computer command"));
    assert!(!body.contains("SCRIPT-MARKER") && !body.contains("explain a computer command"));
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary: `apply_file` on a document outside the working folder
  /// asks with replace / copy / refuse; "once" replaces it after a backup and the result names the
  /// backup for "Ripristina originale"; "copy" writes `Offerta (1).docx` and leaves the original.
  #[test]
  fn apply_file_replaces_a_document_after_asking() {
    if resolve_dev_binary().is_err() {
      eprintln!("skipped: pi binary not found");
      return;
    }
    let root = std::env::temp_dir().join(format!("aion-pi-apply-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let desktop = root.join("home").join("Desktop");
    std::fs::create_dir_all(&desktop).unwrap();
    let pi = McpPi::start(&root, &[]);
    let agent = crate::store::DEFAULT_PROFILE;
    let original = desktop.join("Offerta.docx");
    crate::documents::apply::write_docx(&original, "old");
    std::thread::sleep(std::time::Duration::from_millis(50));
    crate::documents::apply::write_docx(&pi.workspace.join("out.docx"), "new");
    let call = || {
      let input =
        serde_json::json!({ "source": "out.docx", "destination": original, "summary": "Prezzi" });
      vec![vec![("apply_file", input)]]
    };

    let (body, asked) = pi.run(agent, call(), &|_| Some("once"));
    assert_eq!(asked.len(), 1, "{asked:?}");
    assert_eq!(asked[0]["kind"], "apply");
    assert_eq!(asked[0]["options"], serde_json::json!(["once", "copy", "deny"]));
    assert!(body.contains("Backup id: "), "{body}");
    assert_eq!(
      std::fs::read(&original).unwrap(),
      std::fs::read(pi.workspace.join("out.docx")).unwrap()
    );
    assert_eq!(pi.chats.1.lock().unwrap().len(), 1, "the backup is recorded");

    let (body, _) = pi.run(agent, call(), &|_| Some("copy"));
    assert!(body.contains("Saved as a copy"), "{body}");
    assert!(desktop.join("Offerta (1).docx").is_file());
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary: the rewind behind "regenerate" (the steps of
  /// `session-sync.ts`: fork, bind, switch, prompt). Regenerating the FIRST exchange makes pi report
  /// a session file it has not written, and the chat must still answer, without the discarded
  /// exchange in the model's context. Regenerating the second one moves a real file and keeps the first,
  /// also once the chat is left and reopened from the index, as after a restart of the app.
  #[test]
  fn regenerating_an_exchange_rewinds_the_real_pi() {
    if resolve_dev_binary().is_err() {
      eprintln!("skipped: pi binary not found");
      return;
    }
    let root = std::env::temp_dir().join(format!("aion-pi-regen-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let pi = McpPi::start(&root, &[]);
    let agent = crate::store::DEFAULT_PROFILE;
    // `data` of pi's answer to an RPC command.
    let request = |command: Value| -> Value {
      let mut command = command;
      command["id"] = "q".into();
      write_record(&pi.stdin, &command).unwrap();
      let data = std::cell::RefCell::new(Value::Null);
      pi.wait_for("rpc response", &|r| {
        let ours = r["type"] == "response" && r["id"] == "q";
        if ours {
          assert_eq!(r["success"], true, "{r}");
          *data.borrow_mut() = r["data"].clone();
        }
        ours
      });
      data.into_inner()
    };
    let session_file = || {
      let state = request(serde_json::json!({ "type": "get_state" }));
      state["sessionFile"].as_str().unwrap().to_string()
    };
    // Roles of the conversation the model received (the system prompt is not of interest).
    let roles = |body: &str| -> Vec<String> {
      let body: Value = serde_json::from_str(body).unwrap();
      let messages = body["messages"].as_array().unwrap().iter();
      let roles = messages.map(|m| m["role"].as_str().unwrap().to_string());
      roles.filter(|r| r == "user" || r == "assistant").collect()
    };
    let conn = crate::store::open_in_memory().unwrap();
    crate::store::conversations::ensure(&conn, CHAT).unwrap();
    crate::store::sessions::set_pi_session(&conn, CHAT, Some(&session_file())).unwrap();
    // Rewinds pi to before its user message number `at`; returns whether pi had written the fork.
    let rewind = |at: usize| -> bool {
      let messages = request(serde_json::json!({ "type": "get_fork_messages" }));
      let entry = messages["messages"][at]["entryId"].clone();
      request(serde_json::json!({ "type": "fork", "entryId": entry }));
      let forked = session_file();
      let written = Path::new(&forked).exists();
      let bound = crate::session::set_session(&conn, &pi.data_dir, CHAT, &forked).unwrap();
      request(serde_json::json!({ "type": "switch_session", "sessionPath": bound }));
      assert_eq!(session_file(), bound);
      // An empty session remembers no model: the app chooses it again before every prompt
      // (`applyRuntimeSettings`), and without this the test would call pi's default provider.
      request(serde_json::json!({ "type": "set_model", "provider": "fake", "modelId": "m" }));
      written
    };

    assert_eq!(roles(&pi.ask(agent)), ["user"]);
    assert!(!rewind(0), "pi writes no file for a fork without messages");
    assert_eq!(roles(&pi.ask(agent)), ["user"], "the discarded exchange is forgotten");
    assert_eq!(roles(&pi.ask(agent)), ["user", "assistant", "user"]);
    assert!(rewind(1), "a fork that keeps messages is written");
    assert_eq!(roles(&pi.ask(agent)), ["user", "assistant", "user"], "the first one is kept");

    // Leave the chat, then reopen the file the index holds for it.
    request(serde_json::json!({ "type": "new_session" }));
    let info = crate::session::session_info(&conn, &pi.data_dir, CHAT, false).unwrap();
    assert!(!info.created, "the chat keeps its session");
    request(serde_json::json!({ "type": "switch_session", "sessionPath": info.session_path }));
    request(serde_json::json!({ "type": "set_model", "provider": "fake", "modelId": "m" }));
    assert_eq!(roles(&pi.ask(agent)), ["user", "assistant", "user", "assistant", "user"]);
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
  }

  /// End-to-end with the real pi binary: when the shell does not recognise the extension (here, a
  /// wrong nonce), no prompt may be sent, and a tool called anyway is blocked even in full access.
  #[test]
  fn a_silent_gate_blocks_every_tool() {
    if resolve_dev_binary().is_err() {
      eprintln!("skipped: pi binary not found");
      return;
    }
    let root = std::env::temp_dir().join(format!("aion-pi-nogate-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let pi = McpPi::start_with_gate(&root, &[], "wrong".into());
    pi.chats.set_mode(CHAT, Mode::Full);
    let call = ("write", serde_json::json!({ "path": "x.txt", "content": "x" }));
    let (body, asked) = pi.run(crate::store::DEFAULT_PROFILE, vec![vec![call]], &|_| Some("once"));
    assert!(asked.is_empty() && !pi.workspace.join("x.txt").exists());
    assert!(body.contains("the permission check failed"), "{body}");
    assert_eq!(pi.gate.wait_ready().unwrap_err().code, "permissions_unavailable");
    drop(pi);
    let _ = std::fs::remove_dir_all(&root);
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
    let Ok(bin) = resolve_dev_binary() else {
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
