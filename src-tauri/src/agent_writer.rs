//! Improves the instructions of an agent with the AI ("Improve with AI" in the agent editor).
//!
//! The user writes a rough draft in the editor; this module gives it to a model together with the
//! writing guide in `agent_writer_prompt.md` and returns a complete prompt for the agent.
//!
//! Each request runs its own short-lived pi (`pi --mode json --print`), NOT the process of the chats
//! (`pi.rs`): that one handles a single turn at a time and every prompt lands in the session of a chat.
//! A separate process lets the user improve a text while a chat is answering and leaves no trace: no
//! session file, no tools, no extensions, no skills. Keys and folders are the ones of every other pi.
//!
//! The draft travels on stdin and never on the command line, which any program of the computer can read.
//! Used by the UI port `agentWriter` (`ui/src/data/agent-writer.ts`). JSON mode reference:
//! `pi/bin/pi/docs/json.md`.
//!
//! `command_explainer.rs` reuses the machinery of a request (process, streaming, time limit, stop).

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::pi;
use crate::profiles::{DESCRIPTION_MAX, INSTRUCTIONS_MAX, NAME_MAX};
use crate::store::{Result, StoreError};

/// System prompt of the writer: how to turn a draft into good instructions.
const WRITER_PROMPT: &str = include_str!("agent_writer_prompt.md");

/// System prompt for the prompt of a scheduled automation (unattended run, no questions possible).
const AUTOMATION_WRITER_PROMPT: &str = include_str!("automation_writer_prompt.md");

/// Longest a request may take. Generous because a local model on a slow computer writes a few words per
/// second; the user can stop earlier from the editor.
const TIME_LIMIT: Duration = Duration::from_secs(5 * 60);

/// How long pi gets to exit by itself after closing its output, before it is killed.
const EXIT_GRACE: Duration = Duration::from_secs(3);

/// What is being written: the instructions of an agent (default) or the prompt of an automation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WriterKind {
  #[default]
  Agent,
  Automation,
}

impl WriterKind {
  /// Writing guide handed to the model as system prompt.
  fn system_prompt(self) -> &'static str {
    match self {
      WriterKind::Agent => WRITER_PROMPT,
      WriterKind::Automation => AUTOMATION_WRITER_PROMPT,
    }
  }
}

/// What the editor sends: the draft, plus name and description as context for the model.
#[derive(Debug, Clone, Deserialize)]
pub struct WriterInput {
  /// Absent in requests of the agent editor, which predates the automation dialog.
  #[serde(default)]
  pub kind: WriterKind,
  /// Model slug `provider/modelId`, as listed by the `models` port.
  pub model: String,
  pub name: String,
  pub description: String,
  pub instructions: String,
}

/// Progress sent to the editor while the model writes. The final text is the result of the command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WriterEvent {
  /// A piece of text to append to what is shown.
  Delta { text: String },
  /// pi is retrying after a temporary error: what was shown so far is void.
  Reset,
}

/// Why a request was interrupted from outside.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
  Cancelled,
  TimedOut,
}

/// One running request: the process to kill and the reason it was stopped, if it was.
pub(crate) struct Job {
  request_id: String,
  inner: Mutex<JobInner>,
}

#[derive(Default)]
struct JobInner {
  child: Option<Child>,
  stopped: Option<Stop>,
}

impl Job {
  pub(crate) fn new(request_id: &str) -> Arc<Self> {
    Arc::new(Self { request_id: request_id.to_string(), inner: Mutex::default() })
  }

  /// Interrupts the request: remembers why (the first reason wins) and kills the process. Before the
  /// process exists the reason alone is enough, since [`Job::spawn`] checks it.
  fn stop(&self, reason: Stop) {
    let mut inner = lock(&self.inner);
    inner.stopped.get_or_insert(reason);
    if let Some(child) = inner.child.as_mut() {
      let _ = child.kill();
    }
  }

  fn stopped(&self) -> Option<Stop> {
    lock(&self.inner).stopped
  }

  /// Starts the process and hands back its three streams. Holding the lock throughout means a stop can
  /// never fall between the check and the spawn and leave a process nobody kills.
  fn spawn(&self, mut cmd: Command) -> Result<(impl Write, impl Read, impl Read + use<>)> {
    let mut inner = lock(&self.inner);
    if let Some(reason) = inner.stopped {
      return Err(stop_error(reason));
    }
    let mut child = cmd.spawn().map_err(|e| failed(format!("cannot run pi: {e}")))?;
    // All three are piped by `pi::pi_environment`.
    let stdin = child.stdin.take().expect("pi stdin is piped");
    let stdout = child.stdout.take().expect("pi stdout is piped");
    let stderr = child.stderr.take().expect("pi stderr is piped");
    inner.child = Some(child);
    Ok((stdin, stdout, stderr))
  }

  /// Reaps the process once its output is closed; kills it if it lingers.
  fn reap(&self) {
    // Taken out of the lock first: a concurrent stop must not wait for the grace period.
    let Some(mut child) = lock(&self.inner).child.take() else { return };
    let deadline = Instant::now() + EXIT_GRACE;
    while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
      thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
  }
}

/// The request in progress, if any. Managed Tauri state of the editor, and wrapped by the one of
/// `command_explainer.rs`. One at a time is enough (there is one editor)
/// and keeps the number of pi processes bounded.
#[derive(Default)]
pub struct WriterState {
  current: Mutex<Option<Arc<Job>>>,
}

impl WriterState {
  /// Registers a new request, or fails with `writer_busy` when another one is running.
  pub(crate) fn begin(&self, request_id: &str) -> Result<Arc<Job>> {
    let mut current = lock(&self.current);
    if current.is_some() {
      return Err(StoreError::new("writer_busy", "another text is being written"));
    }
    let job = Job::new(request_id);
    *current = Some(job.clone());
    Ok(job)
  }

  /// Frees the slot once the request is over, however it ended.
  pub(crate) fn end(&self) {
    *lock(&self.current) = None;
  }

  /// Stops the request with this id. A request already over, or another one, is left alone: the click on
  /// "Stop" can cross the end of the writing.
  pub(crate) fn cancel(&self, request_id: &str) {
    if let Some(job) = &*lock(&self.current)
      && job.request_id == request_id
    {
      job.stop(Stop::Cancelled);
    }
  }

  /// Kills the running request. Called when the app exits, so no orphan pi is left behind.
  pub fn shutdown(&self) {
    if let Some(job) = &*lock(&self.current) {
      job.stop(Stop::Cancelled);
    }
  }
}

/// Locks a mutex ignoring poisoning: the data is a process handle and stays valid after a panic.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn failed(message: impl Into<String>) -> StoreError {
  StoreError::new("writer_failed", message)
}

pub(crate) fn invalid(message: impl Into<String>) -> StoreError {
  StoreError::new("writer_invalid", message)
}

fn stop_error(reason: Stop) -> StoreError {
  match reason {
    Stop::Cancelled => StoreError::new("writer_cancelled", "stopped by the user"),
    Stop::TimedOut => StoreError::new("writer_timeout", "the model took too long"),
  }
}

/// Splits a model slug at the FIRST slash: model ids may contain slashes and colons themselves
/// (`openrouter/meta/llama-3:free`). A leading dash is refused so that a value can never be read by pi as
/// one of its options.
fn split_model(slug: &str) -> Result<(&str, &str)> {
  match slug.split_once('/') {
    Some((provider, id))
      if !provider.is_empty()
        && !id.is_empty()
        && !provider.starts_with('-')
        && !id.starts_with('-') =>
    {
      Ok((provider, id))
    }
    _ => Err(invalid(format!("invalid model {slug:?}"))),
  }
}

/// Checks the input and builds the message for the model: the fields in named sections, so the model can
/// tell the draft from its context. Empty context fields are left out.
fn user_message(input: &WriterInput) -> Result<String> {
  if input.instructions.trim().is_empty() {
    return Err(invalid("there is no text to improve"));
  }
  let mut message = String::new();
  // Same sections for both kinds, with the limits of the thing being written.
  let fields: Vec<(&str, &String, usize)> = match input.kind {
    WriterKind::Agent => vec![
      ("agent_name", &input.name, NAME_MAX),
      ("agent_description", &input.description, DESCRIPTION_MAX),
      ("draft", &input.instructions, INSTRUCTIONS_MAX),
    ],
    WriterKind::Automation => vec![
      ("automation_name", &input.name, crate::automations::store::NAME_MAX),
      ("draft", &input.instructions, crate::automations::store::PROMPT_MAX),
    ],
  };
  for (tag, text, max) in fields {
    if text.chars().count() > max {
      return Err(invalid(format!("{tag} over {max} characters")));
    }
    if !text.trim().is_empty() {
      message.push_str(&format!("<{tag}>\n{}\n</{tag}>\n\n", text.trim()));
    }
  }
  Ok(message)
}

/// Builds the one-shot pi command: one answer of the chosen model, printed as JSON lines, with everything
/// that is not needed to write a text switched off. `thinking` is a level of pi's `--thinking`, which pi
/// ignores for models without reasoning.
pub(crate) fn one_shot_command(
  bin: &Path,
  data_dir: &Path,
  provider_env: &[(String, String)],
  model: &str,
  thinking: &str,
  system_prompt: &str,
) -> Result<Command> {
  let (provider, id) = split_model(model)?;
  let mut cmd = Command::new(bin);
  pi::pi_environment(&mut cmd, data_dir, provider_env)?;
  cmd
    // `pi_environment` already sets this; repeated here so the rule "every pi spawn is offline" (CLAUDE.md,
    // `scripts/check_project_constraints.py`) is visible, and holds, in the file that spawns this pi.
    .env("PI_OFFLINE", "1")
    .args(["--mode", "json", "--print", "--no-session"])
    .args(["--no-tools", "--no-extensions", "--no-mcp", "--no-skills"])
    .args(["--no-prompt-templates", "--no-context-files", "--no-approve"])
    // Provider and id apart: pi then looks only among that provider's models and takes the exact id first.
    .args(["--provider", provider, "--model", id])
    .args(["--thinking", thinking, "--system-prompt", system_prompt]);
  // No console window on Windows: `pi::pi_environment` already did `exec_path::prepare_child`.
  Ok(cmd)
}

/// The command of a rewrite. A short reflection is enough for it.
fn writer_command(
  bin: &Path,
  data_dir: &Path,
  provider_env: &[(String, String)],
  model: &str,
  kind: WriterKind,
) -> Result<Command> {
  one_shot_command(bin, data_dir, provider_env, model, "low", kind.system_prompt())
}

/// Reads a finished assistant message: the text it holds, or why it cannot be used.
fn final_text(message: &Value) -> Result<String> {
  match message["stopReason"].as_str() {
    Some("error" | "aborted") => {
      return Err(failed(message["errorMessage"].as_str().unwrap_or("the model failed")));
    }
    // A prompt cut in the middle would silently lose its last rules, so it is not accepted.
    Some("length") => return Err(failed("the text was cut at the model's output limit")),
    _ => {}
  }
  let blocks = message["content"].as_array().map(Vec::as_slice).unwrap_or_default();
  // Only text blocks: the reasoning of the model is not part of the instructions.
  let text: String =
    blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect();
  let text = strip_fence(text.trim());
  if text.is_empty() { Err(failed("the model returned no text")) } else { Ok(text.to_string()) }
}

/// Removes a code fence wrapped around the whole text, which some models add although told not to. Fences
/// inside the text stay.
fn strip_fence(text: &str) -> &str {
  let Some(inner) = text.strip_prefix("```").and_then(|t| t.strip_suffix("```")) else {
    return text;
  };
  // More fences inside: the first and the last belong to two different blocks of the text.
  if inner.contains("```") {
    return text;
  }
  // The rest of the first line is the language of the fence ("markdown").
  inner.split_once('\n').map_or(text, |(_, body)| body.trim())
}

/// Runs one request from start to end. Blocking: call it outside the async executor.
///
/// `on_event` receives the text while it is written. The returned text is the authoritative one (from
/// `message_end`), or the error says why there is none.
pub(crate) fn run(
  job: &Arc<Job>,
  cmd: Command,
  message: &str,
  limit: Duration,
  on_event: &dyn Fn(WriterEvent),
) -> Result<String> {
  let (mut stdin, stdout, stderr) = job.spawn(cmd)?;

  // Watchdog, started before anything that can block: dropping `done` at the end of this function ends it.
  let (done, finished) = mpsc::channel::<()>();
  let watched = job.clone();
  thread::spawn(move || {
    if finished.recv_timeout(limit) == Err(mpsc::RecvTimeoutError::Timeout) {
      watched.stop(Stop::TimedOut);
    }
  });
  // stderr carries diagnostics only; the last line explains a start failure. Read on its own thread so a
  // full pipe never blocks pi.
  let diagnostics = thread::spawn(move || {
    let mut last = String::new();
    for line in BufReader::new(stderr).split(b'\n').map_while(std::io::Result::ok) {
      let line = String::from_utf8_lossy(&line).trim().to_string();
      if !line.is_empty() {
        // The raw line stays in `last` (it explains a failure to the user); the log gets a masked copy
        // because this pi works on the user's instructions text and provider errors may echo it.
        log::warn!("pi (one-shot request) stderr: {}", crate::log_redact::redact_line(&line));
        last = line;
      }
    }
    last
  });

  // A write error means pi is already gone: the reason is in its output, read below. Closing stdin tells
  // pi that the message is complete.
  let _ = stdin.write_all(message.as_bytes());
  drop(stdin);

  let mut outcome: Option<Result<String>> = None;
  let mut reader = BufReader::new(stdout);
  let mut buf = Vec::new();
  while matches!(reader.read_until(b'\n', &mut buf), Ok(n) if n > 0) {
    let record = pi::decode_record(&buf)
      .ok()
      .flatten()
      .and_then(|text| serde_json::from_str::<Value>(text).ok())
      .unwrap_or_default();
    match record["type"].as_str() {
      Some("message_update") => {
        let update = &record["assistantMessageEvent"];
        if update["type"] == "text_delta"
          && let Some(text) = update["delta"].as_str()
        {
          on_event(WriterEvent::Delta { text: text.to_string() });
        }
      }
      // The last assistant message wins: after a retry it replaces the failed one.
      Some("message_end") if record["message"]["role"] == "assistant" => {
        outcome = Some(final_text(&record["message"]));
      }
      Some("auto_retry_start") => on_event(WriterEvent::Reset),
      _ => {}
    }
    buf.clear();
  }
  job.reap();
  drop(done);

  match (job.stopped(), outcome) {
    (Some(Stop::Cancelled), _) => Err(stop_error(Stop::Cancelled)),
    // A complete text is good even if the time ran out while pi was closing.
    (_, Some(Ok(text))) => Ok(text),
    (Some(reason), _) => Err(stop_error(reason)),
    (None, Some(Err(err))) => Err(err),
    (None, None) => {
      let reason = diagnostics.join().unwrap_or_default();
      Err(failed(if reason.is_empty() { "pi gave no answer".to_string() } else { reason }))
    }
  }
}

/// Rewrites the draft of an agent's instructions with the chosen model and returns the new text.
///
/// `request_id` is chosen by the UI and lets [`agent_improve_cancel`] stop this very request. While the
/// model writes, the pieces go to `on_event`. Nothing is saved: the editor decides what to do with the
/// text. Errors: `writer_invalid`, `writer_busy`, `writer_cancelled`, `writer_timeout`, `writer_failed`.
#[tauri::command]
pub async fn agent_improve_instructions(
  app: AppHandle,
  state: State<'_, WriterState>,
  request_id: String,
  input: WriterInput,
  on_event: Channel<WriterEvent>,
) -> Result<String> {
  // Invalid input is refused before taking the slot or reading the keychain.
  let message = user_message(&input)?;
  split_model(&input.model)?;
  let job = state.begin(&request_id)?;
  // Keychain, process and pipes all block: keep them off the async executor.
  let outcome = tauri::async_runtime::spawn_blocking(move || {
    let bin = pi::resolve_binary(&app).map_err(failed)?;
    let data_dir = app.path().app_data_dir().map_err(|e| failed(e.to_string()))?;
    let cmd = writer_command(&bin, &data_dir, &pi::provider_env(&app), &input.model, input.kind)?;
    // A send fails only when the window is gone; the request then ends by itself or at app exit.
    run(&job, cmd, &message, TIME_LIMIT, &|event| {
      let _ = on_event.send(event);
    })
  })
  .await;
  state.end();
  outcome.unwrap_or_else(|e| Err(failed(e.to_string())))
}

/// Stops the request `request_id`; does nothing when it is already over. Called by the "Stop" button and
/// when the editor closes.
#[tauri::command]
pub async fn agent_improve_cancel(state: State<'_, WriterState>, request_id: String) -> Result<()> {
  state.cancel(&request_id);
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::layout;
  use std::path::PathBuf;

  fn input(instructions: &str) -> WriterInput {
    WriterInput {
      kind: WriterKind::Agent,
      model: "fake/m".into(),
      name: "Mail helper".into(),
      description: "Writes emails".into(),
      instructions: instructions.into(),
    }
  }

  /// Scenario: the slug is split at the first slash only, so ids with slashes and colons stay whole;
  /// incomplete slugs and values that pi would read as options are refused.
  #[test]
  fn model_slug_is_split_at_the_first_slash() {
    assert_eq!(
      split_model("openrouter/meta/llama:free").unwrap(),
      ("openrouter", "meta/llama:free")
    );
    for bad in ["", "m", "/m", "fake/", "--mode/m", "fake/--print"] {
      assert_eq!(split_model(bad).unwrap_err().code, "writer_invalid", "{bad}");
    }
  }

  /// Scenario: the message holds the three fields in their sections; empty context is left out.
  #[test]
  fn message_puts_each_field_in_its_section() {
    let full = user_message(&input("  be kind ")).unwrap();
    assert!(full.contains("<agent_name>\nMail helper\n</agent_name>"));
    assert!(full.contains("<agent_description>\nWrites emails\n</agent_description>"));
    assert!(full.contains("<draft>\nbe kind\n</draft>"));
    let bare = WriterInput { name: " ".into(), description: String::new(), ..input("be kind") };
    assert!(!user_message(&bare).unwrap().contains("<agent_"));
  }

  /// Scenario: an automation draft uses its own sections and the limits of automations.
  #[test]
  fn automation_message_uses_automation_sections() {
    let auto = WriterInput { kind: WriterKind::Automation, ..input("check the inbox") };
    let msg = user_message(&auto).unwrap();
    assert!(msg.contains("<automation_name>\nMail helper\n</automation_name>"));
    assert!(!msg.contains("agent_description"));
    let long =
      WriterInput { instructions: "a".repeat(crate::automations::store::PROMPT_MAX + 1), ..auto };
    assert_eq!(user_message(&long).unwrap_err().code, "writer_invalid");
  }

  /// Scenario: an empty draft and one over the limit of the instructions are refused before pi starts.
  #[test]
  fn empty_and_oversized_drafts_are_refused() {
    assert_eq!(user_message(&input(" \n")).unwrap_err().code, "writer_invalid");
    assert!(user_message(&input(&"à".repeat(INSTRUCTIONS_MAX))).is_ok());
    let long = "à".repeat(INSTRUCTIONS_MAX + 1);
    assert_eq!(user_message(&input(&long)).unwrap_err().code, "writer_invalid");
  }

  /// Scenario: a fence around the whole text is removed; fences that belong to the text stay.
  #[test]
  fn only_a_wrapping_fence_is_removed() {
    assert_eq!(strip_fence("```markdown\nYou help.\n```"), "You help.");
    assert_eq!(strip_fence("```\nYou help.\n```"), "You help.");
    assert_eq!(strip_fence("You help."), "You help.");
    let two = "```\na\n```\ntext\n```\nb\n```";
    assert_eq!(strip_fence(two), two);
  }

  /// Scenario: reasoning is ignored; a failed, cut or empty answer is an error and never a text.
  #[test]
  fn final_text_accepts_only_complete_answers() {
    let message = |stop: &str, content: Value| serde_json::json!({ "role": "assistant", "stopReason": stop, "content": content, "errorMessage": "no credit" });
    let text = serde_json::json!([{ "type": "thinking", "thinking": "hmm" }, { "type": "text", "text": "You help." }]);
    assert_eq!(final_text(&message("stop", text.clone())).unwrap(), "You help.");
    assert_eq!(final_text(&message("error", text.clone())).unwrap_err().message, "no credit");
    assert_eq!(final_text(&message("length", text)).unwrap_err().code, "writer_failed");
    assert_eq!(
      final_text(&message("stop", serde_json::json!([]))).unwrap_err().code,
      "writer_failed"
    );
  }

  /// Scenario: one request at a time; a cancel for another id is ignored; the slot is free again after the end.
  #[test]
  fn state_runs_one_request_at_a_time() {
    let state = WriterState::default();
    let job = state.begin("a").unwrap();
    assert_eq!(state.begin("b").err().unwrap().code, "writer_busy");
    state.cancel("b");
    assert_eq!(job.stopped(), None);
    state.cancel("a");
    assert_eq!(job.stopped(), Some(Stop::Cancelled));
    state.end();
    assert!(state.begin("b").is_ok());
  }

  /// Scenario: a request cancelled before its process exists never starts it.
  #[test]
  fn cancelled_job_does_not_spawn() {
    let job = Job::new("a");
    job.stop(Stop::Cancelled);
    let cmd = Command::new("/does/not/exist");
    assert_eq!(job.spawn(cmd).err().unwrap().code, "writer_cancelled");
  }

  // --- end-to-end with the real pi binary -------------------------------------------------------

  /// A data folder of its own, with pi's `models.json` pointing the provider `fake` at `port`. Deleted on drop.
  struct Sandbox(PathBuf);

  impl Sandbox {
    fn new(name: &str, port: u16) -> Self {
      let dir = std::env::temp_dir().join(format!("aion-writer-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      std::fs::create_dir_all(layout::pi_dir(&dir)).unwrap();
      let ids = ["m", "llama3:8b", "llama3:8b-long", "org/mod:high", "org/mod"];
      let models: Vec<Value> = ids.iter().map(|id| serde_json::json!({ "id": id })).collect();
      let doc = serde_json::json!({ "providers": { "fake": {
        "baseUrl": format!("http://127.0.0.1:{port}/v1"),
        "api": "openai-completions", "apiKey": "x", "models": models,
      }}});
      std::fs::write(layout::pi_dir(&dir).join("models.json"), doc.to_string()).unwrap();
      Self(dir)
    }
  }

  impl Drop for Sandbox {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  /// Server that answers every request with `head` and then, when `hang`, keeps the connection open.
  fn raw_server(head: &'static str, hang: bool) -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
      let mut open = Vec::new();
      for stream in listener.incoming().map_while(std::io::Result::ok) {
        let mut stream = stream;
        // One read is enough: what the request says does not matter here.
        let _ = stream.read(&mut [0; 65536]);
        let _ = stream.write_all(head.as_bytes());
        if hang {
          open.push(stream);
        }
      }
    });
    port
  }

  /// Start of a streamed answer: one word, then nothing.
  const FIRST_WORD: &str = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\ndata: {\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"You\"},\"finish_reason\":null}]}\n\n";

  /// pi's binary, or `None` (test skipped) when it is not downloaded.
  fn pi_bin() -> Option<PathBuf> {
    pi::resolve_dev_binary().map_err(|_| eprintln!("skipped: pi binary not found")).ok()
  }

  /// Scenario: the draft, its context and the writing guide reach exactly the chosen model, with no tools;
  /// the answer comes back both as events and as the result. The draft never shows on the command line, and
  /// the run leaves no session file and no pi settings behind. Guards the contract across pi upgrades.
  #[test]
  fn draft_is_rewritten_without_leaving_traces() {
    let Some(bin) = pi_bin() else { return };
    let (seen_tx, seen) = mpsc::channel();
    let sandbox = Sandbox::new("ok", pi::tests::fake_model_server(seen_tx));
    for id in ["m", "llama3:8b", "org/mod:high"] {
      let cmd =
        writer_command(&bin, &sandbox.0, &[], &format!("fake/{id}"), WriterKind::Agent).unwrap();
      assert!(!cmd.get_args().any(|a| a.to_string_lossy().contains("DRAFT-MARKER")));
      let events = Mutex::new(Vec::new());
      let message = user_message(&input("/DRAFT-MARKER be kind")).unwrap();
      let text =
        run(&Job::new("a"), cmd, &message, Duration::from_secs(30), &|e| lock(&events).push(e));
      assert_eq!(text.unwrap(), "ok");
      assert_eq!(*lock(&events), [WriterEvent::Delta { text: "ok".into() }]);

      let body: Value =
        serde_json::from_str(&seen.recv_timeout(Duration::from_secs(1)).unwrap()).unwrap();
      assert_eq!(body["model"], id);
      assert!(body.get("tools").is_none(), "no tool is declared");
      let messages = body["messages"].to_string();
      assert!(messages.contains("DRAFT-MARKER") && messages.contains("Mail helper"));
      assert!(messages.contains("standing instructions of an AI agent"));
    }
    let staging = std::fs::read_dir(layout::staging_dir(&sandbox.0)).unwrap();
    assert_eq!(staging.count(), 0, "no session file");
    assert!(!layout::pi_dir(&sandbox.0).join("settings.json").exists(), "the default model stays");
  }

  /// Scenario: the provider refuses the request (wrong key, no credit): its message becomes the error.
  #[test]
  fn provider_error_is_reported() {
    let Some(bin) = pi_bin() else { return };
    let head = "HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 34\r\nconnection: close\r\n\r\n{\"error\":{\"message\":\"bad api key\"}}";
    let sandbox = Sandbox::new("error", raw_server(head, false));
    let cmd = writer_command(&bin, &sandbox.0, &[], "fake/m", WriterKind::Agent).unwrap();
    let err = run(&Job::new("a"), cmd, "x", Duration::from_secs(30), &|_| {}).unwrap_err();
    assert_eq!(err.code, "writer_failed");
    assert!(err.message.contains("401"), "{}", err.message);
  }

  /// Scenario: the user stops while the model is writing: the process dies at once and no partial text
  /// is returned.
  #[test]
  fn cancel_kills_a_running_request() {
    let Some(bin) = pi_bin() else { return };
    let sandbox = Sandbox::new("cancel", raw_server(FIRST_WORD, true));
    let cmd = writer_command(&bin, &sandbox.0, &[], "fake/m", WriterKind::Agent).unwrap();
    let job = Job::new("a");
    let started = Instant::now();
    let err = run(&job, cmd, "x", Duration::from_secs(60), &|_| job.stop(Stop::Cancelled));
    assert_eq!(err.unwrap_err().code, "writer_cancelled");
    assert!(started.elapsed() < Duration::from_secs(20));
    assert!(lock(&job.inner).child.is_none(), "the process was reaped");
  }

  /// Scenario: a model that stops answering does not block the editor forever.
  #[test]
  fn silent_model_times_out() {
    let Some(bin) = pi_bin() else { return };
    let sandbox = Sandbox::new("timeout", raw_server(FIRST_WORD, true));
    let cmd = writer_command(&bin, &sandbox.0, &[], "fake/m", WriterKind::Agent).unwrap();
    let err = run(&Job::new("a"), cmd, "x", Duration::from_secs(3), &|_| {}).unwrap_err();
    assert_eq!(err.code, "writer_timeout");
  }
}
