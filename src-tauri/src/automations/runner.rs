//! Headless execution of one automation run.
//!
//! Role: given an automation id, runs its prompt once with a pi of its own, stores the exchange as
//! a normal chat (so the user can open and continue it) and records the outcome in
//! `automation_runs`. The scheduler (later step), "run now" and the catch-up at startup all call
//! [`execute`]; nothing here knows about the UI or the tray.
//!
//! Why a dedicated pi and not the shared `PiState`: its processes belong to the open chats and
//! side threads: they read the `active-*` files of their lane and forward every event to the UI. A run
//! that fired while the user is typing would corrupt that chat. A run therefore starts its own pi, with
//! its files in `pi/aion-runs/<run_id>/` (removed afterwards), a sink instead of the UI stream and
//! a gate that refuses every permission question (nobody is there to answer).
//!
//! The testable core is [`run_with`], which needs no Tauri app: the end-to-end test drives it with
//! the real pi binary and a fake model server.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::store::{self, AutomationRow, RunRow};
use crate::permissions::gate::{ChatStore, DeniedAsk, IndexStore};
use crate::pi::{PiProcess, RunOptions};
use crate::profiles::{self, SkillSource};
use crate::projects::extraction::{ExtractEnv, ExtractQueue};
use crate::projects::store::ProjectRow;
use crate::store::conversations;
use crate::store::{IndexState, Result, StoreError};
use crate::{layout, permissions, projects, session};

/// Event emitted when a run starts and when it ends (`{run_id, automation_id, status, conversation_id}`).
pub const RUN_EVENT: &str = "automations://run";
/// Event emitted after every write to the automations tables, so the UI can refresh its list.
pub const CHANGED_EVENT: &str = "automations://changed";

/// How long one run may take before its pi is killed. Generous because an agent may chain many tool
/// calls, but bounded so a stuck run cannot hold a pi (and the job lock) forever.
pub const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Longest wait for the answer to one of the setup commands (`switch_session`, `set_model`...).
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// Prefix of the prompt when the user starts the run by hand, so the agent knows the run is not
/// the scheduled one (same convention as AION Agents).
const MANUAL_PREFIX: &str = "[Manual trigger]\n";

/// Reason stored for a run skipped because the previous one of the same automation had not ended.
pub const ALREADY_RUNNING: &str = "already running";

/// Automations running right now. One automation never runs twice at once: a second firing (slow
/// run, "run now" during a scheduled run) is recorded as `skipped`.
static RUNNING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// Number of runs executing right now (scheduled, catch-up or manual), for `automation_status`.
pub fn running_count() -> usize {
  RUNNING.lock().unwrap_or_else(|e| e.into_inner()).len()
}

/// Holds the "this automation is running" mark; releases it on drop, also when the run panics.
struct JobLock(String);

impl JobLock {
  /// Marks `id` as running, or `None` when it already is.
  fn acquire(id: &str) -> Option<Self> {
    let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    running.insert(id.to_string()).then(|| Self(id.to_string()))
  }
}

impl Drop for JobLock {
  fn drop(&mut self) {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
  }
}

/// Everything a run needs from the outside world. Built from the Tauri app by [`execute`] and by
/// hand in the tests.
pub struct RunContext<'a> {
  pub index: &'a IndexState,
  pub data_dir: &'a Path,
  pub home: &'a Path,
  /// The pi binary.
  pub bin: &'a Path,
  /// Provider keys and settings put in pi's environment (from the keychain).
  pub provider_env: &'a [(String, String)],
  /// Permission store the run's gate reads (the real one is backed by the index).
  pub chats: Arc<dyn ChatStore>,
  pub queue: &'a ExtractQueue,
  pub extract_env: Option<&'a ExtractEnv>,
  pub skills: &'a dyn SkillSource,
  /// Time limit of the whole prompt.
  pub timeout: Duration,
  /// `(provider, model id)` to force. `None` lets pi use its own default (see [`ensure_model`]);
  /// the tests force their fake model because the developer's environment may give pi a real one.
  pub model: Option<(&'a str, &'a str)>,
  /// Receives `(event name, payload)` for [`RUN_EVENT`] and [`CHANGED_EVENT`].
  pub emit: &'a dyn Fn(&str, Value),
  /// Called with the automation once its run really begins, i.e. was not skipped.
  pub started: &'a dyn Fn(&AutomationRow),
}

/// Runs automation `automation_id` once. Called by "run now" (`trigger = "manual"`), by the
/// scheduler (`"scheduler"`) and by the startup catch-up (`"catchup"`). Blocks until the run is
/// over: callers run it on a thread of their own.
///
/// Side effects: rows in `automation_runs`, a chat with the exchange, `next_run_at` moved ahead,
/// events for the UI. Returns the final run row.
pub fn execute(app: &AppHandle, automation_id: &str, trigger: &str) -> Result<RunRow> {
  execute_as(app, automation_id, trigger, &uuid::Uuid::new_v4().to_string())
}

/// [`execute`] with a caller-chosen `run_id`: "run now" returns the id to the UI before the run
/// has started, so it must be fixed in advance.
pub fn execute_as(
  app: &AppHandle,
  automation_id: &str,
  trigger: &str,
  run_id: &str,
) -> Result<RunRow> {
  let internal = |e: String| StoreError::new("internal", e);
  let data_dir = app.path().app_data_dir().map_err(|e| internal(e.to_string()))?;
  let home = app.path().home_dir().map_err(|e| internal(e.to_string()))?;
  let bin = crate::pi::resolve_binary(app).map_err(internal)?;
  let provider_env = crate::pi::provider_env(app);
  let index = app.state::<IndexState>();
  let queue = app.state::<ExtractQueue>();
  let extract_env = ExtractEnv::from_app(app);
  let emitter = app.clone();
  let emit = move |event: &str, payload: Value| {
    let _ = emitter.emit(event, payload);
  };
  let ctx = RunContext {
    index: &index,
    data_dir: &data_dir,
    home: &home,
    bin: &bin,
    provider_env: &provider_env,
    chats: Arc::new(IndexStore(app.clone())),
    queue: &queue,
    extract_env: extract_env.as_ref(),
    skills: &crate::plugins::InstalledSkills,
    timeout: RUN_TIMEOUT,
    model: None,
    emit: &emit,
    started: &|automation| super::notify::notify_start(app, automation, trigger, run_id),
  };
  let run = run_with(&ctx, automation_id, trigger, run_id)?;
  // After the run is recorded: tell the user (the app may be hidden in the tray).
  super::notify::notify_run(app, &run);
  Ok(run)
}

/// The body of [`execute`], with its dependencies explicit. `run_id` names the run row and its
/// private folder. Errors are only those that stop the run from being recorded at all (unknown
/// automation, unreadable index); every other failure ends up in the run row as `error`/`skipped`.
pub fn run_with(
  ctx: &RunContext<'_>,
  automation_id: &str,
  trigger: &str,
  run_id: &str,
) -> Result<RunRow> {
  let automation = ctx
    .index
    .with(|c| store::get(c, automation_id))?
    .ok_or_else(|| StoreError::new("not_found", "automation not found"))?;

  // One run at a time per automation. The skipped attempt is still recorded so the history shows it.
  let Some(_lock) = JobLock::acquire(automation_id) else {
    ctx.index.with(|c| store::insert_run(c, run_id, automation_id, trigger))?;
    return finish(ctx, &automation, run_id, "skipped", None, Some(ALREADY_RUNNING), None);
  };
  ctx.index.with(|c| store::insert_run(c, run_id, automation_id, trigger))?;
  (ctx.emit)(RUN_EVENT, run_event(run_id, automation_id, "running", None));
  (ctx.emit)(CHANGED_EVENT, Value::Null);

  // The agent or the project may have disappeared since the automation was created: pause it (so
  // the scheduler stops firing it) and record why, instead of running with the wrong agent.
  let project = match resolve_project(ctx, &automation) {
    Ok(p) => p,
    Err(reason) => return skip_and_pause(ctx, &automation, run_id, &reason),
  };
  if !profiles::exists(ctx.data_dir, &automation.profile_slug) {
    return skip_and_pause(ctx, &automation, run_id, "profile_missing");
  }

  // The slot is consumed as soon as the run really starts, so a slow run is never fired again by
  // the next tick. A manual run is outside the schedule and leaves `next_run_at` alone.
  if trigger != "manual" {
    ctx.index.with(|c| store::mark_fired(c, automation_id, Utc::now()))?;
  }

  (ctx.started)(&automation);
  let outcome = match run_turn(ctx, &automation, project.as_ref(), trigger, run_id) {
    Ok(outcome) => outcome,
    Err(message) => {
      Outcome { status: "error", conversation_id: None, message: Some(message), text: None }
    }
  };
  finish(
    ctx,
    &automation,
    run_id,
    outcome.status,
    outcome.conversation_id.as_deref(),
    outcome.message.as_deref(),
    outcome.text.as_deref(),
  )
}

/// Final state of a run before it is written to the database.
struct Outcome {
  status: &'static str,
  conversation_id: Option<String>,
  message: Option<String>,
  text: Option<String>,
}

/// Payload of [`RUN_EVENT`].
fn run_event(
  run_id: &str,
  automation_id: &str,
  status: &str,
  conversation_id: Option<&str>,
) -> Value {
  json!({ "run_id": run_id, "automation_id": automation_id, "status": status,
    "conversation_id": conversation_id })
}

/// Writes the final state of the run and tells the UI.
fn finish(
  ctx: &RunContext<'_>,
  automation: &AutomationRow,
  run_id: &str,
  status: &str,
  conversation_id: Option<&str>,
  message: Option<&str>,
  preview: Option<&str>,
) -> Result<RunRow> {
  let row =
    ctx.index.with(|c| store::finish_run(c, run_id, status, conversation_id, message, preview))?;
  (ctx.emit)(RUN_EVENT, run_event(run_id, &automation.id, status, conversation_id));
  (ctx.emit)(CHANGED_EVENT, Value::Null);
  Ok(row)
}

/// Pauses the automations hit by `reason` and ends the run as `skipped`.
fn skip_and_pause(
  ctx: &RunContext<'_>,
  automation: &AutomationRow,
  run_id: &str,
  reason: &str,
) -> Result<RunRow> {
  ctx.index.with(|c| {
    if reason == "profile_missing" {
      store::pause_for(c, store::PauseTarget::Profile(&automation.profile_slug), reason)?;
    } else if let Some(project) = &automation.project_id {
      store::pause_for(c, store::PauseTarget::Project(project), reason)?;
    }
    Ok(())
  })?;
  finish(ctx, automation, run_id, "skipped", None, Some(reason), None)
}

/// The project of the automation, `Ok(None)` for a classic one. `Err(reason)` when it can no longer
/// run: the project row is gone or its folder is missing.
fn resolve_project(
  ctx: &RunContext<'_>,
  automation: &AutomationRow,
) -> std::result::Result<Option<ProjectRow>, String> {
  let Some(id) = &automation.project_id else { return Ok(None) };
  let project = ctx
    .index
    .with(|c| projects::store::by_id(c, id))
    .map_err(|e| e.message)?
    .ok_or("project_access_lost")?;
  if !project.root().is_dir() {
    return Err("project_access_lost".into());
  }
  Ok(Some(project))
}

/// Removes the run's private folder and stops its pi, whatever way the run ends (including a panic).
struct RunScope {
  dir: PathBuf,
  pi: Option<PiProcess>,
}

impl Drop for RunScope {
  fn drop(&mut self) {
    if let Some(pi) = &self.pi {
      // Graceful first (lets pi flush the session file), then the process is gone for sure.
      pi.shutdown();
    }
    let _ = std::fs::remove_dir_all(&self.dir);
  }
}

/// Prepares the chat, starts pi, sends the prompt and stores the answer. `Err` is a failure to
/// report as an `error` run with that message.
fn run_turn(
  ctx: &RunContext<'_>,
  automation: &AutomationRow,
  project: Option<&ProjectRow>,
  trigger: &str,
  run_id: &str,
) -> std::result::Result<Outcome, String> {
  let e = |err: StoreError| err.message;
  let chat = prepare_conversation(ctx, automation, project).map_err(e)?;
  let (info, session_dir, perms) = ctx
    .index
    .with(|c| {
      let info = session::session_info(c, ctx.data_dir, &chat, false)?;
      let row = crate::store::sessions::get_row(c, &chat)?;
      let session_dir = row.map_or_else(|| chat.clone(), |r| r.session_dir);
      Ok((info, session_dir, permissions::store::load(c, &chat)?))
    })
    .map_err(e)?;
  let session_path = info.session_path.ok_or("the chat has no session file")?;

  // The four files the extensions read, in the run's private folder.
  let dir = layout::aion_run_dir(ctx.data_dir, run_id);
  std::fs::create_dir_all(&dir).map_err(|err| format!("cannot create the run folder: {err}"))?;
  let mut scope = RunScope { dir: dir.clone(), pi: None };
  profiles::activate_with_in(ctx.data_dir, &dir, &automation.profile_slug, ctx.skills)
    .map_err(e)?;
  profiles::write_attached_folders_in(&dir, &perms).map_err(e)?;
  projects::active::write_active_project_in(&dir, project, ctx.queue, ctx.extract_env)
    .map_err(e)?;

  let (tx, rx) = mpsc::channel::<Value>();
  let options = RunOptions {
    aion_dir: dir,
    interactive: false,
    chat: chat.clone(),
    sink: Box::new(move |record| {
      let _ = tx.send(record);
    }),
  };
  let pi = PiProcess::start_run(
    ctx.bin,
    ctx.data_dir,
    ctx.home,
    ctx.provider_env,
    ctx.chats.clone(),
    options,
  )?;
  let gate = pi.gate().clone();
  scope.pi = Some(pi);
  let pi = scope.pi.as_ref().expect("just set");

  // The gate needs the chat's folders before the first tool call, and its extension must have
  // loaded: without it pi would run tools unchecked.
  gate
    .activate(&chat, &session_dir, project.map(|p| p.root()).as_deref())
    .and_then(|()| gate.wait_ready())
    .map_err(e)?;

  request(pi, &rx, json!({ "type": "switch_session", "sessionPath": session_path }))?;
  ensure_model(pi, &rx, ctx.model)?;

  let prompt = if trigger == "manual" {
    format!("{MANUAL_PREFIX}{}", automation.prompt)
  } else {
    automation.prompt.clone()
  };
  request(pi, &rx, json!({ "type": "prompt", "message": prompt }))?;
  let turn = drive_turn(&rx, Instant::now() + ctx.timeout);
  if matches!(turn, Turn::TimedOut) {
    pi.kill();
  }

  // Store the exchange even when the turn failed: the chat then shows what was asked and what
  // went wrong, instead of an empty conversation.
  let (text, error) = match &turn {
    Turn::Settled { text, error } => (text.clone(), error.clone()),
    Turn::TimedOut => (String::new(), Some(format!("timed out after {} s", ctx.timeout.as_secs()))),
    Turn::PiDied => (String::new(), Some("pi stopped before finishing the turn".to_string())),
  };
  store_messages(ctx, &chat, &prompt, &text, error.as_deref()).map_err(e)?;

  let denied = gate.take_denied_asks();
  let (status, message) = match (&error, denied.is_empty()) {
    (Some(err), _) => ("error", Some(err.clone())),
    (None, false) => ("needs_confirmation", Some(needs_confirmation_message(&denied))),
    (None, true) => ("success", None),
  };
  Ok(Outcome { status, conversation_id: Some(chat), message, text: Some(text) })
}

/// Human-readable list of the actions a run could not do because they need a confirmation.
fn needs_confirmation_message(denied: &[DeniedAsk]) -> String {
  let tools: Vec<&str> = denied.iter().map(|d| d.tool.as_str()).collect();
  format!("needs confirmation: {} (nobody is present during an automation run)", tools.join(", "))
}

/// Creates (or reuses) the chat that receives the run and returns its id.
///
/// `fixed` reuses the chat remembered in the automation as long as it still exists (the user may
/// have deleted it, then a new one takes its place); `new` starts a chat per run. The chat is
/// tagged with `metadata.source = "scheduled_job"` so the UI can mark it, and gets the
/// automation's agent and permission mode.
fn prepare_conversation(
  ctx: &RunContext<'_>,
  automation: &AutomationRow,
  project: Option<&ProjectRow>,
) -> Result<String> {
  ctx.index.with(|c| {
    let reused = match (&automation.session_mode[..], &automation.session_id) {
      ("fixed", Some(id)) if conversations::get(c, id)?.is_some() => Some(id.clone()),
      _ => None,
    };
    let fresh = reused.is_none();
    let chat = reused.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    match project {
      Some(p) => projects::store::create_conversation(c, p, &chat, Some(&automation.profile_slug))?,
      None => conversations::ensure(c, &chat)?,
    }
    conversations::set_profile(c, &chat, &automation.profile_slug)?;
    conversations::merge_metadata(
      c,
      &chat,
      &json!({ "source": "scheduled_job", "cron_job_id": automation.id,
        "cron_job_name": automation.name }),
    )?;
    // The configured mode wins over the project default ("auto") that `create_conversation` sets.
    let mode = match automation.permission_mode.as_str() {
      "auto" => permissions::Mode::Auto,
      "full" => permissions::Mode::Full,
      _ => permissions::Mode::Ask,
    };
    permissions::store::set_mode(c, &chat, mode)?;
    if automation.session_mode == "fixed" && fresh {
      store::set_session_id(c, &automation.id, &chat)?;
    }
    Ok(chat)
  })
}

/// Saves the prompt and the answer in the chat in the shape the UI persists them
/// (`ui/src/data/adapters/pi/chat.ts`): the assistant message carries its text both as `content`
/// and as a one-segment `timeline`. Tool-call cards are not reconstructed (known gap): the chat
/// shows the text only.
fn store_messages(
  ctx: &RunContext<'_>,
  chat: &str,
  prompt: &str,
  text: &str,
  error: Option<&str>,
) -> Result<()> {
  let answer = match (text.is_empty(), error) {
    (false, Some(err)) => format!("{text}\n\n⚠ {err}"),
    (true, Some(err)) => format!("⚠ {err}"),
    _ => text.to_string(),
  };
  ctx.index.with(|c| {
    conversations::upsert_message(
      c,
      chat,
      &json!({ "id": uuid::Uuid::new_v4().to_string(), "role": "user", "content": prompt }),
    )?;
    if !answer.is_empty() {
      conversations::upsert_message(
        c,
        chat,
        &json!({ "id": uuid::Uuid::new_v4().to_string(), "role": "assistant", "content": answer,
          "timeline": [{ "kind": "text", "id": "text_0", "content": answer }] }),
      )?;
    }
    Ok(())
  })
}

/// Sends `command` and waits for its response (matched by a fresh `id`), ignoring the events that
/// arrive meanwhile. `Err` carries pi's own message when it refuses, or why nothing came back.
fn request(
  pi: &PiProcess,
  rx: &Receiver<Value>,
  mut command: Value,
) -> std::result::Result<Value, String> {
  let id = uuid::Uuid::new_v4().to_string();
  command["id"] = json!(id);
  pi.send(&command)?;
  let deadline = Instant::now() + COMMAND_TIMEOUT;
  loop {
    let left = deadline.saturating_duration_since(Instant::now());
    let record = rx.recv_timeout(left).map_err(|e| match e {
      RecvTimeoutError::Timeout => "pi did not answer in time".to_string(),
      RecvTimeoutError::Disconnected => "pi stopped unexpectedly".to_string(),
    })?;
    if record["id"] == id.as_str() {
      return if record["success"] == true {
        Ok(record)
      } else {
        Err(record["error"].as_str().unwrap_or("pi refused the command").to_string())
      };
    }
  }
}

/// Makes sure pi has a model before the prompt. A fresh pi uses its saved default; when there is
/// none the first AION model (local or remote connection) is chosen, then any model. Schema v4 has
/// no per-automation model, so this is the only selection there is.
fn ensure_model(
  pi: &PiProcess,
  rx: &Receiver<Value>,
  forced: Option<(&str, &str)>,
) -> std::result::Result<(), String> {
  if let Some((provider, id)) = forced {
    request(pi, rx, json!({ "type": "set_model", "provider": provider, "modelId": id }))?;
    return Ok(());
  }
  let state = request(pi, rx, json!({ "type": "get_state" }))?;
  if !state["data"]["model"].is_null() {
    return Ok(());
  }
  let available = request(pi, rx, json!({ "type": "get_available_models" }))?;
  let models = available["data"]["models"].as_array().cloned().unwrap_or_default();
  let is_aion = |m: &Value| {
    m["provider"].as_str().is_some_and(|p| p == "aion-local" || p.starts_with("aion-remote-"))
  };
  let pick = models.iter().find(|m| is_aion(m)).or_else(|| models.first());
  let Some(model) = pick else { return Err("no model is available".into()) };
  request(
    pi,
    rx,
    json!({ "type": "set_model", "provider": model["provider"], "modelId": model["id"] }),
  )?;
  Ok(())
}

/// How the turn ended.
#[derive(Debug, PartialEq)]
enum Turn {
  /// pi finished (`agent_settled`). `error` is set when the model request failed or was aborted.
  Settled { text: String, error: Option<String> },
  /// No `agent_settled` before the deadline.
  TimedOut,
  /// The record stream closed: pi exited.
  PiDied,
}

/// Reads records until the turn is over, collecting the assistant's text. Pure over the channel so
/// the tests can feed it made-up sequences.
///
/// A turn with tool calls has several assistant messages; their texts are joined with a blank
/// line. `stopReason` `error`/`aborted` on a message makes the turn an error (its text, if any,
/// is kept: a partial answer is still worth showing).
fn drive_turn(rx: &Receiver<Value>, deadline: Instant) -> Turn {
  let mut parts: Vec<String> = Vec::new();
  let mut error: Option<String> = None;
  loop {
    let left = deadline.saturating_duration_since(Instant::now());
    let record = match rx.recv_timeout(left) {
      Ok(r) => r,
      Err(RecvTimeoutError::Timeout) => return Turn::TimedOut,
      Err(RecvTimeoutError::Disconnected) => return Turn::PiDied,
    };
    match record["type"].as_str() {
      Some("message_end") if record["message"]["role"] == "assistant" => {
        let message = &record["message"];
        let text: String = message["content"]
          .as_array()
          .map(|blocks| {
            blocks
              .iter()
              .filter(|b| b["type"] == "text")
              .filter_map(|b| b["text"].as_str())
              .collect()
          })
          .unwrap_or_default();
        if !text.trim().is_empty() {
          parts.push(text);
        }
        match message["stopReason"].as_str() {
          Some("error") => {
            error =
              Some(message["errorMessage"].as_str().unwrap_or("the model request failed").into());
          }
          Some("aborted") => error = Some("the turn was aborted".into()),
          _ => {}
        }
      }
      Some("agent_settled") => return Turn::Settled { text: parts.join("\n\n"), error },
      _ => {}
    }
  }
}

#[cfg(test)]
mod tests {
  use std::sync::atomic::{AtomicUsize, Ordering};

  use super::*;
  use crate::automations::store::NewAutomation;
  use crate::permissions::{ChatPermissions, GrantKind};
  use crate::profiles::SkillSource;

  fn rx_of(records: Vec<Value>) -> Receiver<Value> {
    let (tx, rx) = mpsc::channel();
    for r in records {
      tx.send(r).unwrap();
    }
    rx
  }

  fn assistant(text: &str, stop: &str) -> Value {
    json!({ "type": "message_end", "message": { "role": "assistant", "stopReason": stop,
      "content": [{ "type": "text", "text": text }] } })
  }

  fn soon() -> Instant {
    Instant::now() + Duration::from_secs(5)
  }

  /// Scenario: a plain turn ends at `agent_settled` with the assistant text; user messages and
  /// unrelated events are ignored.
  #[test]
  fn a_turn_collects_the_assistant_text() {
    let rx = rx_of(vec![
      json!({ "type": "message_end", "message": { "role": "user", "content": [] } }),
      json!({ "type": "tool_execution_start" }),
      assistant("Hello", "stop"),
      json!({ "type": "agent_settled" }),
    ]);
    assert_eq!(drive_turn(&rx, soon()), Turn::Settled { text: "Hello".into(), error: None });
  }

  /// Scenario: tool use produces several assistant messages (some empty); the texts are joined.
  #[test]
  fn texts_of_a_tool_turn_are_joined() {
    let rx = rx_of(vec![
      assistant("Looking", "toolUse"),
      assistant("", "toolUse"),
      assistant("Done", "stop"),
      json!({ "type": "agent_settled" }),
    ]);
    assert_eq!(
      drive_turn(&rx, soon()),
      Turn::Settled { text: "Looking\n\nDone".into(), error: None }
    );
  }

  /// Scenario: a provider failure (`stopReason: error`) makes the turn an error with pi's message.
  #[test]
  fn a_failed_request_is_an_error() {
    let mut failed = assistant("", "error");
    failed["message"]["errorMessage"] = json!("401 invalid key");
    let rx = rx_of(vec![failed, json!({ "type": "agent_settled" })]);
    assert_eq!(
      drive_turn(&rx, soon()),
      Turn::Settled { text: String::new(), error: Some("401 invalid key".into()) }
    );
    let rx = rx_of(vec![assistant("part", "aborted"), json!({ "type": "agent_settled" })]);
    let Turn::Settled { text, error } = drive_turn(&rx, soon()) else { panic!("settled") };
    assert_eq!(text, "part");
    assert!(error.is_some());
  }

  /// Scenario: no `agent_settled` before the deadline is a timeout; a closed stream means pi died.
  #[test]
  fn silence_times_out_and_a_closed_stream_means_pi_died() {
    let (tx, rx) = mpsc::channel::<Value>();
    assert_eq!(drive_turn(&rx, Instant::now() + Duration::from_millis(50)), Turn::TimedOut);
    drop(tx);
    assert_eq!(drive_turn(&rx, soon()), Turn::PiDied);
  }

  /// Fake agents: no skills, no servers.
  struct NoSkills;
  impl SkillSource for NoSkills {
    fn active_skills(
      &self,
      _: &Path,
      _: &crate::profiles::PluginSelection,
    ) -> Result<Vec<crate::profiles::ActiveSkill>> {
      Ok(Vec::new())
    }
  }

  /// Permission store on the bench's own index, like the real `IndexStore` (which needs an app
  /// handle): the gate must see the mode the runner saved for the chat, not the default one.
  struct BenchChats(IndexState);
  impl ChatStore for BenchChats {
    fn load(&self, chat: &str) -> std::result::Result<ChatPermissions, String> {
      self.0.with(|c| permissions::store::load(c, chat)).map_err(|e| e.message)
    }
    fn add_grant(&self, _: &str, _: GrantKind) -> std::result::Result<(), String> {
      Ok(())
    }
    // The runner tests never call `apply_file`, so its records are simply dropped.
    fn record_backup(&self, _: &crate::documents::Backup) -> std::result::Result<(), String> {
      Ok(())
    }
    fn record_applied(
      &self,
      _: &crate::documents::AppliedDocument,
    ) -> std::result::Result<(), String> {
      Ok(())
    }
  }

  /// Temporary data folder with an open index; removed on drop.
  struct Bench {
    dir: PathBuf,
    index: IndexState,
    queue: ExtractQueue,
  }

  impl Bench {
    fn new() -> Self {
      static N: AtomicUsize = AtomicUsize::new(0);
      let dir = std::env::temp_dir().join(format!(
        "aion-runner-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
      ));
      let _ = std::fs::remove_dir_all(&dir);
      std::fs::create_dir_all(&dir).unwrap();
      let index = IndexState::open(&dir.join("index.db"));
      Self { dir, index, queue: ExtractQueue::default() }
    }

    /// Context with a pi that does not exist: fine for runs that end before pi is started.
    fn ctx<'a>(&'a self, emit: &'a dyn Fn(&str, Value)) -> RunContext<'a> {
      RunContext {
        index: &self.index,
        data_dir: &self.dir,
        home: &self.dir,
        bin: Path::new("/nonexistent/pi"),
        provider_env: &[],
        chats: Arc::new(BenchChats(IndexState::open(&self.dir.join("index.db")))),
        queue: &self.queue,
        extract_env: None,
        skills: &NoSkills,
        timeout: Duration::from_secs(60),
        model: None,
        emit,
        started: &|_| {},
      }
    }

    fn automation(&self, id: &str, profile: &str, mode: &str) -> AutomationRow {
      self
        .index
        .with(|c| {
          store::insert(
            c,
            id,
            &NewAutomation {
              name: "Daily".into(),
              description: String::new(),
              cron_expression: "0 9 * * *".into(),
              timezone: "Europe/Rome".into(),
              profile_slug: profile.into(),
              prompt: "say hi".into(),
              session_mode: mode.into(),
              project_id: None,
              permission_mode: "ask".into(),
              color: None,
            },
          )
        })
        .unwrap()
    }
  }

  impl Drop for Bench {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.dir);
    }
  }

  /// Scenario: the agent of the automation was deleted; the run is `skipped` with the reason, every
  /// automation of that agent is paused, and no pi is started (the binary does not exist).
  #[test]
  fn a_missing_agent_pauses_and_skips() {
    let b = Bench::new();
    let emit = |_: &str, _: Value| {};
    b.automation("a1", "ghost", "new");
    let never = |_: &AutomationRow| panic!("a skipped run does not announce its start");
    let ctx = RunContext { started: &never, ..b.ctx(&emit) };
    let run = run_with(&ctx, "a1", "scheduler", "r1").unwrap();
    assert_eq!(run.status, "skipped");
    assert_eq!(run.error_message.as_deref(), Some("profile_missing"));
    let row = b.index.with(|c| store::get(c, "a1")).unwrap().unwrap();
    assert!(!row.enabled);
    assert_eq!(row.pause_reason.as_deref(), Some("profile_missing"));
    assert!(row.next_run_at.is_none());
  }

  /// Scenario: a second firing while the automation is running is recorded as `skipped`
  /// ("already running") and does not pause anything.
  #[test]
  fn a_second_run_at_the_same_time_is_skipped() {
    let b = Bench::new();
    let emit = |_: &str, _: Value| {};
    b.automation("a2", "ghost", "new");
    let held = JobLock::acquire("a2").unwrap();
    let run = run_with(&b.ctx(&emit), "a2", "scheduler", "r2").unwrap();
    assert_eq!(
      (run.status.as_str(), run.error_message.as_deref()),
      ("skipped", Some("already running"))
    );
    assert!(b.index.with(|c| store::get(c, "a2")).unwrap().unwrap().enabled);
    drop(held);
    // The lock is released when the holder is gone.
    assert!(JobLock::acquire("a2").is_some());
  }

  /// Scenario: an unknown automation id is an error, not a run row.
  #[test]
  fn an_unknown_automation_is_an_error() {
    let b = Bench::new();
    let emit = |_: &str, _: Value| {};
    let err = run_with(&b.ctx(&emit), "nope", "manual", "r3").unwrap_err();
    assert_eq!(err.code, "not_found");
  }

  /// Scenario: with the built-in agent but no pi binary the run ends as `error` (not a crash), the
  /// chat was still created and tagged, the private run folder is gone, `next_run_at` moved for a
  /// scheduled trigger but not for a manual one, and events were emitted.
  #[test]
  fn a_run_that_cannot_start_pi_is_an_error_with_a_tagged_chat() {
    let b = Bench::new();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = seen.clone();
    let emit = move |event: &str, payload: Value| {
      sink.lock().unwrap().push(format!("{event}:{}", payload["status"].as_str().unwrap_or("")));
    };
    let before = b.automation("a4", crate::store::DEFAULT_PROFILE, "fixed");
    let run = run_with(&b.ctx(&emit), "a4", "manual", "r4").unwrap();
    assert_eq!(run.status, "error");
    assert_eq!(
      b.index.with(|c| store::get(c, "a4")).unwrap().unwrap().next_run_at,
      before.next_run_at
    );
    assert!(!layout::aion_run_dir(&b.dir, "r4").exists());
    // `fixed`: the chat was remembered and carries the scheduled-job metadata.
    let after = b.index.with(|c| store::get(c, "a4")).unwrap().unwrap();
    let chat = after.session_id.expect("fixed chat remembered");
    let summary = b.index.with(|c| conversations::get(c, &chat)).unwrap().unwrap();
    assert_eq!(summary["metadata"]["source"], "scheduled_job");
    assert_eq!(summary["metadata"]["cron_job_id"], "a4");
    let events = seen.lock().unwrap().clone();
    assert!(events.contains(&"automations://run:running".to_string()), "{events:?}");
    assert!(events.contains(&"automations://run:error".to_string()), "{events:?}");

    // A scheduled run consumes the slot: next_run_at is recomputed.
    let run = run_with(&b.ctx(&emit), "a4", "scheduler", "r5").unwrap();
    assert_eq!(run.status, "error");
    assert!(b.index.with(|c| store::get(c, "a4")).unwrap().unwrap().next_run_at.is_some());
  }

  /// Scenario: `fixed` reuses its chat while it exists and recreates it when it was deleted.
  #[test]
  fn a_fixed_chat_is_reused_or_recreated() {
    let b = Bench::new();
    let emit = |_: &str, _: Value| {};
    let a = b.automation("a5", crate::store::DEFAULT_PROFILE, "fixed");
    let first = prepare_conversation(&b.ctx(&emit), &a, None).unwrap();
    let a = b.index.with(|c| store::get(c, "a5")).unwrap().unwrap();
    assert_eq!(a.session_id.as_deref(), Some(first.as_str()));
    assert_eq!(prepare_conversation(&b.ctx(&emit), &a, None).unwrap(), first);
    b.index.with(|c| conversations::delete(c, &first)).unwrap();
    let again = prepare_conversation(&b.ctx(&emit), &a, None).unwrap();
    assert_ne!(again, first);
    assert_eq!(
      b.index.with(|c| store::get(c, "a5")).unwrap().unwrap().session_id.as_deref(),
      Some(again.as_str())
    );
    // `new` never remembers a chat.
    let n = b.automation("a6", crate::store::DEFAULT_PROFILE, "new");
    let one = prepare_conversation(&b.ctx(&emit), &n, None).unwrap();
    let two = prepare_conversation(&b.ctx(&emit), &n, None).unwrap();
    assert_ne!(one, two);
    assert!(b.index.with(|c| store::get(c, "a6")).unwrap().unwrap().session_id.is_none());
  }

  /// Runs automation `id` end to end with the real pi and a fake model that follows `script`
  /// (see `pi::tests::scripted_model_server`). Returns the run row, the request bodies the model
  /// saw and the bench. `None` when the pi binary is not downloaded (the test is then skipped).
  fn run_with_real_pi(
    id: &str,
    trigger: &str,
    script: crate::pi::tests::Script,
  ) -> Option<(RunRow, Vec<String>, Bench)> {
    let bin = crate::pi::resolve_dev_binary().ok()?;
    let b = Bench::new();
    let (seen_tx, seen) = mpsc::channel();
    let port = crate::pi::tests::scripted_model_server(seen_tx, script);
    // The model pi will find: the only one, so `ensure_model` picks it.
    std::fs::create_dir_all(layout::pi_dir(&b.dir)).unwrap();
    let models = json!({ "providers": { "fake": {
      "baseUrl": format!("http://127.0.0.1:{port}/v1"),
      "api": "openai-completions", "apiKey": "x", "models": [{ "id": "m" }],
    }}});
    std::fs::write(layout::pi_dir(&b.dir).join("models.json"), models.to_string()).unwrap();
    b.automation(id, crate::store::DEFAULT_PROFILE, "new");
    let emit = |_: &str, _: Value| {};
    let mut ctx = b.ctx(&emit);
    ctx.bin = &bin;
    ctx.model = Some(("fake", "m"));
    let run = run_with(&ctx, id, trigger, "e2e-run").unwrap();
    let bodies = std::iter::from_fn(|| seen.try_recv().ok()).collect();
    Some((run, bodies, b))
  }

  /// Scenario (real pi, fake model): a manual run succeeds, the chat holds the prompt (with the
  /// manual prefix) and the model's answer in the UI's persisted shape, the run row carries the
  /// preview, and the private run folder and the global active files are left clean.
  #[test]
  fn a_run_end_to_end_stores_the_exchange() {
    let script = Arc::new(Mutex::new(std::collections::VecDeque::new()));
    let Some((run, bodies, b)) = run_with_real_pi("e2e1", "manual", script) else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    assert_eq!(run.status, "success", "{:?}", run.error_message);
    assert_eq!(run.assistant_preview.as_deref(), Some("ok"));
    assert!(bodies.iter().any(|body| body.contains("[Manual trigger]")), "{bodies:?}");
    let chat = run.conversation_id.expect("chat of the run");
    let messages = b.index.with(|c| conversations::raw_messages(c, &chat)).unwrap();
    assert_eq!(messages.len(), 2, "{messages:?}");
    assert_eq!(messages[0]["role"], "user");
    assert!(messages[0]["content"].as_str().unwrap().starts_with("[Manual trigger]\nsay hi"));
    assert_eq!(messages[1]["role"], "assistant");
    assert_eq!(messages[1]["content"], "ok");
    assert_eq!(messages[1]["timeline"][0]["kind"], "text");
    assert!(!layout::aion_run_dir(&b.dir, "e2e-run").exists(), "run folder removed");
    // The run never touched the shared files of the chats' pi.
    assert!(!layout::active_instructions_file(&b.dir).exists());
  }

  /// Scenario (real pi, fake model): nobody attends an automation, so the agent has no `ask_user` tool,
  /// is told to decide by itself, and a model that calls the tool anyway does not block the run.
  #[test]
  fn a_run_never_asks_questions() {
    let script = Arc::new(Mutex::new(std::collections::VecDeque::from([vec![(
      "ask_user".to_string(),
      json!({ "questions": [{ "question": "Which one?" }] }),
    )]])));
    let Some((run, bodies, _b)) = run_with_real_pi("e2e3", "scheduler", script) else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    assert_eq!(run.status, "success", "{:?}", run.error_message);
    let first: Value = serde_json::from_str(&bodies[0]).unwrap();
    assert!(!first["tools"].to_string().contains("ask_user"), "{first}");
    assert!(bodies[0].contains("nobody is present and nobody can answer"), "{first}");
  }

  /// Scenario (real pi, fake model): the model calls `write` in the "ask" permission mode. Nobody
  /// can confirm, so the call is refused and the run ends as `needs_confirmation`, naming the tool;
  /// the file is not written.
  #[test]
  fn a_run_that_needs_a_confirmation_says_so() {
    let script = Arc::new(Mutex::new(std::collections::VecDeque::from([vec![(
      "write".to_string(),
      json!({ "path": "no.txt", "content": "x" }),
    )]])));
    let Some((run, _, b)) = run_with_real_pi("e2e2", "scheduler", script) else {
      eprintln!("skipped: pi binary not found");
      return;
    };
    assert_eq!(run.status, "needs_confirmation", "{:?}", run.error_message);
    assert!(run.error_message.unwrap().contains("write"));
    let chat = run.conversation_id.unwrap();
    let cwd = b.dir.join("sessions").join(&chat).join("workspace");
    assert!(!cwd.join("no.txt").exists());
  }
}
