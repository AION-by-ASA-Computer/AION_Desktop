//! Private channel between the `aion-mcp` extension running inside pi and the shell, plus the
//! Tauri commands that drive MCP actions (check, sign in, sign out) from the plugins page.
//!
//! Why it exists: pi runs the MCP servers, but everything that must stay out of pi's reach lives in
//! the shell: the values the user entered for a plugin (some are secrets) and the OAuth tokens (OS
//! keychain, never `mcp-auth.json`). The extension therefore asks the shell for what it needs, one
//! JSON request at a time:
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
//! Requests (`op`): `active`, `server`, `oauth_load`, `oauth_save`, `oauth_remove` (see [`handle`]) and
//! `result` (the outcome of an action started by [`mcp_action`], matched by its request id).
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

use crate::connectors;
use crate::lane::{Caller, Lane};
use crate::pi::PiState;
use crate::plugins::store::{self, ActiveServer};
use crate::profiles::ServerRef;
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
  /// The `active-plugins.json` this pi process reads: the shared one, or the private copy of an
  /// automation run.
  pub active_file: &'a Path,
  /// Which pi this is, told to the agent browser and the Gmail relay so a Stop ends only its own calls.
  pub caller: Caller,
  /// The only chat this pi serves (an automation run); `None` for a lane, which moves between chats.
  /// Tells the agent browser whose tabs to use.
  pub chat: Option<&'a str>,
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
  let mut names: Vec<String> = secrets::LEGACY_ENV_VARS.iter().map(|v| v.to_string()).collect();
  names.extend(provider_env.iter().map(|(name, _)| name.clone()));
  names.sort();
  names.dedup();
  names
}

/// Content of `active-plugins.json` that matters here (written by `profiles::activate_with`).
#[derive(Debug, Default, Deserialize)]
struct ActiveFile {
  /// Servers that agent may use, by reference.
  #[serde(default)]
  servers: Vec<ServerRef>,
}

/// Reads the active file. A missing or damaged file means "no servers": a chat must not fail
/// because of it.
fn read_active(file: &Path) -> ActiveFile {
  std::fs::read_to_string(file)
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
    // The agent browser is served by the shell itself: its real address and token are known only
    // here, at run time (`browser/mcp.rs`). The plugin must be the built-in one, which nobody
    // else can install.
    let browser = s.plugin == crate::plugins_builtin::BUILTIN_PLUGIN_ID
      && s.server == crate::browser::mcp::SERVER_NAME;
    // Turned off by the company policy: not offered at all (no error to show, IT chose it).
    if browser && !crate::browser::managed::browser_enabled() {
      continue;
    }
    let connector = connectors::of_plugin(&s.plugin);
    let outcome = match &s.outcome {
      Ok(config) if browser => {
        crate::browser::mcp::resolved_config(config, env.caller, env.chat).ok_or_else(|| {
          crate::plugins::mcp::Problem { code: "unavailable".into(), detail: "browser".into() }
        })
      }
      // Gmail and Microsoft 365: the shell signs in and adds the address or the token.
      Ok(config) if connector.is_some() => {
        let stores = connectors::Stores { data: env.data, secrets: env.secrets, oauth: env.oauth };
        connector.map_or_else(
          || Ok(config.clone()),
          |c| connectors::resolved_config(&stores, c, config, env.caller),
        )
      }
      other => other.clone(),
    };
    match &outcome {
      Ok(config) => {
        // Only HTTP servers use OAuth (pi starts the flow for those without an Authorization header).
        // A connector has its header too, and its tokens must not travel to pi.
        if config.get("url").is_some() && connector.is_none() && !have.contains(&s.pi_name.as_str())
        {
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
///   filled in) and the saved OAuth state of those not in `have`.
/// * `server {name, cwd, have}`: one installed server whether or not the agent uses it, so an
///   action started from the plugins page can run (`servers`, `oauth`).
/// * `oauth_load {name}`: the saved OAuth state of one installed server (`oauth`, empty when signed
///   out). Asked before renewing a token, because another pi process may have renewed it already.
/// * `oauth_save {name, value}` / `oauth_remove {name}`: the extension persists or forgets pi's
///   OAuth state for an installed server; the shell derives the keychain entry from the name.
///
/// Side effects: keychain reads/writes.
pub fn handle(env: &Env, req: &Value) -> Value {
  match req["op"].as_str().unwrap_or_default() {
    "active" => {
      let active = read_active(env.active_file);
      let resolved = store::resolve_refs(
        env.data,
        &active.servers,
        project_dir(req),
        env.blank_env,
        env.secrets,
      );
      let (servers, oauth) = describe(env, &resolved, &have_of(req));
      json!({ "ok": true, "servers": servers, "oauth": oauth })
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
    "oauth_load" => {
      let Some(name) = req["name"].as_str() else { return fail("name is required") };
      if store::find_by_pi_name(env.data, name).is_none() {
        return fail("server_not_found");
      }
      match env.oauth.get(name) {
        Ok(saved) => {
          let oauth: Map<String, Value> =
            saved.into_iter().map(|v| (name.to_string(), Value::String(v))).collect();
          json!({ "ok": true, "oauth": oauth })
        }
        Err(e) => fail(e),
      }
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
    other => fail(format!("unknown op {other:?}")),
  }
}

/// One pi process's end of the channel.
pub struct Bridge {
  nonce: String,
  data: std::path::PathBuf,
  /// Where the active agent's plugin choices are read from (see [`Env::active_file`]).
  active_file: std::path::PathBuf,
  /// Which pi is on the other end (see [`Env::caller`]).
  caller: Caller,
  /// See [`Env::chat`].
  chat: Option<String>,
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
    let active_file = crate::layout::active_plugins_file(&data);
    Bridge {
      nonce,
      data,
      active_file,
      caller: Caller::Lane(Lane::MAIN),
      chat: None,
      blank_env,
      write,
      secrets,
      oauth,
      pending: Mutex::new(HashMap::new()),
    }
  }

  /// Reads the active agent's plugin choices from `file` instead of the shared one, and names the
  /// pi behind this bridge. Used by every pi whose files live in its own folder (a side lane, an
  /// automation run, whose only chat is `chat`).
  pub fn for_process(
    mut self,
    file: std::path::PathBuf,
    caller: Caller,
    chat: Option<String>,
  ) -> Self {
    self.active_file = file;
    self.caller = caller;
    self.chat = chat;
    self
  }

  /// Takes the record if it is a valid request of the channel and serves it on its own thread.
  /// Returns true when the record must **not** be forwarded to the WebView.
  pub fn intercept(self: &Arc<Self>, record: &Value) -> bool {
    let Some((id, text)) = channel_request(record, CHANNEL_PREFIX, &self.nonce) else {
      return false;
    };
    let this = self.clone();
    serve(self.write.clone(), id, text, move |req| this.dispatch(req));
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
      &Env {
        data: &self.data,
        active_file: &self.active_file,
        caller: self.caller,
        chat: self.chat.as_deref(),
        blank_env: &self.blank_env,
        secrets: &*self.secrets,
        oauth: &*self.oauth,
      },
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

/// Recognises a request on the private channel `prefix` of the pi process that was given `nonce`.
///
/// Returns pi's id of the request and its JSON text. `None` means the record is not for the shell
/// (or carries a wrong nonce) and follows the normal road to the WebView, which cancels it. Shared
/// with the permission gate (`permissions/gate.rs`), whose channel works the same way.
pub(crate) fn channel_request(
  record: &Value,
  prefix: &str,
  nonce: &str,
) -> Option<(String, String)> {
  if record["type"] != "extension_ui_request" || record["method"] != "input" {
    return None;
  }
  let sent = record["title"].as_str()?.strip_prefix(prefix)?;
  if !same_secret(sent, nonce) {
    log::warn!("a request on channel {prefix} carried the wrong nonce and was ignored");
    return None;
  }
  Some((record["id"].as_str()?.to_string(), record["placeholder"].as_str()?.to_string()))
}

/// Answers a channel request on its own thread: serving it may wait for the keychain or walk a
/// folder, and the stdout reader must keep draining. Always answers, because pi waits for it.
pub(crate) fn serve(
  write: Writer,
  id: String,
  text: String,
  handle: impl FnOnce(&Value) -> Value + Send + 'static,
) {
  thread::spawn(move || {
    let reply = match serde_json::from_str::<Value>(&text) {
      Ok(req) => handle(&req),
      Err(e) => fail(format!("invalid request: {e}")),
    };
    let response = json!({ "type": "extension_ui_response", "id": id, "value": reply.to_string() });
    if let Err(e) = write(&response) {
      log::warn!("cannot answer pi on a private channel: {e}");
    }
  });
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
  if pi.status(Lane::MAIN).busy {
    return Err(StoreError::new("mcp_busy", "wait for the answer in progress to finish"));
  }
  let timeout = if action == "login" { SIGN_IN_TIMEOUT } else { ACTION_TIMEOUT };
  tauri::async_runtime::spawn_blocking(move || {
    let (rid, rx) = bridge.begin();
    let command =
      json!({ "type": "prompt", "message": format!("/aion-mcp {action} {rid} {pi_name}") });
    let outcome = match bridge.send(&command) {
      Ok(()) => {
        rx.recv_timeout(timeout).map_err(|_| StoreError::new("mcp_timeout", "no answer from pi"))
      }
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
    Env {
      data: &d.0,
      active_file: Box::leak(Box::new(crate::layout::active_plugins_file(&d.0))),
      caller: Caller::Lane(Lane::MAIN),
      chat: None,
      blank_env: blank,
      secrets: s,
      oauth: o,
    }
  }

  /// Scenario: `active` returns only the servers of the active agent, with the keys of the providers
  /// blanked and the saved sign-in of remote servers; an unknown op is refused.
  #[test]
  fn active_lists_the_agents_servers() {
    let d = Tmp::new("bridge-active");
    plugin(&d);
    activate(&d, "any", &["web", "local"]);
    let (secrets, oauth) = (Fake::default(), Fake::default());
    oauth.set("plugin_acme_web", "saved").unwrap();
    let blank = vec!["OPENAI_API_KEY".to_string()];
    let out = handle(&env(&d, &blank, &secrets, &oauth), &json!({"op":"active","cwd":"/work"}));
    assert_eq!(out["ok"], true);
    let names: Vec<_> =
      out["servers"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["plugin_acme_web", "plugin_acme_local"]);
    assert_eq!(out["servers"][1]["config"]["env"]["OPENAI_API_KEY"], "");
    assert_eq!(out["oauth"]["plugin_acme_web"], "saved");
    // What the extension already holds is not read again.
    let again = handle(
      &env(&d, &blank, &secrets, &oauth),
      &json!({"op":"active","have":["plugin_acme_web"]}),
    );
    assert!(again["oauth"].as_object().unwrap().is_empty());
    assert_eq!(handle(&env(&d, &blank, &secrets, &oauth), &json!({"op":"nope"}))["ok"], false);
  }

  /// Scenario: the agent browser of the built-in plugin reaches pi with the shell's real address
  /// and token instead of the placeholder of `.mcp.json`, its tools declared directly and a timeout
  /// long enough for a sign-in, and no OAuth sign-in.
  #[test]
  fn builtin_browser_gets_the_real_endpoint() {
    let d = Tmp::new("bridge-browser");
    crate::plugins_builtin::write_builtin(&d.0.join("plugins")).unwrap();
    write(
      &d.0,
      "pi/aion/active-plugins.json",
      &json!({"version":1,"agent":"aion","skills":[],"servers":[{"plugin":"aion","server":"browser"}]})
        .to_string(),
    );
    crate::browser::mcp::ensure_test_endpoint();
    let (s, o) = (Fake::default(), Fake::default());
    let out = handle(&env(&d, &[], &s, &o), &json!({"op":"active"}));
    let server = &out["servers"][0];
    assert_eq!(server["name"], "browser");
    let (url, token) = crate::browser::mcp::endpoint().unwrap();
    let config = &server["config"];
    assert_eq!(config["url"], url);
    assert_eq!(config["headers"]["Authorization"], format!("Bearer {token}"));
    assert_eq!(config["exposure"], "direct");
    assert_eq!(config["timeout"].as_f64(), Some(1900.0));
    assert!(config.get("oauth").is_none());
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
    // Another pi process reads what was saved last.
    let load = || run(json!({"op":"oauth_load","name":"plugin_acme_web"}));
    assert_eq!(load()["oauth"]["plugin_acme_web"], "v");
    // A name that is not an installed server (for example another keychain entry) is refused.
    for name in ["ANTHROPIC_API_KEY", "anthropic", "plugin_ghost_x", "../x"] {
      assert_eq!(run(json!({"op":"oauth_save","name":name,"value":"v"}))["ok"], false, "{name}");
      assert_eq!(run(json!({"op":"oauth_remove","name":name}))["ok"], false, "{name}");
      assert_eq!(run(json!({"op":"oauth_load","name":name}))["ok"], false, "{name}");
    }
    assert_eq!(run(json!({"op":"oauth_remove","name":"plugin_acme_web"}))["ok"], true);
    assert!(o.get("plugin_acme_web").unwrap().is_none());
    assert_eq!(load(), json!({ "ok": true, "oauth": {} }));
    let huge = "x".repeat(MAX_OAUTH_VALUE + 1);
    assert_eq!(run(json!({"op":"oauth_save","name":"plugin_acme_web","value":huge}))["ok"], false);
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
    let write: Writer =
      Arc::new(move |v| tx.lock().unwrap().send(v.clone()).map_err(|e| e.to_string()));
    let stores = || -> SharedStore { Arc::new(SyncFake::default()) };
    (
      Arc::new(Bridge::new(
        nonce.into(),
        std::env::temp_dir().join("aion-bridge-none"),
        vec![],
        write,
        stores(),
        stores(),
      )),
      rx,
    )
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
    assert_eq!(
      (reply["type"].as_str(), reply["id"].as_str()),
      (Some("extension_ui_response"), Some("r1"))
    );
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
    assert!(b.intercept(&request(
      "aion-mcp:n",
      &json!({"op":"result","rid":rid,"ok":true,"message":"hi"})
    )));
    let got = results.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(got["message"], "hi");
    assert!(
      rx.recv_timeout(Duration::from_secs(5)).unwrap()["value"].as_str().unwrap().contains("true")
    );
    // After the action ended (or for an unknown id) nobody is waiting.
    b.end(&rid);
    assert!(b.intercept(&request("aion-mcp:n", &json!({"op":"result","rid":rid}))));
    assert!(
      rx.recv_timeout(Duration::from_secs(5)).unwrap()["value"].as_str().unwrap().contains("false")
    );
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
    let names =
      blank_env(&[("LLAMA_CPP_API_KEY".into(), "k".into()), ("OPENAI_API_KEY".into(), "k".into())]);
    assert!(names.contains(&"ANTHROPIC_API_KEY".to_string()));
    assert!(names.contains(&"LLAMA_CPP_API_KEY".to_string()));
    assert_eq!(names.iter().filter(|n| *n == "OPENAI_API_KEY").count(), 1);
  }
}
