//! Private channel between the `aion-mcp` extension running inside pi and the shell, plus the
//! Tauri commands that drive MCP actions (check, sign in, sign out) from the plugins page.
//!
//! Why it exists: pi runs the MCP servers, but everything that must stay out of pi's reach lives in
//! the shell: the values the user entered for a plugin (some are secrets), the OAuth tokens (OS
//! keychain, never `mcp-auth.json`) and the "always allow" list of each agent. The extension
//! therefore asks the shell for what it needs, one JSON request at a time:
//!
//! * The request travels as an RPC `extension_ui_request` of kind `input` whose title is
//!   `aion-mcp:<nonce>` and whose placeholder is the JSON request. [`Bridge::intercept`] recognises
//!   it in the stdout reader, **does not forward it to the WebView** and answers with an
//!   `extension_ui_response` on pi's stdin from a separate thread (the keychain may block).
//! * The nonce is random per pi process, handed to pi in the environment and removed from it by the
//!   extension, so a plugin's server or a model-written script cannot forge a request. A request
//!   with a wrong nonce is not served: it is forwarded like any other `input` request, which the
//!   WebView cancels.
//!
//! Requests (`op`): `active`, `server`, `oauth_save`, `oauth_remove`, `allow_tool` (see [`handle`])
//! and `result` (the outcome of an action started by [`mcp_action`], matched by its request id).
//! Responses are `{"ok":true,...}` or `{"ok":false,"error":"..."}`; secrets are only ever sent
//! inside the `config` of a server (to pi, over its stdin) and never reach the WebView.
//!
//! Used by: `pi.rs` (creates one [`Bridge`] per pi process and calls [`Bridge::intercept`] for every
//! record), `lib.rs` (registers the commands).

use std::collections::HashMap;
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager, State};

use crate::pi::PiState;
use crate::plugins::store::{self, ActiveServer};
use crate::profiles::{self, ServerRef};
use crate::secrets::{self, KeyStore};
use crate::store::{Result, StoreError};

/// Title prefix of a request on the channel.
pub const CHANNEL_PREFIX: &str = "aion-mcp:";

/// Environment variable through which the extension receives the nonce of this pi process.
pub const NONCE_ENV: &str = "AION_MCP_NONCE";

/// Largest OAuth state the shell stores for one server (a token set is a few KiB).
const MAX_OAUTH_VALUE: usize = 256 * 1024;

/// How long an action waits for the extension: sign-in includes the user finishing in the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const ACTION_TIMEOUT: Duration = Duration::from_secs(90);

/// Writes one JSON record to pi's stdin. Injected so tests need no pi process.
pub type Writer = Arc<dyn Fn(&Value) -> std::result::Result<(), String> + Send + Sync>;

/// A keychain store the bridge threads can share. The real ones are stateless handles on the OS
/// keychain; tests pass in-memory fakes.
pub type SharedStore = Arc<dyn KeyStore + Send + Sync>;

/// Everything [`handle`] needs besides the request: kept in one struct so the logic is testable
/// with fake keychains.
pub struct Env<'a> {
  /// App data folder.
  pub data: &'a Path,
  /// Environment variables blanked in local servers (provider keys, see [`blank_env`]).
  pub blank_env: &'a [String],
  /// Keychain store of the values users entered for plugins.
  pub secrets: &'a dyn KeyStore,
  /// Keychain store of MCP OAuth state.
  pub oauth: &'a dyn KeyStore,
}

/// Variables a local MCP server must not inherit from pi: the provider API keys pi holds and the
/// ones pointing at the local model (`provider_env` holds the names actually exported to pi).
pub fn blank_env(provider_env: &[(String, String)]) -> Vec<String> {
  let mut names: Vec<String> = secrets::PROVIDERS.iter().map(|(_, var)| var.to_string()).collect();
  names.extend(provider_env.iter().map(|(name, _)| name.clone()));
  names.sort();
  names.dedup();
  names
}

/// Content of `active-plugins.json` that matters here (written by `profiles::activate_with`).
#[derive(Debug, Default, Deserialize)]
struct ActiveFile {
  /// Slug of the agent that is about to answer.
  #[serde(default)]
  agent: String,
  /// Servers that agent may use, by reference.
  #[serde(default)]
  servers: Vec<ServerRef>,
}

/// Reads the active file. A missing or damaged file means "no servers": a chat must not fail
/// because of it.
fn read_active(data: &Path) -> ActiveFile {
  std::fs::read_to_string(crate::layout::active_plugins_file(data))
    .ok()
    .and_then(|text| serde_json::from_str(&text).ok())
    .unwrap_or_default()
}

/// The chat's folder as sent by the extension, if it is a usable absolute path. It becomes
/// `CLAUDE_PROJECT_DIR`; anything else means the variable is unknown.
fn project_dir(req: &Value) -> Option<&str> {
  req["cwd"].as_str().filter(|d| !d.is_empty() && d.len() < 4096 && Path::new(d).is_absolute())
}

fn fail(error: impl Into<String>) -> Value {
  json!({ "ok": false, "error": error.into() })
}

/// The `servers` and `oauth` parts of an answer. A server that cannot start carries its `problem`
/// instead of a `config`. Saved OAuth state is added for the servers whose name is not in `have`
/// (the extension keeps what it already loaded, which saves keychain reads on every message).
fn describe(env: &Env, resolved: &[ActiveServer], have: &[&str]) -> (Value, Value) {
  let mut oauth = Map::new();
  let mut servers = Vec::new();
  for s in resolved {
    let base = json!({ "name": s.pi_name, "plugin": s.plugin, "server": s.server });
    let mut entry = base.as_object().cloned().unwrap_or_default();
    match &s.outcome {
      Ok(config) => {
        // Only HTTP servers use OAuth (pi starts the flow for those without an Authorization header).
        if config.get("url").is_some() && !have.contains(&s.pi_name.as_str()) {
          match env.oauth.get(&s.pi_name) {
            Ok(Some(saved)) => {
              oauth.insert(s.pi_name.clone(), Value::String(saved));
            }
            Ok(None) => {}
            Err(e) => log::warn!("cannot read the saved sign-in of {}: {e}", s.pi_name),
          }
        }
        entry.insert("config".into(), config.clone());
      }
      Err(p) => {
        entry.insert("problem".into(), json!({ "code": p.code, "detail": p.detail }));
      }
    }
    servers.push(Value::Object(entry));
  }
  (Value::Array(servers), Value::Object(oauth))
}

/// The names the extension says it already holds OAuth state for.
fn have_of(req: &Value) -> Vec<&str> {
  req["have"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}

/// Serves one request of the channel (every `op` except `result`).
///
/// * `active {cwd, have}`: the servers the active agent may use, resolved (values and secrets
///   filled in), the saved OAuth state of those not in `have`, and the tools that agent allowed
///   for ever as `<server name in pi>/<tool>`.
/// * `server {name, cwd, have}`: one installed server whether or not the agent uses it, so an
///   action started from the plugins page can run (`servers`, `oauth`).
/// * `oauth_save {name, value}` / `oauth_remove {name}`: the extension persists or forgets pi's
///   OAuth state for an installed server; the shell derives the keychain entry from the name.
/// * `allow_tool {name, tool}`: "always for this agent"; only a server the active agent uses.
///
/// Side effects: keychain reads/writes, `agent.json` edits (`allow_tool`).
pub fn handle(env: &Env, req: &Value) -> Value {
  match req["op"].as_str().unwrap_or_default() {
    "active" => {
      let active = read_active(env.data);
      let resolved = store::resolve_refs(env.data, &active.servers, project_dir(req), env.blank_env, env.secrets);
      let (servers, oauth) = describe(env, &resolved, &have_of(req));
      // The agent's "always allow" choices, named the way the extension sees a tool call.
      let choices = profiles::plugin_choices(env.data, &active.agent);
      let mut allowed = Vec::new();
      for s in &resolved {
        let Some(choice) = choices.get(&s.plugin) else { continue };
        let prefix = format!("{}/", s.server);
        for tool in choice.allowed_tools.iter().filter_map(|t| t.strip_prefix(&prefix)) {
          allowed.push(format!("{}/{tool}", s.pi_name));
        }
      }
      json!({ "ok": true, "servers": servers, "oauth": oauth, "allowed": allowed })
    }
    "server" => {
      let Some(name) = req["name"].as_str() else { return fail("name is required") };
      let Some(found) = store::find_by_pi_name(env.data, name) else {
        return fail("server_not_found");
      };
      let resolved =
        store::resolve_refs(env.data, &[found], project_dir(req), env.blank_env, env.secrets);
      let (servers, oauth) = describe(env, &resolved, &have_of(req));
      json!({ "ok": true, "servers": servers, "oauth": oauth })
    }
    "oauth_save" => {
      let (Some(name), Some(value)) = (req["name"].as_str(), req["value"].as_str()) else {
        return fail("name and value are required");
      };
      if value.len() > MAX_OAUTH_VALUE {
        return fail("value too large");
      }
      if store::find_by_pi_name(env.data, name).is_none() {
        return fail("server_not_found");
      }
      match env.oauth.set(name, value) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => fail(e),
      }
    }
    "oauth_remove" => {
      let Some(name) = req["name"].as_str() else { return fail("name is required") };
      if store::find_by_pi_name(env.data, name).is_none() {
        return fail("server_not_found");
      }
      match env.oauth.delete(name) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => fail(e),
      }
    }
    "allow_tool" => {
      let (Some(name), Some(tool)) = (req["name"].as_str(), req["tool"].as_str()) else {
        return fail("name and tool are required");
      };
      if tool.is_empty() || tool.len() > 200 || tool.chars().any(|c| c.is_control() || c == '/') {
        return fail("invalid tool name");
      }
      // Only a server the active agent really has can be allowed, and only for that agent.
      let active = read_active(env.data);
      let Some(r) = active.servers.iter().find(|r| crate::plugins::mcp::pi_name(&r.plugin, &r.server) == name)
      else {
        return fail("server_not_active");
      };
      match profiles::allow_tool(env.data, &active.agent, &r.plugin, &format!("{}/{tool}", r.server)) {
        Ok(true) => json!({ "ok": true }),
        Ok(false) => fail("agent_does_not_use_plugin"),
        Err(e) => fail(e.message),
      }
    }
    other => fail(format!("unknown op {other:?}")),
  }
}

/// One pi process's end of the channel.
pub struct Bridge {
  nonce: String,
  data: std::path::PathBuf,
  blank_env: Vec<String>,
  write: Writer,
  /// Keychain stores of plugin values and of MCP sign-in state.
  secrets: SharedStore,
  oauth: SharedStore,
  /// Actions waiting for their `result`, by request id.
  pending: Mutex<HashMap<String, Sender<Value>>>,
}

/// A fresh nonce: 256 random bits from the OS source behind `uuid`'s v4.
pub fn new_nonce() -> String {
  format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

impl Bridge {
  /// Creates the bridge of one pi process. `write` sends a record to that process's stdin;
  /// `secrets` and `oauth` are the keychain stores (see [`SharedStore`]).
  pub fn new(
    nonce: String,
    data: std::path::PathBuf,
    blank_env: Vec<String>,
    write: Writer,
    secrets: SharedStore,
    oauth: SharedStore,
  ) -> Self {
    Bridge { nonce, data, blank_env, write, secrets, oauth, pending: Mutex::new(HashMap::new()) }
  }

  /// Takes the record if it is a valid request of the channel and serves it on its own thread.
  /// Returns true when the record must **not** be forwarded to the WebView.
  pub fn intercept(self: &Arc<Self>, record: &Value) -> bool {
    if record["type"] != "extension_ui_request" || record["method"] != "input" {
      return false;
    }
    let Some(sent) = record["title"].as_str().and_then(|t| t.strip_prefix(CHANNEL_PREFIX)) else {
      return false;
    };
    if !same_secret(sent, &self.nonce) {
      log::warn!("a request on the MCP channel carried the wrong nonce and was ignored");
      return false;
    }
    let (Some(id), Some(text)) = (record["id"].as_str(), record["placeholder"].as_str()) else {
      return false;
    };
    let (this, id, text) = (self.clone(), id.to_string(), text.to_string());
    // A separate thread: the keychain can wait for the user, and the stdout reader must keep draining.
    thread::spawn(move || {
      let reply = match serde_json::from_str::<Value>(&text) {
        Ok(req) => this.dispatch(&req),
        Err(e) => fail(format!("invalid request: {e}")),
      };
      // Always answer: pi's `input` waits for it.
      let response =
        json!({ "type": "extension_ui_response", "id": id, "value": reply.to_string() });
      if let Err(e) = (this.write)(&response) {
        log::warn!("cannot answer the MCP channel: {e}");
      }
    });
    true
  }

  /// Serves one parsed request: `result` here, everything else through [`handle`] with the real keychain.
  fn dispatch(&self, req: &Value) -> Value {
    if req["op"] == "result" {
      let Some(rid) = req["rid"].as_str() else { return fail("rid is required") };
      let sender = self.pending.lock().ok().and_then(|p| p.get(rid).cloned());
      return match sender {
        Some(tx) => {
          let _ = tx.send(req.clone());
          json!({ "ok": true })
        }
        None => fail("nobody is waiting for this result"),
      };
    }
    handle(
      &Env { data: &self.data, blank_env: &self.blank_env, secrets: &*self.secrets, oauth: &*self.oauth },
      req,
    )
  }

  /// Registers an action and returns its id and the receiver of its `result`.
  pub(crate) fn begin(&self) -> (String, Receiver<Value>) {
    let rid = uuid::Uuid::new_v4().simple().to_string();
    let (tx, rx) = mpsc::channel();
    if let Ok(mut pending) = self.pending.lock() {
      pending.insert(rid.clone(), tx);
    }
    (rid, rx)
  }

  pub(crate) fn end(&self, rid: &str) {
    if let Ok(mut pending) = self.pending.lock() {
      pending.remove(rid);
    }
  }

  /// The keychain store of plugin values, for tests that play the part of the plugin form.
  #[cfg(test)]
  pub fn secrets_for_tests(&self) -> SharedStore {
    self.secrets.clone()
  }

  /// Sends `command` (a pi RPC command) to pi.
  fn send(&self, command: &Value) -> std::result::Result<(), String> {
    (self.write)(command)
  }
}

/// Constant-time comparison, so the time taken does not reveal how much of a guess was right.
fn same_secret(a: &str, b: &str) -> bool {
  a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// --- Tauri commands -----------------------------------------------------------------------------

/// What an action can ask the extension to do.
const ACTIONS: [&str; 4] = ["check", "login", "logout", "reconnect"];

/// Runs an MCP action on one server of an installed plugin and waits for the outcome.
///
/// `check` connects (or reconnects) and lists the tools; `login` / `logout` start or forget the
/// OAuth sign-in (the browser opens on this computer); `reconnect` retries after a failure.
/// The answer is `{ok, message, status, tools:[{name, description, readOnly}]}` built by the
/// extension. Errors: `mcp_action_unknown`, `server_not_found`, `pi_unavailable`, `mcp_busy` (a
/// reply is being written: the servers are in use), `mcp_timeout`, `mcp_failed`.
#[tauri::command]
pub async fn mcp_action(
  app: AppHandle,
  pi: State<'_, PiState>,
  action: String,
  plugin: String,
  server: String,
) -> Result<Value> {
  if !ACTIONS.contains(&action.as_str()) {
    return Err(StoreError::new("mcp_action_unknown", format!("unknown action {action}")));
  }
  let data = app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  let pi_name = crate::plugins::mcp::pi_name(&plugin, &server);
  // The pair must name a real installed server; the name that travels is derived, not supplied.
  let found = store::find_by_pi_name(&data, &pi_name);
  if found != Some(ServerRef { plugin, server }) {
    return Err(StoreError::new("server_not_found", "that server is not installed"));
  }
  let bridge = pi.bridge().map_err(|e| StoreError::new("pi_unavailable", e))?;
  if pi.status().busy {
    return Err(StoreError::new("mcp_busy", "wait for the answer in progress to finish"));
  }
  let timeout = if action == "login" { SIGN_IN_TIMEOUT } else { ACTION_TIMEOUT };
  tauri::async_runtime::spawn_blocking(move || {
    let (rid, rx) = bridge.begin();
    let command = json!({ "type": "prompt", "message": format!("/aion-mcp {action} {rid} {pi_name}") });
    let outcome = match bridge.send(&command) {
      Ok(()) => rx.recv_timeout(timeout).map_err(|_| StoreError::new("mcp_timeout", "no answer from pi")),
      Err(e) => Err(StoreError::new("pi_unavailable", e)),
    };
    bridge.end(&rid);
    let result = outcome?;
    if result["ok"] == false {
      return Err(StoreError::new("mcp_failed", result["message"].as_str().unwrap_or("failed")));
    }
    Ok(result)
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?
}

/// Cancels a sign-in in progress (the user closed the dialog or lost patience). Harmless when none is.
#[tauri::command]
pub async fn mcp_cancel(pi: State<'_, PiState>) -> Result<()> {
  let bridge = pi.bridge().map_err(|e| StoreError::new("pi_unavailable", e))?;
  bridge
    .send(&json!({ "type": "prompt", "message": "/aion-mcp cancel" }))
    .map_err(|e| StoreError::new("pi_unavailable", e))
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use crate::plugins::config::tests::Fake;
  use crate::plugins::manifest::tests::{Tmp, write};
  use crate::profiles::{PluginChoice, PluginSelection};

  /// Writes plugin `acme`: a remote server and a local one, both without any required value.
  fn plugin(d: &Tmp) {
    write(
      &d.0,
      "plugins/acme/.mcp.json",
      &format!(
        r#"{{"mcpServers":{{"web":{{"url":"https://api.example.com/mcp"}},
            "local":{{"command":"{}"}}}}}}"#,
        std::env::current_exe().unwrap().to_string_lossy().replace('\\', "/")
      ),
    );
  }

  /// Marks `acme` as active for agent `agent` with the given servers, as `activate_with` does.
  fn activate(d: &Tmp, agent: &str, servers: &[&str]) {
    let refs: Vec<Value> = servers.iter().map(|s| json!({"plugin":"acme","server":s})).collect();
    write(
      &d.0,
      "pi/aion/active-plugins.json",
      &json!({"version":1,"agent":agent,"skills":[],"servers":refs}).to_string(),
    );
  }

  fn env<'a>(d: &'a Tmp, blank: &'a [String], s: &'a Fake, o: &'a Fake) -> Env<'a> {
    Env { data: &d.0, blank_env: blank, secrets: s, oauth: o }
  }

  /// Scenario: `active` returns only the servers of the active agent, with the keys of the providers
  /// blanked, the saved sign-in of remote servers, and the tools the agent allowed for ever.
  #[test]
  fn active_lists_the_agents_servers_and_allowed_tools() {
    let d = Tmp::new("bridge-active");
    plugin(&d);
    let sel = PluginSelection::from([("acme".to_string(), PluginChoice::new(true))]);
    let a = profiles::create(
      &d.0,
      profiles::ProfileInput { name: "A".into(), description: String::new(), instructions: String::new(), plugins: Some(sel), ..Default::default() },
      "t",
    )
    .unwrap();
    assert!(profiles::allow_tool(&d.0, &a.slug, "acme", "web/search").unwrap());
    activate(&d, &a.slug, &["web", "local"]);
    let (secrets, oauth) = (Fake::default(), Fake::default());
    oauth.set("plugin_acme_web", "saved").unwrap();
    let blank = vec!["OPENAI_API_KEY".to_string()];
    let out = handle(&env(&d, &blank, &secrets, &oauth), &json!({"op":"active","cwd":"/work"}));
    assert_eq!(out["ok"], true);
    let names: Vec<_> = out["servers"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["plugin_acme_web", "plugin_acme_local"]);
    assert_eq!(out["servers"][1]["config"]["env"]["OPENAI_API_KEY"], "");
    assert_eq!(out["oauth"]["plugin_acme_web"], "saved");
    assert_eq!(out["allowed"], json!(["plugin_acme_web/search"]));
    // What the extension already holds is not read again.
    let again = handle(&env(&d, &blank, &secrets, &oauth), &json!({"op":"active","have":["plugin_acme_web"]}));
    assert!(again["oauth"].as_object().unwrap().is_empty());
  }

  /// Scenario: with no active file (or a damaged one) there is simply nothing to start.
  #[test]
  fn active_without_a_file_is_empty() {
    let d = Tmp::new("bridge-none");
    let (s, o) = (Fake::default(), Fake::default());
    let out = handle(&env(&d, &[], &s, &o), &json!({"op":"active"}));
    assert_eq!((out["ok"].clone(), out["servers"].clone()), (json!(true), json!([])));
    write(&d.0, "pi/aion/active-plugins.json", "{");
    assert_eq!(handle(&env(&d, &[], &s, &o), &json!({"op":"active"}))["servers"], json!([]));
  }

  /// Scenario: sign-in state is stored only for installed servers, under the name derived by the
  /// shell, and can be forgotten; anything else is refused.
  #[test]
  fn oauth_state_is_limited_to_installed_servers() {
    let d = Tmp::new("bridge-oauth");
    plugin(&d);
    let (s, o) = (Fake::default(), Fake::default());
    let run = |req: Value| handle(&env(&d, &[], &s, &o), &req);
    assert_eq!(run(json!({"op":"oauth_save","name":"plugin_acme_web","value":"v"}))["ok"], true);
    assert_eq!(o.get("plugin_acme_web").unwrap().as_deref(), Some("v"));
    // A name that is not an installed server (for example another keychain entry) is refused.
    for name in ["ANTHROPIC_API_KEY", "anthropic", "plugin_ghost_x", "../x"] {
      assert_eq!(run(json!({"op":"oauth_save","name":name,"value":"v"}))["ok"], false, "{name}");
      assert_eq!(run(json!({"op":"oauth_remove","name":name}))["ok"], false, "{name}");
    }
    assert_eq!(run(json!({"op":"oauth_remove","name":"plugin_acme_web"}))["ok"], true);
    assert!(o.get("plugin_acme_web").unwrap().is_none());
    let huge = "x".repeat(MAX_OAUTH_VALUE + 1);
    assert_eq!(run(json!({"op":"oauth_save","name":"plugin_acme_web","value":huge}))["ok"], false);
  }

  /// Scenario: "always allow" is saved for the active agent and a server it uses, nothing else.
  #[test]
  fn allow_tool_needs_an_active_server() {
    let d = Tmp::new("bridge-allow");
    plugin(&d);
    let sel = PluginSelection::from([("acme".to_string(), PluginChoice::new(true))]);
    let a = profiles::create(
      &d.0,
      profiles::ProfileInput { name: "A".into(), description: String::new(), instructions: String::new(), plugins: Some(sel), ..Default::default() },
      "t",
    )
    .unwrap();
    activate(&d, &a.slug, &["web"]);
    let (s, o) = (Fake::default(), Fake::default());
    let run = |req: Value| handle(&env(&d, &[], &s, &o), &req);
    assert_eq!(run(json!({"op":"allow_tool","name":"plugin_acme_web","tool":"search"}))["ok"], true);
    assert_eq!(profiles::plugin_choices(&d.0, &a.slug)["acme"].allowed_tools, ["web/search"]);
    // The local server is installed but this agent does not use it; odd tool names are refused.
    assert_eq!(run(json!({"op":"allow_tool","name":"plugin_acme_local","tool":"x"}))["ok"], false);
    assert_eq!(run(json!({"op":"allow_tool","name":"plugin_acme_web","tool":"a/b"}))["ok"], false);
    assert_eq!(run(json!({"op":"allow_tool","name":"plugin_acme_web","tool":""}))["ok"], false);
    assert_eq!(run(json!({"op":"nope"}))["ok"], false);
  }

  /// Scenario: the `server` op resolves an installed server even when no agent uses it.
  #[test]
  fn server_op_resolves_any_installed_server() {
    let d = Tmp::new("bridge-server");
    plugin(&d);
    let (s, o) = (Fake::default(), Fake::default());
    let run = |req: Value| handle(&env(&d, &[], &s, &o), &req);
    let out = run(json!({"op":"server","name":"plugin_acme_web"}));
    assert_eq!(out["servers"][0]["config"]["url"], "https://api.example.com/mcp");
    assert_eq!(run(json!({"op":"server","name":"plugin_acme_ghost"}))["ok"], false);
  }

  /// In-memory keychain that can be shared between threads.
  #[derive(Default)]
  pub struct SyncFake(Mutex<std::collections::BTreeMap<String, String>>);
  impl KeyStore for SyncFake {
    fn get(&self, k: &str) -> std::result::Result<Option<String>, String> {
      Ok(self.0.lock().unwrap().get(k).cloned())
    }
    fn set(&self, k: &str, v: &str) -> std::result::Result<(), String> {
      self.0.lock().unwrap().insert(k.into(), v.into());
      Ok(())
    }
    fn delete(&self, k: &str) -> std::result::Result<(), String> {
      self.0.lock().unwrap().remove(k);
      Ok(())
    }
  }

  /// A bridge whose writes go to a channel the test reads.
  fn bridge(nonce: &str) -> (Arc<Bridge>, Receiver<Value>) {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let write: Writer = Arc::new(move |v| {
      tx.lock().unwrap().send(v.clone()).map_err(|e| e.to_string())
    });
    let stores = || -> SharedStore { Arc::new(SyncFake::default()) };
    (Arc::new(Bridge::new(nonce.into(), std::env::temp_dir().join("aion-bridge-none"), vec![], write, stores(), stores())), rx)
  }

  fn request(title: &str, body: &Value) -> Value {
    json!({"type":"extension_ui_request","id":"r1","method":"input","title":title,"placeholder":body.to_string()})
  }

  /// Scenario: a request with the right nonce is taken (not forwarded to the WebView) and answered
  /// on pi's stdin with the same id; wrong nonces, other titles and other methods are left alone.
  #[test]
  fn only_the_right_nonce_is_served() {
    let (b, rx) = bridge("n0nce");
    assert!(b.intercept(&request("aion-mcp:n0nce", &json!({"op":"active"}))));
    let reply = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!((reply["type"].as_str(), reply["id"].as_str()), (Some("extension_ui_response"), Some("r1")));
    let value: Value = serde_json::from_str(reply["value"].as_str().unwrap()).unwrap();
    assert_eq!(value["ok"], true);

    assert!(!b.intercept(&request("aion-mcp:wrong", &json!({"op":"active"}))));
    assert!(!b.intercept(&request("Pick one", &json!({}))));
    let mut select = request("aion-mcp:n0nce", &json!({}));
    select["method"] = json!("select");
    assert!(!b.intercept(&select));
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "nothing else was answered");
  }

  /// Scenario: a request that is not JSON still gets an answer, so pi never waits for ever.
  #[test]
  fn broken_requests_are_answered_too() {
    let (b, rx) = bridge("n");
    let mut r = request("aion-mcp:n", &json!({}));
    r["placeholder"] = json!("not json");
    assert!(b.intercept(&r));
    let reply = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(reply["value"].as_str().unwrap().contains("\"ok\":false"));
  }

  /// Scenario: the result of an action reaches the one that started it, by request id.
  #[test]
  fn results_reach_the_waiting_action() {
    let (b, rx) = bridge("n");
    let (rid, results) = b.begin();
    assert!(b.intercept(&request("aion-mcp:n", &json!({"op":"result","rid":rid,"ok":true,"message":"hi"}))));
    let got = results.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(got["message"], "hi");
    assert!(rx.recv_timeout(Duration::from_secs(5)).unwrap()["value"].as_str().unwrap().contains("true"));
    // After the action ended (or for an unknown id) nobody is waiting.
    b.end(&rid);
    assert!(b.intercept(&request("aion-mcp:n", &json!({"op":"result","rid":rid}))));
    assert!(rx.recv_timeout(Duration::from_secs(5)).unwrap()["value"].as_str().unwrap().contains("false"));
  }

  /// Scenario: nonces are long, distinct, and compared without early exit.
  #[test]
  fn nonces_and_comparison() {
    assert_ne!(new_nonce(), new_nonce());
    assert_eq!(new_nonce().len(), 64);
    assert!(same_secret("abc", "abc") && !same_secret("abc", "abd") && !same_secret("abc", "ab"));
  }

  /// Scenario: the blanked variables cover every provider plus the ones exported for the local model.
  #[test]
  fn blank_env_covers_providers_and_local_model() {
    let names = blank_env(&[("LLAMA_CPP_API_KEY".into(), "k".into()), ("OPENAI_API_KEY".into(), "k".into())]);
    assert!(names.contains(&"ANTHROPIC_API_KEY".to_string()));
    assert!(names.contains(&"LLAMA_CPP_API_KEY".to_string()));
    assert_eq!(names.iter().filter(|n| *n == "OPENAI_API_KEY").count(), 1);
  }
}
