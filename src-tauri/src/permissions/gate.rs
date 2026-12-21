//! Private channel between the `aion-permissions` extension inside pi and [`super::decide`].
//!
//! Role: pi asks here before every tool call. Like the MCP channel (`mcp_bridge.rs`, which explains
//! the transport), a request is an RPC `input` question titled `aion-permissions:<nonce>` that the
//! shell answers itself and never shows. The nonce is random per pi process, so nothing the agent
//! runs can forge a request.
//!
//! The extension holds no rule: it asks, shows the card when told to, and reports the user's answer.
//! Everything that could be abused stays on this side:
//!
//! * which chat is running, its folders and its agent ([`Gate::activate`], before every prompt);
//! * the question waiting for an answer: the extension returns an id and a choice, and the grant is
//!   built from the request kept HERE, so it cannot invent one.
//!
//! Requests (`op`): `hello` (the extension is loaded), `authorize`, `answer`, `output`; see
//! [`Gate::handle`]. Every unexpected situation ends in a refusal.
//!
//! Used by: `pi.rs` (one [`Gate`] per pi process), `profiles.rs` (`profile_activate`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::paths::Places;
use super::{Ask, ChatPermissions, Choice, Context, Decision, GrantKind, Request, decide};
use crate::layout;
use crate::mcp_bridge::{Writer, channel_request, serve};
use crate::profiles::ServerRef;
use crate::store::{IndexState, Result, StoreError};

/// Title prefix of a request on the channel.
pub const CHANNEL_PREFIX: &str = "aion-permissions:";
/// Environment variable through which the extension receives the nonce of this pi process.
pub const NONCE_ENV: &str = "AION_PERMISSIONS_NONCE";
/// Event telling the composer that the permissions of a chat changed. Payload: the chat id.
pub const CHANGED_EVENT: &str = "permissions://changed";

/// How long a prompt waits for the extension to report itself. pi loads extensions in well under a
/// second; the margin covers a slow disk right after the app starts.
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
/// Questions kept at once. The extension asks one at a time, so this is only a safety limit.
const MAX_ASKS: usize = 64;
/// Output files remembered at once; the oldest are forgotten first.
const MAX_OUTPUTS: usize = 500;
/// Refused confirmations remembered per non-interactive gate (a run only needs to know there was one).
const MAX_DENIED_ASKS: usize = 20;

/// A tool call a non-interactive gate refused because it would have needed the user's
/// confirmation. The automation runner turns a non-empty list into the run state
/// `needs_confirmation` and shows these in the run's message.
#[derive(Debug, Clone, PartialEq)]
pub struct DeniedAsk {
  pub tool: String,
  /// The question the user would have seen (what, where, why it is risky).
  pub details: Value,
}

/// Where the permissions of a chat are kept. A trait so the gate can be tested without Tauri.
pub trait ChatStore: Send + Sync {
  fn load(&self, chat: &str) -> std::result::Result<ChatPermissions, String>;
  fn add_grant(&self, chat: &str, kind: GrantKind) -> std::result::Result<(), String>;
}

/// The real store: the conversation index of the app.
///
/// The index is looked up at every use because pi starts before it is opened (`lib.rs`).
pub struct IndexStore(pub AppHandle);

impl IndexStore {
  fn with<R>(
    &self,
    f: impl FnOnce(&rusqlite::Connection) -> Result<R>,
  ) -> std::result::Result<R, String> {
    let index = self.0.try_state::<IndexState>().ok_or("the index is not open yet")?;
    index.with(f).map_err(|e| e.message)
  }
}

impl ChatStore for IndexStore {
  fn load(&self, chat: &str) -> std::result::Result<ChatPermissions, String> {
    self.with(|c| super::store::load(c, chat))
  }

  fn add_grant(&self, chat: &str, kind: GrantKind) -> std::result::Result<(), String> {
    self.with(|c| super::store::add_grant(c, chat, kind))?;
    // The menu in the composer may be open on this chat.
    let _ = self.0.emit(CHANGED_EVENT, chat);
    Ok(())
  }
}

/// The folders of a chat, as the rules see them. `session_dir` is its folder below `sessions/`;
/// `project_root` is the project folder of a project chat, which then IS the workspace (read
/// freely, written in Auto, asked in Ask) with its `.aion/` protected from writes; `skills` are
/// the folders of the skills its agent uses.
pub fn chat_places(
  data: &Path,
  home: &Path,
  session_dir: &str,
  project_root: Option<&Path>,
  skills: Vec<PathBuf>,
) -> Result<Places> {
  let mut readable = vec![layout::uploads_dir(data, session_dir)?];
  readable.extend(skills);
  let Some(root) = project_root else {
    return Ok(Places::new(home, data, &layout::workspace_dir(data, session_dir)?, &readable));
  };
  let mut places = Places::new(home, data, root, &readable);
  places.protected_writes =
    vec![super::paths::canonical(&root.join(crate::projects::disk::META_DIR)).path];
  Ok(places)
}

/// The part of `active-plugins.json` needed here (written by `profiles::activate_with`).
#[derive(Default, Deserialize)]
#[serde(default)]
struct ActiveFile {
  skills: Vec<ActiveSkill>,
  servers: Vec<ServerRef>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActiveSkill {
  file_path: PathBuf,
}

/// The chat whose turn is running.
#[derive(Clone)]
struct Active {
  chat: String,
  places: Places,
  servers: Vec<ServerRef>,
}

/// A question on screen.
struct Pending {
  chat: String,
  request: Request,
  ask: Ask,
}

#[derive(Default)]
struct State {
  /// The extension of this pi process reported itself.
  ready: bool,
  active: Option<Active>,
  pending: HashMap<String, Pending>,
  /// Files where pi saved outputs too long for the model, with the workspace they belong to.
  outputs: Vec<(PathBuf, PathBuf)>,
}

/// One pi process's end of the channel.
pub struct Gate {
  nonce: String,
  data: PathBuf,
  home: PathBuf,
  /// Variables holding provider keys: the extension removes them from what `bash` inherits.
  hidden_env: Vec<String>,
  write: Writer,
  chats: Arc<dyn ChatStore>,
  state: Mutex<State>,
  /// Wakes [`Gate::wait_ready`].
  said_hello: Condvar,
  /// File with the active agent's skills and servers (see [`Gate::activate`]).
  plugins_file: PathBuf,
  /// False for an automation run: nobody is there to answer, so a question becomes a refusal.
  interactive: bool,
  /// Questions refused while `interactive` is false.
  denied_asks: Mutex<Vec<DeniedAsk>>,
}

fn deny(reason: impl Into<String>) -> Value {
  json!({ "ok": true, "decision": "deny", "reason": reason.into() })
}

fn allow(path: Option<String>) -> Value {
  json!({ "ok": true, "decision": "allow", "path": path })
}

impl Gate {
  /// Creates the gate of one pi process. `write` sends a record to its stdin.
  pub fn new(
    nonce: String,
    data: PathBuf,
    home: PathBuf,
    hidden_env: Vec<String>,
    write: Writer,
    chats: Arc<dyn ChatStore>,
  ) -> Self {
    let (state, said_hello) = (Mutex::default(), Condvar::new());
    let plugins_file = layout::active_plugins_file(&data);
    Gate {
      nonce,
      data,
      home,
      hidden_env,
      write,
      chats,
      state,
      said_hello,
      plugins_file,
      interactive: true,
      denied_asks: Mutex::default(),
    }
  }

  /// Configures this gate for one automation run: plugin choices come from the run's own file and,
  /// when `interactive` is false, every `Decision::Ask` is refused and recorded (see
  /// [`Gate::take_denied_asks`]) instead of opening a card nobody would answer.
  pub fn for_run(mut self, plugins_file: PathBuf, interactive: bool) -> Self {
    self.plugins_file = plugins_file;
    self.interactive = interactive;
    self
  }

  /// Hands over (and forgets) the confirmations refused so far. Empty for an interactive gate.
  pub fn take_denied_asks(&self) -> Vec<DeniedAsk> {
    self.denied_asks.lock().map(|mut d| std::mem::take(&mut *d)).unwrap_or_default()
  }

  /// Takes the record if it is a request of this channel and serves it on its own thread.
  /// Returns true when the record must **not** be forwarded to the WebView.
  pub fn intercept(self: &Arc<Self>, record: &Value) -> bool {
    let Some((id, text)) = channel_request(record, CHANNEL_PREFIX, &self.nonce) else {
      return false;
    };
    let this = self.clone();
    serve(self.write.clone(), id, text, move |req| this.handle(req));
    true
  }

  /// Makes `chat` the one whose tool calls are judged from now on. Called before every prompt, after
  /// the agent was activated: skills and servers are read from what pi itself will read.
  ///
  /// `session_dir` is the chat's folder below `sessions/`; `project_root` the project folder of a
  /// project chat (its working folder, see [`chat_places`]).
  pub fn activate(&self, chat: &str, session_dir: &str, project_root: Option<&Path>) -> Result<()> {
    let text = std::fs::read_to_string(&self.plugins_file)?;
    let file: ActiveFile = serde_json::from_str(&text)?;
    let skills =
      file.skills.iter().filter_map(|s| s.file_path.parent().map(Path::to_path_buf)).collect();
    let places = chat_places(&self.data, &self.home, session_dir, project_root, skills)?;
    let active = Active { chat: chat.into(), places, servers: file.servers };
    let mut state = self.lock()?;
    // A question of an earlier turn can no longer be answered.
    state.pending.clear();
    state.active = Some(active);
    Ok(())
  }

  /// Blocks until the extension has reported itself. An error means pi runs WITHOUT the gate (the
  /// extension failed to load), so the prompt must not be sent.
  pub fn wait_ready(&self) -> Result<()> {
    self.wait_ready_for(HELLO_TIMEOUT)
  }

  fn wait_ready_for(&self, timeout: Duration) -> Result<()> {
    let waited = self.said_hello.wait_timeout_while(self.lock()?, timeout, |s| !s.ready);
    match waited {
      Ok((state, _)) if state.ready => Ok(()),
      _ => {
        Err(StoreError::new("permissions_unavailable", "the permission check did not start in pi"))
      }
    }
  }

  fn lock(&self) -> Result<std::sync::MutexGuard<'_, State>> {
    self.state.lock().map_err(|_| StoreError::new("internal", "permission state lock poisoned"))
  }

  /// Serves one request.
  ///
  /// * `hello {}` -> `hide`: names of the variables `bash` must not inherit.
  /// * `authorize {tool, input, readOnly, cwd, show}` -> `decision`: `allow` (with the `path` to use
  ///   instead of the model's), `deny` (with a `reason`) or `ask` (with `askId` and `details`). An
  ///   answer can only be given when `show` was true: the extension first asks without it, and again
  ///   with it once its turn to show a card has come.
  /// * `answer {askId, choice}` -> `allow` or `deny`, saving the grant of a "in this chat" choice.
  /// * `output {path}`: pi saved a long output there and told the model to read it.
  fn handle(&self, req: &Value) -> Value {
    let result = match req["op"].as_str().unwrap_or_default() {
      "hello" => self.hello(),
      "authorize" => self.authorize(req),
      "answer" => self.answer(req),
      "output" => self.output(req),
      other => Err(StoreError::new("invalid_input", format!("unknown op {other:?}"))),
    };
    // The extension refuses the call on `ok: false`.
    result.unwrap_or_else(|e| json!({ "ok": false, "error": e.message }))
  }

  fn hello(&self) -> Result<Value> {
    self.lock()?.ready = true;
    self.said_hello.notify_all();
    Ok(json!({ "ok": true, "hide": self.hidden_env }))
  }

  /// The running chat, with the output files it may read.
  fn active(&self) -> Result<Option<Active>> {
    let state = self.lock()?;
    Ok(state.active.clone().map(|mut a| {
      let own = state.outputs.iter().filter(|(workspace, _)| *workspace == a.places.workspace);
      a.places.outputs = own.map(|(_, file)| file.clone()).collect();
      a
    }))
  }

  /// Judges `request` with what is saved right now: a mode changed or a grant given during the turn
  /// counts from the next call.
  fn judge(&self, active: &Active, request: &Request) -> Result<Decision> {
    let perms = self.chats.load(&active.chat).map_err(|e| StoreError::new("internal", e))?;
    let ctx = Context { places: active.places.clone(), servers: active.servers.clone() };
    Ok(decide(&ctx, &perms, request))
  }

  fn authorize(&self, req: &Value) -> Result<Value> {
    let Some(active) = self.active()? else { return Ok(deny("no chat is active")) };
    // The folders judged are the active chat's: pi must really be working there.
    let cwd = req["cwd"].as_str().unwrap_or_default();
    if super::paths::canonical(Path::new(cwd)).path != active.places.workspace {
      return Ok(deny("this conversation is not the active one"));
    }
    let Some(tool) = req["tool"].as_str() else { return Ok(deny("the tool has no name")) };
    let request = Request {
      tool: tool.to_string(),
      input: req["input"].clone(),
      read_only: req["readOnly"] == true,
    };
    Ok(match self.judge(&active, &request)? {
      Decision::Allow { path } => allow(path),
      Decision::Deny(reason) => deny(reason),
      // Unattended run: no card can be answered. Refuse, and remember what was refused so the run
      // ends as `needs_confirmation` and the user can continue the chat by hand. Never creates a
      // `Pending`, so nothing can be approved later by mistake.
      Decision::Ask(ask) if !self.interactive => {
        let details = serde_json::to_value(&ask.details)?;
        if let Ok(mut denied) = self.denied_asks.lock() {
          let entry = DeniedAsk { tool: request.tool.clone(), details };
          // The extension asks twice per call (`show` false, then true): keep one entry per question.
          if denied.len() < MAX_DENIED_ASKS && !denied.contains(&entry) {
            denied.push(entry);
          }
        }
        deny(
          "needs confirmation: this action asks the user, and nobody is present during an automation run",
        )
      }
      Decision::Ask(_) if req["show"] != true => json!({ "ok": true, "decision": "ask" }),
      Decision::Ask(ask) => {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let details = serde_json::to_value(&ask.details)?;
        let mut state = self.lock()?;
        if state.pending.len() >= MAX_ASKS {
          return Ok(deny("too many questions are waiting"));
        }
        state.pending.insert(id.clone(), Pending { chat: active.chat, request, ask: *ask });
        json!({ "ok": true, "decision": "ask", "askId": id, "details": details })
      }
    })
  }

  fn answer(&self, req: &Value) -> Result<Value> {
    let pending = self.lock()?.pending.remove(req["askId"].as_str().unwrap_or_default());
    let (Some(pending), Some(active)) = (pending, self.active()?) else {
      return Ok(deny("the question is no longer open"));
    };
    let choice = serde_json::from_value::<Choice>(req["choice"].clone()).unwrap_or(Choice::Deny);
    if choice == Choice::Deny || !pending.ask.details.options.contains(&choice) {
      return Ok(deny("the user did not allow this action"));
    }
    if pending.chat != active.chat {
      return Ok(deny("this conversation is not the active one"));
    }
    // Minutes may have passed: a link changed meanwhile would lead the approved name to another
    // file. Judging again must give the same question (or no question any more).
    match self.judge(&active, &pending.request)? {
      Decision::Allow { path } => return Ok(allow(path)),
      Decision::Ask(now) if now.details == pending.ask.details => {}
      _ => return Ok(deny("the file changed while the question was open: try again")),
    }
    if let Some((_, kind)) = pending.ask.grants.into_iter().find(|(c, _)| *c == choice)
      && let Err(e) = self.chats.add_grant(&active.chat, kind)
    {
      // The user said yes: this call goes on, and the next one will ask again.
      log::error!("cannot save a permission of chat {}: {e}", active.chat);
    }
    Ok(allow(pending.ask.rewrite))
  }

  /// Remembers one output file of the running chat. Only files pi itself names (`pi-...` in the
  /// temporary folder) are accepted, so this can never open anything else.
  fn output(&self, req: &Value) -> Result<Value> {
    let file = Path::new(req["path"].as_str().unwrap_or_default()).canonicalize()?;
    let file = super::paths::canonical(&file).path;
    let temp = super::paths::canonical(&std::env::temp_dir()).path;
    let named_by_pi = file.file_name().is_some_and(|n| n.to_string_lossy().starts_with("pi-"));
    if !file.starts_with(&temp) || !named_by_pi || !file.is_file() {
      return Err(StoreError::new("invalid_input", "not an output of pi"));
    }
    let Some(active) = self.active()? else {
      return Err(StoreError::new("invalid_input", "no chat is active"));
    };
    let mut state = self.lock()?;
    if state.outputs.len() >= MAX_OUTPUTS {
      state.outputs.remove(0);
    }
    state.outputs.push((active.places.workspace, file));
    Ok(json!({ "ok": true }))
  }
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use crate::permissions::{Access, Grant, Mode};
  use crate::plugins::manifest::tests::{Tmp, write};

  /// Scenario: in a project chat the project folder is the workspace (so the usual rules apply:
  /// read freely, write in Auto, ask in Ask), while a write into its `.aion/` always asks with the
  /// `project_meta` warning and reading it stays free.
  #[test]
  fn a_project_folder_is_the_workspace_with_aion_protected() {
    let d = Tmp::new("gate-project");
    let (home, data, project) = (d.0.join("home"), d.0.join("data"), d.0.join("home/Gara"));
    write(&project, ".aion/SOUL.md", "x");
    write(&project, "brief.md", "x");
    std::fs::create_dir_all(&data).unwrap();
    let places = chat_places(&data, &home, "c1", Some(&project), Vec::new()).unwrap();
    // Same canonical form as the gate (no `\\?\` verbatim prefix on Windows).
    let real = super::super::paths::canonical(&project).path;
    assert_eq!(places.workspace, real);
    let at = |rel: &str| super::super::paths::canonical(&real.join(rel));
    let risk = super::super::paths::risk;
    assert_eq!(risk(&places, &at(".aion/SOUL.md"), true).map(|r| r.name()), Some("project_meta"));
    assert_eq!(
      risk(&places, &at(".aion/derived/new.md"), true).map(|r| r.name()),
      Some("project_meta")
    );
    assert_eq!(risk(&places, &at(".aion/SOUL.md"), false), None);
    assert_eq!(risk(&places, &at("brief.md"), true), None);
    // A classic chat keeps its `workspace/` and has nothing protected inside it.
    let classic = chat_places(&data, &home, "c1", None, Vec::new()).unwrap();
    assert!(classic.workspace.ends_with("sessions/c1/workspace"));
    assert!(classic.protected_writes.is_empty());
  }

  /// Permissions kept in memory, one set per chat.
  #[derive(Default)]
  pub struct Memory(pub Mutex<HashMap<String, ChatPermissions>>);

  impl Memory {
    pub fn set_mode(&self, chat: &str, mode: Mode) {
      self.0.lock().unwrap().entry(chat.into()).or_default().mode = mode;
    }
    pub fn grants(&self, chat: &str) -> Vec<GrantKind> {
      let all = self.0.lock().unwrap();
      all.get(chat).map(|p| p.grants.iter().map(|g| g.kind.clone()).collect()).unwrap_or_default()
    }
  }

  impl ChatStore for Memory {
    fn load(&self, chat: &str) -> std::result::Result<ChatPermissions, String> {
      Ok(self.0.lock().unwrap().get(chat).cloned().unwrap_or_default())
    }
    fn add_grant(&self, chat: &str, kind: GrantKind) -> std::result::Result<(), String> {
      let mut all = self.0.lock().unwrap();
      let grants = &mut all.entry(chat.into()).or_default().grants;
      grants.push(Grant { id: grants.len().to_string(), kind });
      Ok(())
    }
  }

  /// A gate on the folders of [`super::super::paths::tests::fixture`], with chat `c1` active.
  struct Bench {
    gate: Gate,
    chats: Arc<Memory>,
    workspace: PathBuf,
    home: PathBuf,
  }

  impl Bench {
    fn new(d: &Tmp) -> Self {
      let places = crate::permissions::paths::tests::fixture(d);
      let skill = d.0.join("home/appdata/plugins/p/skills/s/SKILL.md");
      let active = json!({ "version": 1, "agent": "default",
        "skills": [{ "name": "s", "description": "", "filePath": skill }],
        "servers": [{ "plugin": "acme", "server": "web" }] });
      write(&d.0, "home/appdata/pi/aion/active-plugins.json", &active.to_string());
      let chats = Arc::new(Memory::default());
      let gate = Gate::new(
        "n".into(),
        d.0.join("home/appdata"),
        d.0.join("home"),
        vec!["OPENAI_API_KEY".into()],
        Arc::new(|_| Ok(())),
        chats.clone(),
      );
      gate.activate("c1", "c1", None).unwrap();
      Bench { gate, chats, workspace: places.workspace, home: places.home }
    }

    fn authorize(&self, tool: &str, input: Value, show: bool) -> Value {
      self.gate.handle(&json!({ "op": "authorize", "tool": tool, "input": input,
        "cwd": self.workspace, "show": show }))
    }

    /// Shows a question and answers it.
    fn answer(&self, tool: &str, input: Value, choice: &str) -> Value {
      let asked = self.authorize(tool, input, true);
      assert_eq!(asked["decision"], "ask", "{asked}");
      self.gate.handle(&json!({ "op": "answer", "askId": asked["askId"], "choice": choice }))
    }
  }

  /// Scenario: a non-interactive gate (automation run) refuses what would ask, records it once
  /// even though the extension asks twice, creates no pending question, and still allows what the
  /// mode lets through; the interactive gate is unchanged.
  #[test]
  fn a_non_interactive_gate_refuses_and_records_questions() {
    let d = Tmp::new("gate-noninteractive");
    let mut b = Bench::new(&d);
    let plugins = d.0.join("home/appdata/pi/aion/active-plugins.json");
    // Same stores as the bench, but unattended.
    let gate = Gate::new(
      "n".into(),
      d.0.join("home/appdata"),
      d.0.join("home"),
      Vec::new(),
      Arc::new(|_| Ok(())),
      b.chats.clone(),
    );
    b.gate = gate.for_run(plugins, false);
    b.gate.activate("c1", "c1", None).unwrap();
    let file = json!({ "path": "new.txt", "content": "x" });
    // Ask mode: a write asks, so it is refused and recorded, in both phases.
    for show in [false, true] {
      let out = b.authorize("write", file.clone(), show);
      assert_eq!(out["decision"], "deny", "{out}");
      assert!(out["reason"].as_str().unwrap().contains("needs confirmation"));
    }
    let denied = b.gate.take_denied_asks();
    assert_eq!(denied.len(), 1, "{denied:?}");
    assert_eq!(denied[0].tool, "write");
    assert!(denied[0].details.is_object());
    assert!(b.gate.take_denied_asks().is_empty(), "taking empties the list");
    assert!(b.gate.lock().unwrap().pending.is_empty());
    // Full: nothing asks, so a command passes and nothing is recorded.
    b.chats.set_mode("c1", Mode::Full);
    assert_eq!(b.authorize("bash", json!({ "command": "rm x" }), true)["decision"], "allow");
    assert!(b.gate.take_denied_asks().is_empty());
  }

  /// Scenario: the interactive gate still asks (and records nothing).
  #[test]
  fn an_interactive_gate_still_asks() {
    let d = Tmp::new("gate-interactive");
    let b = Bench::new(&d);
    let out = b.authorize("write", json!({ "path": "new.txt", "content": "x" }), true);
    assert_eq!(out["decision"], "ask");
    assert!(b.gate.take_denied_asks().is_empty());
  }

  /// Scenario: an answer allows the call once, saves a grant for the chat, or refuses; the next
  /// identical call behaves accordingly.
  #[test]
  fn answers_allow_once_or_for_the_chat() {
    let d = Tmp::new("gate-answers");
    let b = Bench::new(&d);
    let file = || json!({ "path": "new.txt" });
    assert_eq!(b.answer("write", file(), "deny")["decision"], "deny");
    let once = b.answer("write", file(), "once");
    assert_eq!(once["decision"], "allow");
    assert_eq!(once["path"], b.workspace.join("new.txt").to_str().unwrap());
    assert!(b.chats.grants("c1").is_empty());
    assert_eq!(b.answer("write", file(), "chat_folder")["decision"], "allow");
    let path = b.workspace.to_str().unwrap().to_string();
    assert_eq!(
      b.chats.grants("c1"),
      [GrantKind::Path { path, directory: true, access: Access::Write }]
    );
    assert_eq!(b.authorize("write", json!({ "path": "other" }), true)["decision"], "allow");
  }

  /// Scenario: the extension cannot make up an answer: unknown or used ids, choices that were not
  /// offered, questions never meant to be shown and questions of an earlier turn are all refused.
  #[test]
  fn answers_cannot_be_invented() {
    let d = Tmp::new("gate-forged");
    let b = Bench::new(&d);
    let answer = |id: &Value, choice: &str| {
      b.gate.handle(&json!({ "op": "answer", "askId": id, "choice": choice }))["decision"].clone()
    };
    assert_eq!(answer(&json!("nope"), "once"), "deny");
    let asked = b.authorize("read", json!({ "path": "~/.ssh/id_ed25519" }), true);
    assert_eq!(asked["details"]["warnings"], json!(["secrets"]));
    // Protected places can be allowed once only.
    assert_eq!(answer(&asked["askId"], "chat_folder"), "deny");
    assert_eq!(answer(&asked["askId"], "once"), "deny");
    assert!(b.authorize("bash", json!({ "command": "x" }), false)["askId"].is_null());
    let old = b.authorize("bash", json!({ "command": "x" }), true);
    b.gate.activate("c1", "c1", None).unwrap();
    assert_eq!(answer(&old["askId"], "once"), "deny");
  }

  /// Scenario: a link swapped while the question was on screen does not turn the approval of one
  /// file into access to another.
  #[cfg(unix)]
  #[test]
  fn a_path_changed_during_the_question_is_refused() {
    let d = Tmp::new("gate-swap");
    let b = Bench::new(&d);
    let link = b.workspace.join("link");
    std::os::unix::fs::symlink(b.home.join("Projects"), &link).unwrap();
    let asked = b.authorize("read", json!({ "path": "link/site/index.html" }), true);
    std::fs::remove_file(&link).unwrap();
    std::os::unix::fs::symlink(b.home.join(".ssh"), &link).unwrap();
    let out = b.gate.handle(&json!({ "op": "answer", "askId": asked["askId"], "choice": "once" }));
    assert_eq!(out["decision"], "deny");
  }

  /// Scenario: the mode is read at every call, so a change during the turn counts at once.
  #[test]
  fn the_mode_is_read_at_every_call() {
    let d = Tmp::new("gate-mode");
    let b = Bench::new(&d);
    let call = || b.authorize("bash", json!({ "command": "rm x" }), false)["decision"].clone();
    assert_eq!(call(), "ask");
    b.chats.set_mode("c1", Mode::Full);
    assert_eq!(call(), "allow");
    b.chats.set_mode("c1", Mode::Ask);
    assert_eq!(call(), "ask");
  }

  /// Scenario: without an active chat, or when pi works in another folder, everything is refused,
  /// even in full access.
  #[test]
  fn only_the_active_chat_is_served() {
    let d = Tmp::new("gate-chat");
    let b = Bench::new(&d);
    b.chats.set_mode("c1", Mode::Full);
    let elsewhere = json!({ "op": "authorize", "tool": "ls", "input": {}, "cwd": b.home });
    assert_eq!(b.gate.handle(&elsewhere)["decision"], "deny");
    b.gate.lock().unwrap().active = None;
    assert_eq!(b.authorize("ls", json!({}), false)["decision"], "deny");
  }

  /// Scenario: an output pi saved in the temporary folder can be read back by that chat; any other
  /// file reported as an output stays closed.
  #[test]
  fn only_real_outputs_become_readable() {
    let d = Tmp::new("gate-output");
    let b = Bench::new(&d);
    let file = std::env::temp_dir().join(format!("pi-bash-{}.log", uuid::Uuid::new_v4()));
    std::fs::write(&file, "long").unwrap();
    let read = |p: &Path| b.authorize("read", json!({ "path": p }), false)["decision"].clone();
    assert_eq!(read(&file), "ask");
    assert_eq!(b.gate.handle(&json!({ "op": "output", "path": file }))["ok"], true);
    assert_eq!(read(&file), "allow");
    std::fs::remove_file(&file).unwrap();
    let key = b.home.join(".ssh/id_ed25519");
    assert_eq!(b.gate.handle(&json!({ "op": "output", "path": key }))["ok"], false);
    assert_eq!(read(&key), "ask");
  }

  /// Scenario: a prompt waits for the extension and fails visibly when it never loads.
  #[test]
  fn readiness_is_awaited() {
    let d = Tmp::new("gate-ready");
    let b = Bench::new(&d);
    let err = b.gate.wait_ready_for(Duration::from_millis(20)).unwrap_err();
    assert_eq!(err.code, "permissions_unavailable");
    let hello = b.gate.handle(&json!({ "op": "hello" }));
    assert_eq!(hello["hide"], json!(["OPENAI_API_KEY"]));
    b.gate.wait_ready_for(Duration::from_millis(20)).unwrap();
    assert_eq!(b.gate.handle(&json!({ "op": "nope" }))["ok"], false);
  }
}
