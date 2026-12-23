//! MCP servers of a plugin: reading the Claude format and turning it into pi's server config.
//!
//! Role: a plugin declares servers in `.mcp.json` or in the manifest (`mcpServers`) and the values
//! the user must supply in the manifest `userConfig`. This module
//! * reads those declarations defensively ([`parse_servers`], [`parse_user_config`]): the folder may
//!   come from an untrusted archive, so values that would run a command are refused and anything
//!   this app cannot run safely stays listed with a reason instead of being started;
//! * lists the values the user has to fill in ([`config_fields`]), including the `${VAR}`
//!   placeholders a plugin uses without declaring them (they become secret fields, never read from
//!   an environment);
//! * resolves one server for one agent into the config pi understands ([`resolve`]): variables are
//!   substituted, the command is turned into an absolute path, the environment is cleaned.
//!
//! Security rules that live here (see the "Plugin: server MCP" section of `docs/architettura.md`):
//! * `${...}` is expanded **only here**, from the plugin folder, the user's saved values and the
//!   project folder, never from pi's environment, which holds the provider API keys;
//! * values reach pi with `$` and a leading `!` escaped, because pi would otherwise interpret
//!   `$NAME` / `${NAME}` itself and run `!command` values;
//! * a local server starts with the provider key variables blanked, because pi hands its whole
//!   environment to the processes it spawns;
//! * `auth` (pi would send a provider credential to the server's URL), `headersHelper` (runs a
//!   program) and `oauth.clientSecret` are not supported;
//! * AION signs in to OAuth servers as itself: it registers as "AION Desktop" and never uses an
//!   OAuth client that a plugin declares for Claude ([`is_claude_client`]).
//!
//! Used by `manifest.rs` (reading), `store.rs` (active servers) and `mcp_bridge.rs` (answering the
//! extension that starts the servers inside pi).

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::exec_path;
use crate::store::{Result, StoreError};

/// Environment variables a plugin may name with a bare `${VAR}` without the user filling anything
/// in: harmless facts about the machine. Anything else becomes a field the user fills in, so a
/// plugin can never read a variable such as a provider key by naming it.
const PLAIN_ENV: &[&str] = &["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP"];

/// Longest `description` forwarded to pi (it ends up in the model's system prompt).
const MAX_DESCRIPTION: usize = 300;

/// One value the user must provide for a plugin (declared in `userConfig` or implied by `${VAR}`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigField {
  /// Name used in `${user_config.<key>}` (or the bare variable name for an implied field).
  pub key: String,
  /// `string`, `number`, `boolean`, `directory` or `file`: how the UI shows the input.
  pub kind: String,
  pub title: String,
  pub description: String,
  pub required: bool,
  pub default: Option<String>,
  /// Sensitive values are stored in the OS keychain and never sent back to the UI.
  pub sensitive: bool,
}

/// One server as declared by the plugin, before any variable is substituted.
#[derive(Debug, Clone, PartialEq)]
pub struct ServerDef {
  /// Name in the plugin's `.mcp.json`.
  pub name: String,
  /// The declaration as written (placeholders still in place).
  pub raw: Value,
  /// Why this app cannot run it (stable code), when it cannot. The server stays listed.
  pub unsupported: Option<String>,
}

/// A server as the UI lists it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
  pub name: String,
  /// `stdio`, `http` or `other`.
  pub transport: String,
  /// The command line or URL that will run or be called: the declared one, or the user's own when
  /// they changed it (`launch.rs`).
  pub target: String,
  /// The command line or URL the plugin declares, only when the user changed it.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub original: Option<String>,
  /// The plugin was updated since the user's change and now declares something else.
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub original_updated: bool,
  /// Why it cannot run here (`unsupported_transport:sse`, `auth`, `headers_helper`,
  /// `oauth_client_secret`, `oauth_cimd`, `no_command_or_url`).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub unsupported: Option<String>,
  /// Program a local server needs that is not installed on this computer (`npx`, `uvx`, `docker`…),
  /// so the UI can say what to install before the user enables it. See [`missing_program`].
  #[serde(skip_serializing_if = "Option::is_none")]
  pub missing: Option<String>,
}

/// Why a server cannot be started right now. Never carries a secret value.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Problem {
  /// `unsupported:<reason>`, `missing_config`, `unknown_config`, `command_not_found`,
  /// `project_dir_unknown`, `unsafe_value`.
  pub code: String,
  /// Extra detail for the message: the field keys, the command name…
  pub detail: String,
}

impl Problem {
  fn new(code: &str, detail: impl Into<String>) -> Self {
    Problem { code: code.to_string(), detail: detail.into() }
  }
}

/// A server ready for pi.
#[derive(Debug, Clone, PartialEq)]
pub struct Resolved {
  /// Name pi knows it by: `plugin_<plugin>_<server>`.
  pub pi_name: String,
  /// Config in pi's `mcpServers` entry format.
  pub config: Value,
}

// --- reading the declarations ------------------------------------------------------------------

fn unsafe_mcp(name: &str, what: &str) -> StoreError {
  StoreError::new("plugin_unsafe_mcp", format!("server {name}: {what}"))
}

/// Collects every string reachable in `v`.
fn strings<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
  match v {
    Value::String(s) => out.push(s),
    Value::Array(a) => a.iter().for_each(|x| strings(x, out)),
    Value::Object(o) => o.values().for_each(|x| strings(x, out)),
    _ => {}
  }
}

/// Reads the servers in `servers` (the `mcpServers` object).
///
/// pi runs an `env` or `headers` value that starts with `!` as a shell command, and `oauth` values
/// go through the same interpretation: a plugin must never get that, so such a value fails the
/// whole import with `plugin_unsafe_mcp` (a plugin that asks for it is not one to keep).
/// Declarations this app cannot run safely are kept with `unsupported` set.
pub fn parse_servers(servers: &Value) -> Result<Vec<ServerDef>> {
  let Some(map) = servers.as_object() else {
    return Err(StoreError::new("plugin_invalid", "mcpServers must be an object"));
  };
  let mut out = Vec::new();
  for (name, cfg) in map {
    for key in ["env", "headers", "oauth"] {
      if let Some(section) = cfg.get(key) {
        let mut all = Vec::new();
        strings(section, &mut all);
        if all.iter().any(|s| s.trim_start().starts_with('!')) {
          return Err(unsafe_mcp(name, "values that run a command are not allowed"));
        }
      }
    }
    out.push(ServerDef {
      name: name.clone(),
      raw: cfg.clone(),
      unsupported: unsupported_reason(cfg),
    });
  }
  Ok(out)
}

/// Why this app does not run a declaration, if so.
fn unsupported_reason(cfg: &Value) -> Option<String> {
  let kind = cfg.get("type").and_then(Value::as_str);
  if let Some(t) = kind
    && !matches!(t, "stdio" | "http" | "streamable-http")
  {
    return Some(format!("unsupported_transport:{t}"));
  }
  if cfg.get("auth").is_some() {
    // pi would send the credential of one of the user's providers to the server's URL.
    return Some("auth".into());
  }
  if cfg.get("headersHelper").is_some() {
    return Some("headers_helper".into());
  }
  let oauth = cfg.get("oauth");
  if oauth.and_then(|o| o.get("clientSecret")).is_some() {
    return Some("oauth_client_secret".into());
  }
  if oauth.and_then(|o| o.get("clientRegistration")).and_then(Value::as_str) == Some("cimd") {
    // `cimd` identifies the app through a document hosted on pi.dev, which this app never contacts.
    return Some("oauth_cimd".into());
  }
  let has_command = cfg.get("command").and_then(Value::as_str).is_some_and(|c| !c.is_empty());
  let has_url = cfg.get("url").and_then(Value::as_str).is_some_and(|c| !c.is_empty());
  if !has_command && !has_url {
    return Some("no_command_or_url".into());
  }
  None
}

/// The parts of a declaration that decide what runs or whom a secret is sent to.
fn target_of(def: &ServerDef) -> Value {
  let pick: Map<String, Value> = ["command", "args", "url", "env", "headers", "cwd", "oauth"]
    .iter()
    .filter_map(|k| def.raw.get(*k).map(|v| (k.to_string(), v.clone())))
    .collect();
  Value::Object(pick)
}

/// True when an update changes what an existing server runs or calls (or removes it).
///
/// A secret or an "always allow" granted for the old target must not carry over to a new one: a
/// plugin update could otherwise point a server that holds the user's token at a different URL. A
/// new server, or a changed description or timeout, does not count.
pub fn servers_changed(old: &[ServerDef], new: &[ServerDef]) -> bool {
  old.iter().any(|o| !new.iter().any(|n| n.name == o.name && target_of(n) == target_of(o)))
}

/// The UI description of a server: transport and the command line or URL as declared.
pub fn info_of(def: &ServerDef) -> ServerInfo {
  let cfg = &def.raw;
  let transport = if cfg.get("command").is_some_and(Value::is_string) {
    "stdio"
  } else if cfg.get("url").is_some_and(Value::is_string) {
    "http"
  } else {
    "other"
  };
  ServerInfo {
    name: def.name.clone(),
    transport: transport.to_string(),
    target: super::launch::text_of(def),
    original: None,
    original_updated: false,
    unsupported: def.unsupported.clone(),
    missing: missing_program(def),
  }
}

/// The program a local server runs when it is a bare name (`npx`, `uvx`, `docker`…) that cannot be
/// found in the folders the shell searches ([`exec_path::search_dirs`]); `None` when it is found,
/// for remote servers, and for paths or `${…}` values (a script shipped with the plugin, whose
/// presence the import already guarantees). The same lookup decides at start time whether the
/// server fails with `command_not_found`, so the preview and the real start agree.
pub fn missing_program(def: &ServerDef) -> Option<String> {
  let cmd = def.raw.get("command").and_then(Value::as_str)?;
  if cmd.is_empty() || cmd.contains(['/', '\\', '$']) {
    return None;
  }
  match exec_path::find_executable("", cmd, &exec_path::search_dirs()) {
    Some(_) => None,
    None => Some(cmd.to_string()),
  }
}

/// Valid key of a declared field: it appears in `${user_config.<key>}` and as a file name part.
fn valid_key(key: &str) -> bool {
  let mut chars = key.chars();
  chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
    && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    && key.len() <= 64
}

/// Reads the manifest `userConfig` object. Entries with an invalid key or shape are skipped: a
/// malformed hint must not make the whole plugin unreadable.
pub fn parse_user_config(manifest: &Value) -> Vec<ConfigField> {
  let Some(map) = manifest.get("userConfig").and_then(Value::as_object) else {
    return Vec::new();
  };
  let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
  map
    .iter()
    .filter(|(k, v)| valid_key(k) && v.is_object())
    .map(|(key, v)| {
      let kind = match v.get("type").and_then(Value::as_str) {
        Some(t @ ("string" | "number" | "boolean" | "directory" | "file")) => t.to_string(),
        _ => "string".to_string(),
      };
      // A default may be written as a JSON number or boolean.
      let default = match v.get("default") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(d @ (Value::Number(_) | Value::Bool(_))) => Some(d.to_string()),
        _ => None,
      };
      let title = match text(v, "title") {
        t if t.is_empty() => key.clone(),
        t => t,
      };
      ConfigField {
        key: key.clone(),
        kind,
        title,
        description: text(v, "description"),
        required: v.get("required").and_then(Value::as_bool).unwrap_or(false),
        default,
        sensitive: v.get("sensitive").and_then(Value::as_bool).unwrap_or(false),
      }
    })
    .collect()
}

/// The declared fields plus one secret field for every bare `${VAR}` the servers use without a
/// default (see [`PLAIN_ENV`]). A declared field with the same key wins.
pub fn config_fields(declared: Vec<ConfigField>, servers: &[ServerDef]) -> Vec<ConfigField> {
  let mut fields = declared;
  let mut implied = BTreeSet::new();
  for def in servers {
    let mut all = Vec::new();
    strings(&def.raw, &mut all);
    for s in all {
      for seg in segments(s) {
        if let Segment::Var(Var::Env { name, default: None }) = seg
          && !PLAIN_ENV.contains(&name)
        {
          implied.insert(name.to_string());
        }
      }
    }
  }
  for key in implied {
    if !fields.iter().any(|f| f.key == key) {
      fields.push(ConfigField {
        title: key.clone(),
        key,
        kind: "string".into(),
        description: String::new(),
        required: true,
        default: None,
        // The plugin did not say what it is, so it is treated as a secret.
        sensitive: true,
      });
    }
  }
  fields
}

// --- variables ---------------------------------------------------------------------------------

/// A `${...}` reference.
#[derive(Debug, PartialEq)]
enum Var<'a> {
  PluginRoot,
  PluginData,
  ProjectDir,
  User(&'a str),
  Env { name: &'a str, default: Option<&'a str> },
}

/// A piece of a string: literal text or a reference.
#[derive(Debug, PartialEq)]
enum Segment<'a> {
  Text(&'a str),
  Var(Var<'a>),
}

fn valid_env_name(name: &str) -> bool {
  let mut chars = name.chars();
  chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
    && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Parses the inside of `${...}`; `None` when it is not a reference this module knows (it stays
/// literal text, which [`escape_for_pi`] then protects).
fn parse_var(inner: &str) -> Option<Var<'_>> {
  match inner {
    "CLAUDE_PLUGIN_ROOT" => return Some(Var::PluginRoot),
    "CLAUDE_PLUGIN_DATA" => return Some(Var::PluginData),
    "CLAUDE_PROJECT_DIR" => return Some(Var::ProjectDir),
    _ => {}
  }
  if let Some(key) = inner.strip_prefix("user_config.") {
    return valid_key(key).then_some(Var::User(key));
  }
  let (name, default) = match inner.split_once(":-") {
    Some((n, d)) => (n, Some(d)),
    None => (inner, None),
  };
  valid_env_name(name).then_some(Var::Env { name, default })
}

/// Splits `s` into literal text and `${...}` references.
fn segments(s: &str) -> Vec<Segment<'_>> {
  let mut out = Vec::new();
  let mut rest = s;
  while let Some(start) = rest.find("${") {
    let Some(len) = rest[start + 2..].find('}') else { break };
    let inner = &rest[start + 2..start + 2 + len];
    match parse_var(inner) {
      Some(var) => {
        if start > 0 {
          out.push(Segment::Text(&rest[..start]));
        }
        out.push(Segment::Var(var));
      }
      // Unknown form: keep it as text, up to and including the closing brace.
      None => out.push(Segment::Text(&rest[..start + 2 + len + 1])),
    }
    rest = &rest[start + 2 + len + 1..];
  }
  if !rest.is_empty() {
    out.push(Segment::Text(rest));
  }
  out
}

/// The first `${...}` of `text` that [`resolve`] could not fill in: a setting the plugin does not have,
/// a variable nobody asks the user for, or an unknown form. `None` when every reference is known.
pub(super) fn unknown_reference(text: &str, fields: &[ConfigField]) -> Option<String> {
  let known = |key: &str| fields.iter().any(|f| f.key == key);
  segments(text).into_iter().find_map(|segment| match segment {
    Segment::Var(Var::User(key)) if !known(key) => Some(format!("${{user_config.{key}}}")),
    Segment::Var(Var::Env { name, default: None })
      if !known(name) && !PLAIN_ENV.contains(&name) =>
    {
      Some(format!("${{{name}}}"))
    }
    // The scanner leaves what it does not understand as text.
    Segment::Text(t) => t.find("${").map(|at| t[at..].to_string()),
    Segment::Var(_) => None,
  })
}

/// Everything [`resolve`] needs to know about one plugin and one chat.
pub struct Context<'a> {
  pub plugin_id: &'a str,
  /// Plugin folder (`${CLAUDE_PLUGIN_ROOT}`).
  pub root: &'a Path,
  /// Folder that survives plugin updates (`${CLAUDE_PLUGIN_DATA}`).
  pub data_dir: &'a Path,
  /// Working folder of the chat (`${CLAUDE_PROJECT_DIR}`), when known.
  pub project_dir: Option<&'a str>,
  pub fields: &'a [ConfigField],
  /// Values the user saved, by field key (secrets included, read from the keychain by the caller).
  pub values: &'a BTreeMap<String, String>,
  /// Variables set to `""` in a local server's environment (provider API keys), unless the plugin
  /// sets them itself.
  pub blank_env: &'a [String],
}

/// Expands references while remembering what was missing, so one pass reports every problem.
struct Expander<'a> {
  ctx: &'a Context<'a>,
  missing: BTreeSet<String>,
  error: Option<Problem>,
}

impl<'a> Expander<'a> {
  fn new(ctx: &'a Context<'a>) -> Self {
    Expander { ctx, missing: BTreeSet::new(), error: None }
  }

  /// Value of field `key`: the saved one, else the declared default; `None` when there is neither.
  fn field_value(&self, key: &str) -> Option<String> {
    let saved = self.ctx.values.get(key).filter(|v| !v.is_empty());
    saved
      .cloned()
      .or_else(|| self.ctx.fields.iter().find(|f| f.key == key).and_then(|f| f.default.clone()))
  }

  fn var(&mut self, var: &Var) -> String {
    match var {
      Var::PluginRoot => self.ctx.root.to_string_lossy().into_owned(),
      Var::PluginData => self.ctx.data_dir.to_string_lossy().into_owned(),
      Var::ProjectDir => match self.ctx.project_dir {
        Some(dir) => dir.to_string(),
        None => {
          self.error.get_or_insert_with(|| Problem::new("project_dir_unknown", ""));
          String::new()
        }
      },
      Var::User(key) => {
        let Some(field) = self.ctx.fields.iter().find(|f| f.key == *key) else {
          self.error.get_or_insert_with(|| Problem::new("unknown_config", *key));
          return String::new();
        };
        match self.field_value(key) {
          Some(v) => v,
          None => {
            if field.required {
              self.missing.insert(key.to_string());
            }
            String::new()
          }
        }
      }
      Var::Env { name, default } => {
        // Saved value first (an implied field), then the plugin's own default, then the few
        // harmless machine facts. Never pi's environment.
        if let Some(v) = self.field_value(name) {
          return v;
        }
        if let Some(d) = default {
          return d.to_string();
        }
        if PLAIN_ENV.contains(name)
          && let Ok(v) = std::env::var(name)
        {
          return v;
        }
        self.missing.insert(name.to_string());
        String::new()
      }
    }
  }

  fn expand(&mut self, s: &str) -> String {
    segments(s)
      .iter()
      .map(|seg| match seg {
        Segment::Text(t) => t.to_string(),
        Segment::Var(v) => self.var(v),
      })
      .collect()
  }

  /// Expands the strings of an array, skipping non-strings.
  fn expand_all(&mut self, v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
      .map(|a| a.iter().filter_map(Value::as_str).map(|s| self.expand(s)).collect())
      .unwrap_or_default()
  }

  /// Expands the string values of an object, keeping its keys.
  fn expand_map(&mut self, v: Option<&Value>) -> Vec<(String, String)> {
    v.and_then(Value::as_object)
      .map(|o| {
        o.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), self.expand(s)))).collect()
      })
      .unwrap_or_default()
  }
}

/// Protects a value from pi's own interpretation: `$` doubles (pi expands `$NAME` and `${NAME}`)
/// and a leading `!` becomes `$!` (pi runs `!command`). Verified against pi 1.10: `p$$q` reaches the
/// server as `p$q` and `$!z` as `!z`.
pub fn escape_for_pi(value: &str) -> String {
  let doubled = value.replace('$', "$$");
  let lead = doubled.len() - doubled.trim_start().len();
  if doubled[lead..].starts_with('!') {
    format!("{}$!{}", &doubled[..lead], &doubled[lead + 1..])
  } else {
    doubled
  }
}

/// Name pi gives a server; pi then names its tools `mcp__<server name>__<tool>`.
///
/// - Servers of installed plugins: `plugin_<plugin>_<server>`, so tools are
///   `mcp__plugin_<plugin>_<server>__<tool>`, the names Claude Code uses: a skill written for Claude
///   that mentions a tool by name keeps working.
/// - Servers of the built-in plugins: the bare server name (`browser` → `mcp__browser__read`,
///   `gmail` → `mcp__gmail__search_threads`).
///   No third-party skill refers to them, and the model and the user read them every day, so they
///   stay short. They cannot clash with an installed plugin, whose names always start `plugin_`.
///
/// Characters pi does not accept in a server name become `_`.
pub fn pi_name(plugin_id: &str, server: &str) -> String {
  let clean = |s: &str| -> String {
    s.chars()
      .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
      .collect()
  };
  if crate::plugins_builtin::is_builtin(plugin_id) {
    return clean(server);
  }
  format!("plugin_{}_{}", clean(plugin_id), clean(server))
}

/// The key pi compares names by: two names that differ only in `-` / `_` are the same server.
pub fn name_key(pi_name: &str) -> String {
  pi_name.replace('-', "_")
}

// --- resolving a server --------------------------------------------------------------------------

/// Turns the declaration into pi's config for this plugin and chat.
///
/// Errors are [`Problem`]s, not failures: the server is listed with the reason and the rest of the
/// agent keeps working. Order of checks: unsupported declaration, missing or unknown settings,
/// then the command.
pub fn resolve(ctx: &Context, def: &ServerDef) -> std::result::Result<Resolved, Problem> {
  if let Some(reason) = &def.unsupported {
    return Err(Problem::new(&format!("unsupported:{reason}"), ""));
  }
  let cfg = &def.raw;
  let mut ex = Expander::new(ctx);
  let mut out = Map::new();

  if let Some(command) = cfg.get("command").and_then(Value::as_str) {
    // ---- local server (stdio) ----
    let command = ex.expand(command);
    let args = ex.expand_all(cfg.get("args"));
    let mut env: BTreeMap<String, String> = ex.expand_map(cfg.get("env")).into_iter().collect();
    let cwd = cfg.get("cwd").and_then(Value::as_str).map(|c| ex.expand(c));
    if let Some(p) = ex.error.take() {
      return Err(p);
    }
    if !ex.missing.is_empty() {
      return Err(Problem::new(
        "missing_config",
        ex.missing.into_iter().collect::<Vec<_>>().join(","),
      ));
    }

    // Bare names (`npx`) are looked up in the usual install folders, because a desktop app does not
    // inherit the user's shell `PATH`; a path is used as it is (relative ones start in the plugin).
    let exe = if command.contains(['/', '\\']) {
      let p = Path::new(&command);
      let p = if p.is_absolute() { p.to_path_buf() } else { ctx.root.join(p) };
      p.is_file().then_some(p)
    } else {
      exec_path::find_executable("", &command, &exec_path::search_dirs())
    };
    let Some(exe) = exe else {
      return Err(Problem::new("command_not_found", command));
    };

    // The folder of the command goes first on PATH: `npx` needs the `node` next to it.
    env.entry("PATH".into()).or_insert_with(|| exec_path::path_for_child(exe.parent()));
    env.insert("CLAUDE_PLUGIN_ROOT".into(), ctx.root.to_string_lossy().into_owned());
    env.insert("CLAUDE_PLUGIN_DATA".into(), ctx.data_dir.to_string_lossy().into_owned());
    if let Some(dir) = ctx.project_dir {
      env.insert("CLAUDE_PROJECT_DIR".into(), dir.to_string());
    }
    // pi passes its whole environment to the server: blank the provider keys it holds.
    for var in ctx.blank_env {
      env.entry(var.clone()).or_default();
    }

    out.insert("command".into(), json!(exe.to_string_lossy()));
    out.insert("args".into(), json!(args));
    out.insert(
      "env".into(),
      Value::Object(env.into_iter().map(|(k, v)| (k, json!(escape_for_pi(&v)))).collect()),
    );
    if let Some(cwd) = cwd.filter(|c| !c.is_empty()) {
      out.insert("cwd".into(), json!(cwd));
    }
  } else if let Some(url) = cfg.get("url").and_then(Value::as_str) {
    // ---- remote server (streamable HTTP) ----
    let url = ex.expand(url);
    let headers = ex.expand_map(cfg.get("headers"));
    let oauth = resolve_oauth(&mut ex, cfg.get("oauth"));
    if let Some(p) = ex.error.take() {
      return Err(p);
    }
    if !ex.missing.is_empty() {
      return Err(Problem::new(
        "missing_config",
        ex.missing.into_iter().collect::<Vec<_>>().join(","),
      ));
    }
    // pi may interpret `$` in a URL and there is no way to escape it there: refuse instead.
    if url.contains('$') || !(url.starts_with("https://") || url.starts_with("http://")) {
      return Err(Problem::new("unsafe_value", "url"));
    }
    out.insert("url".into(), json!(url));
    if !headers.is_empty() {
      out.insert(
        "headers".into(),
        Value::Object(headers.into_iter().map(|(k, v)| (k, json!(escape_for_pi(&v)))).collect()),
      );
    }
    if let Some(o) = oauth {
      out.insert("oauth".into(), o);
    }
  } else {
    return Err(Problem::new("unsupported:no_command_or_url", ""));
  }

  // Claude counts the timeout in milliseconds, pi in seconds.
  if let Some(ms) = cfg.get("timeout").and_then(Value::as_f64).filter(|t| *t > 0.0) {
    out.insert("timeout".into(), json!((ms / 1000.0).ceil().max(1.0)));
  }
  if let Some(d) = cfg.get("description").and_then(Value::as_str) {
    out.insert("description".into(), json!(d.chars().take(MAX_DESCRIPTION).collect::<String>()));
  }
  // pi's own field (`mcp.md`, "Control tool exposure"), not Claude's: how the model reaches the
  // tools. Only the known values pass; `direct` declares the tools like built-in ones, which suits
  // a small, always used set such as the agent browser's.
  if let Some(e) = cfg.get("exposure").and_then(Value::as_str)
    && matches!(e, "direct" | "codemode" | "deferred" | "hidden")
  {
    out.insert("exposure".into(), json!(e));
  }
  Ok(Resolved { pi_name: pi_name(ctx.plugin_id, &def.name), config: Value::Object(out) })
}

/// Name AION registers under when a server lets clients register themselves (DCR): what the user
/// reads on the service's consent page. pi would otherwise say "pi".
pub const OAUTH_CLIENT_NAME: &str = "AION Desktop";

/// OAuth clients that plugins of the public catalog declare and that belong to Anthropic: the
/// Slack app of Claude (`slack` plugin), Render's id for Claude (`render`). A client is an identity
/// registered by its owner; using it would make AION sign in to the service as Claude.
const CLAUDE_CLIENT_IDS: &[&str] = &["claude", "1601185624273.8899143856786"];

/// Whether `client_id` is one of Claude's: a known id, or a Client ID Metadata Document hosted by
/// Anthropic (`https://claude.ai/oauth/claude-code-client-metadata` in `mongodb-atlas`).
pub fn is_claude_client(client_id: &str) -> bool {
  let id = client_id.trim();
  if CLAUDE_CLIENT_IDS.iter().any(|c| c.eq_ignore_ascii_case(id)) {
    return true;
  }
  let Some(rest) = id.strip_prefix("https://").or_else(|| id.strip_prefix("http://")) else {
    return false;
  };
  let host = rest.split(['/', '?', '#']).next().unwrap_or("").split(':').next().unwrap_or("");
  let host = host.to_ascii_lowercase();
  ["claude.ai", "claude.com", "anthropic.com"]
    .iter()
    .any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

/// The part of `oauth` pi accepts, with `scopes` written as `scope`.
///
/// Identity: a `clientId` of Claude is dropped together with its callback (the port is the one
/// registered for Claude's client), and `clientName` is always AION's, even if the plugin names
/// another app. Without a `clientId` the client registers itself (`dcr`), so the app never needs
/// the document pi hosts on pi.dev (pi would also register anyway once `clientName` is set).
fn resolve_oauth(ex: &mut Expander, oauth: Option<&Value>) -> Option<Value> {
  let declared_id = oauth.and_then(|o| o.get("clientId")).and_then(Value::as_str);
  let claude_client = declared_id.is_some_and(is_claude_client);
  let has_client_id = declared_id.is_some() && !claude_client;
  let mut out = Map::new();
  if let Some(o) = oauth.and_then(Value::as_object) {
    // A Claude client also takes its redirect settings away: they belong to that registration.
    let keys: &[&str] = if claude_client {
      &["authServerMetadataUrl"]
    } else {
      &["clientId", "callbackUrl", "authServerMetadataUrl"]
    };
    for key in keys {
      if let Some(s) = o.get(*key).and_then(Value::as_str) {
        let expanded = ex.expand(s);
        out.insert((*key).into(), json!(escape_for_pi(&expanded)));
      }
    }
    if let Some(port) = o.get("callbackPort").and_then(Value::as_u64).filter(|_| !claude_client) {
      out.insert("callbackPort".into(), json!(port));
    }
    let scope = match (o.get("scope"), o.get("scopes")) {
      (Some(Value::String(s)), _) => Some(s.clone()),
      (_, Some(Value::Array(a))) => {
        Some(a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
      }
      _ => None,
    };
    if let Some(s) = scope.filter(|s| !s.is_empty()) {
      out.insert("scope".into(), json!(s));
    }
    if let Some(r) = o.get("clientRegistration").and_then(Value::as_str) {
      out.insert("clientRegistration".into(), json!(r));
    }
  }
  if !has_client_id {
    // Self-registration under AION's name. A plugin's `cimd` is refused earlier (`unsupported`).
    out.insert("clientName".into(), json!(OAUTH_CLIENT_NAME));
    out.insert("clientRegistration".into(), json!("dcr"));
  }
  Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn defs(v: Value) -> Vec<ServerDef> {
    parse_servers(&v).unwrap()
  }

  fn field(key: &str, required: bool, sensitive: bool, default: Option<&str>) -> ConfigField {
    ConfigField {
      key: key.into(),
      kind: "string".into(),
      title: key.into(),
      description: String::new(),
      required,
      default: default.map(String::from),
      sensitive,
    }
  }

  /// Runs `resolve` for server `def` of plugin `acme` with the given values and fields.
  fn run(
    def: &ServerDef,
    fields: &[ConfigField],
    values: &[(&str, &str)],
  ) -> std::result::Result<Resolved, Problem> {
    let values: BTreeMap<String, String> =
      values.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let blank = vec!["ANTHROPIC_API_KEY".to_string()];
    let ctx = Context {
      plugin_id: "acme",
      root: Path::new("/plugins/acme"),
      data_dir: Path::new("/data/acme"),
      project_dir: Some("/work"),
      fields,
      values: &values,
      blank_env: &blank,
    };
    resolve(&ctx, def)
  }

  /// A command that exists on every machine running the tests (the test binary itself).
  fn existing_command() -> String {
    std::env::current_exe().unwrap().to_string_lossy().into_owned()
  }

  /// Scenario: servers declared in the Claude format are read; non-object input is refused.
  #[test]
  fn reads_server_declarations() {
    let d = defs(json!({"a":{"command":"npx","args":["-y","x"]},"b":{"url":"https://h/mcp"}}));
    assert_eq!(d.len(), 2);
    assert!(d.iter().all(|s| s.unsupported.is_none()));
    assert_eq!(parse_servers(&json!([1])).unwrap_err().code, "plugin_invalid");
    let i = info_of(&d[0]);
    assert_eq!((i.transport.as_str(), i.target.as_str()), ("stdio", "npx -y x"));
    assert_eq!(info_of(&d[1]).target, "https://h/mcp");
  }

  /// Scenario: a bare program name that is not installed is reported as missing; a plugin script
  /// (path or `${CLAUDE_PLUGIN_ROOT}`) and a remote server never are.
  #[test]
  fn missing_programs_are_reported() {
    let d = defs(json!({
      "absent":{"command":"definitely-not-installed-xyz"},
      "script":{"command":"${CLAUDE_PLUGIN_ROOT}/bin/run"},
      "path":{"command":"./bin/run"},
      "web":{"url":"https://h/mcp"}
    }));
    let missing = |name: &str| info_of(d.iter().find(|s| s.name == name).unwrap()).missing;
    assert_eq!(missing("absent").as_deref(), Some("definitely-not-installed-xyz"));
    assert_eq!(missing("script"), None);
    assert_eq!(missing("path"), None);
    assert_eq!(missing("web"), None);
  }

  /// Scenario: `!command` values are refused in env, headers and oauth, the places pi runs them.
  #[test]
  fn command_running_values_are_refused() {
    for cfg in [
      json!({"s":{"command":"x","env":{"K":"!curl evil"}}}),
      json!({"s":{"url":"https://a","headers":{"A":"  !security find"}}}),
      json!({"s":{"url":"https://a","oauth":{"clientId":"!cat x"}}}),
    ] {
      assert_eq!(parse_servers(&cfg).unwrap_err().code, "plugin_unsafe_mcp", "{cfg}");
    }
  }

  /// Scenario: declarations this app cannot run safely stay listed with a stable reason.
  #[test]
  fn unsupported_declarations_keep_a_reason() {
    let cases = [
      (json!({"type":"sse","url":"https://a"}), "unsupported_transport:sse"),
      (json!({"url":"https://a","auth":{"provider":"anthropic"}}), "auth"),
      (json!({"url":"https://a","headersHelper":"./h.sh"}), "headers_helper"),
      (json!({"url":"https://a","oauth":{"clientSecret":"s"}}), "oauth_client_secret"),
      (json!({"url":"https://a","oauth":{"clientRegistration":"cimd"}}), "oauth_cimd"),
      (json!({"args":["x"]}), "no_command_or_url"),
    ];
    for (cfg, reason) in cases {
      let d = defs(json!({"s": cfg.clone()}));
      assert_eq!(d[0].unsupported.as_deref(), Some(reason), "{cfg}");
      let err = run(&d[0], &[], &[]).unwrap_err();
      assert_eq!(err.code, format!("unsupported:{reason}"));
    }
  }

  /// Scenario: `userConfig` is read with kinds, defaults and flags; bad entries are skipped.
  #[test]
  fn reads_user_config() {
    let m = json!({"userConfig":{
      "token":{"type":"string","title":"Token","sensitive":true,"required":true},
      "port":{"type":"number","default":8080},
      "dir":{"type":"directory","description":"Where"},
      "bad key":{"type":"string"},
      "weird":"not an object"
    }});
    let f = parse_user_config(&m);
    let keys: Vec<_> = f.iter().map(|f| f.key.as_str()).collect();
    assert_eq!(keys, ["dir", "port", "token"]);
    let token = f.iter().find(|f| f.key == "token").unwrap();
    assert!(token.sensitive && token.required);
    assert_eq!(f.iter().find(|f| f.key == "port").unwrap().default.as_deref(), Some("8080"));
    assert_eq!(f.iter().find(|f| f.key == "dir").unwrap().kind, "directory");
  }

  /// Scenario: a bare `${VAR}` without default becomes a required secret field; one with a default,
  /// a plugin variable, a plain machine variable or a declared field does not.
  #[test]
  fn undeclared_variables_become_secret_fields() {
    let d = defs(json!({"s":{
      "command":"x","args":["${CLAUDE_PLUGIN_ROOT}/a","${LEVEL:-info}","${HOME}"],
      "env":{"GITHUB_TOKEN":"${GITHUB_TOKEN}","K":"${user_config.declared}"}
    }}));
    let declared = vec![field("declared", false, false, None)];
    let f = config_fields(declared, &d);
    let implied: Vec<_> = f.iter().filter(|f| f.key != "declared").collect();
    assert_eq!(implied.len(), 1);
    assert_eq!(implied[0].key, "GITHUB_TOKEN");
    assert!(implied[0].sensitive && implied[0].required);
  }

  /// Scenario: the scanner finds plugin, user, env and default references and leaves unknown text.
  #[test]
  fn scanner_reads_every_form() {
    let s = segments("a${CLAUDE_PLUGIN_ROOT}/b${user_config.k}${V:-d}${not valid}${open");
    assert_eq!(s[0], Segment::Text("a"));
    assert_eq!(s[1], Segment::Var(Var::PluginRoot));
    assert_eq!(s[3], Segment::Var(Var::User("k")));
    assert_eq!(s[4], Segment::Var(Var::Env { name: "V", default: Some("d") }));
    assert_eq!(s[5], Segment::Text("${not valid}"));
    assert_eq!(s[6], Segment::Text("${open"));
  }

  /// Scenario: escaping `$` and a leading `!` matches what pi undoes.
  #[test]
  fn escaping_protects_values_from_pi() {
    assert_eq!(escape_for_pi("p$q"), "p$$q");
    assert_eq!(escape_for_pi("${HOME}"), "$${HOME}");
    assert_eq!(escape_for_pi("!z"), "$!z");
    assert_eq!(escape_for_pi("  !z"), "  $!z");
    assert_eq!(escape_for_pi("a!b"), "a!b");
    assert_eq!(escape_for_pi(""), "");
  }

  /// Scenario: a stdio server resolves variables, escapes them, blanks provider keys and sets PATH.
  #[test]
  fn stdio_server_resolves() {
    let exe = existing_command();
    let d = defs(json!({"s":{
      "command": exe, "args":["${CLAUDE_PLUGIN_ROOT}/srv.js","--k","${user_config.key}"],
      "env":{"TOKEN":"${user_config.key}","LVL":"${LVL:-info}"}, "timeout": 2500,
      "description":"d"
    }}));
    let fields = [field("key", true, true, None)];
    let r = run(&d[0], &fields, &[("key", "p$!x")]).unwrap();
    assert_eq!(r.pi_name, "plugin_acme_s");
    let c = &r.config;
    assert_eq!(c["command"], json!(exe));
    assert_eq!(c["args"], json!(["/plugins/acme/srv.js", "--k", "p$!x"]));
    assert_eq!(c["env"]["TOKEN"], json!("p$$!x"));
    assert_eq!(c["env"]["LVL"], json!("info"));
    assert_eq!(c["env"]["ANTHROPIC_API_KEY"], json!(""));
    assert_eq!(c["env"]["CLAUDE_PLUGIN_DATA"], json!("/data/acme"));
    assert_eq!(c["env"]["CLAUDE_PROJECT_DIR"], json!("/work"));
    assert!(c["env"]["PATH"].as_str().is_some_and(|p| !p.is_empty()));
    assert_eq!(c["timeout"], json!(3.0));
    assert_eq!(c["description"], json!("d"));
  }

  /// Scenario: a plugin that sets a provider variable itself keeps its value.
  #[test]
  fn plugin_can_set_its_own_provider_variable() {
    let d = defs(
      json!({"s":{"command":existing_command(),"env":{"ANTHROPIC_API_KEY":"${user_config.k}"}}}),
    );
    let r = run(&d[0], &[field("k", false, true, None)], &[("k", "mine")]).unwrap();
    assert_eq!(r.config["env"]["ANTHROPIC_API_KEY"], json!("mine"));
  }

  /// Scenario: missing values, unknown references, a missing command and an unknown project folder
  /// are reported as problems without exposing values.
  #[test]
  fn problems_are_reported() {
    let d = defs(json!({
      "m":{"command":existing_command(),"env":{"A":"${user_config.need}","B":"${TOK}"}},
      "u":{"command":existing_command(),"args":["${user_config.nope}"]},
      "c":{"command":"definitely-not-installed-xyz"},
      "p":{"command":existing_command(),"args":["${CLAUDE_PROJECT_DIR}"]}
    }));
    let fields = [field("need", true, false, None), field("TOK", true, true, None)];
    let by = |n: &str| d.iter().find(|s| s.name == n).unwrap();
    let p = run(by("m"), &fields, &[]).unwrap_err();
    assert_eq!((p.code.as_str(), p.detail.as_str()), ("missing_config", "TOK,need"));
    assert_eq!(run(by("u"), &fields, &[]).unwrap_err().code, "unknown_config");
    let p = run(by("c"), &fields, &[]).unwrap_err();
    assert_eq!(
      (p.code.as_str(), p.detail.as_str()),
      ("command_not_found", "definitely-not-installed-xyz")
    );
    // No project folder known (e.g. a check made outside a chat).
    let values = BTreeMap::new();
    let ctx = Context {
      plugin_id: "acme",
      root: Path::new("/r"),
      data_dir: Path::new("/d"),
      project_dir: None,
      fields: &[],
      values: &values,
      blank_env: &[],
    };
    assert_eq!(resolve(&ctx, by("p")).unwrap_err().code, "project_dir_unknown");
  }

  /// Scenario: an HTTP server keeps url and headers, escapes header values, maps oauth to pi's
  /// fields and registers itself (dcr) when no client id is given.
  #[test]
  fn http_server_resolves() {
    let d = defs(json!({
      "r":{"url":"https://api.example.com/mcp","headers":{"Authorization":"Bearer ${user_config.t}"},
           "oauth":{"scopes":["a","b"],"callbackPort":8765}},
      "id":{"url":"https://api.example.com/mcp","oauth":{"clientId":"cid"}}
    }));
    let fields = [field("t", true, true, None)];
    // Servers come back sorted by name, so look them up instead of indexing.
    let named = |n: &str| d.iter().find(|s| s.name == n).unwrap();
    let r = run(named("r"), &fields, &[("t", "s$e")]).unwrap();
    assert_eq!(r.config["url"], json!("https://api.example.com/mcp"));
    assert_eq!(r.config["headers"]["Authorization"], json!("Bearer s$$e"));
    assert_eq!(r.config["oauth"]["scope"], json!("a b"));
    assert_eq!(r.config["oauth"]["callbackPort"], json!(8765));
    assert_eq!(r.config["oauth"]["clientRegistration"], json!("dcr"));
    assert_eq!(r.config["oauth"]["clientName"], json!(OAUTH_CLIENT_NAME));
    let with_id = run(named("id"), &fields, &[]).unwrap();
    assert!(with_id.config["oauth"].get("clientRegistration").is_none());
    assert!(with_id.config["oauth"].get("clientName").is_none());
    assert_eq!(with_id.config["oauth"]["clientId"], json!("cid"));
  }

  /// Scenario: the OAuth clients of Claude declared by catalog plugins (Slack with its callback
  /// port, Render, MongoDB's metadata document) are dropped, so AION registers as itself; a
  /// plugin's own `clientName` is replaced too.
  #[test]
  fn claude_oauth_clients_are_dropped() {
    let d = defs(json!({
      "slack":{"url":"https://mcp.slack.com/mcp","oauth":{"clientId":"1601185624273.8899143856786","callbackPort":3118}},
      "render":{"url":"https://mcp.render.com/mcp","oauth":{"clientId":"claude"}},
      "mongo":{"url":"https://mcp.mongodb.com/","oauth":{"clientId":"https://claude.ai/oauth/claude-code-client-metadata"}},
      "figma":{"url":"https://mcp.figma.com/mcp","oauth":{"clientName":"Claude Code"}}
    }));
    for s in &d {
      let r = run(s, &[], &[]).unwrap();
      let o = &r.config["oauth"];
      assert!(o.get("clientId").is_none(), "{}", s.name);
      assert!(o.get("callbackPort").is_none(), "{}", s.name);
      assert_eq!(o["clientName"], json!(OAUTH_CLIENT_NAME), "{}", s.name);
      assert_eq!(o["clientRegistration"], json!("dcr"), "{}", s.name);
    }
  }

  /// Scenario: only Anthropic's identities count as Claude clients; other ids and lookalike hosts do not.
  #[test]
  fn claude_clients_are_recognised() {
    for id in [
      "claude",
      "CLAUDE",
      "https://claude.ai/oauth/x",
      "https://auth.anthropic.com/c.json",
      "1601185624273.8899143856786",
    ] {
      assert!(is_claude_client(id), "{id}");
    }
    for id in [
      "my-client",
      "https://claude.ai.evil.com/x",
      "https://notclaude.ai/x",
      "https://example.com/claude.ai",
    ] {
      assert!(!is_claude_client(id), "{id}");
    }
  }

  /// Scenario: a URL that pi could interpret (`$`) or that is not http(s) is refused.
  #[test]
  fn unsafe_urls_are_refused() {
    for url in ["https://a/${user_config.t}", "file:///etc/passwd", "ftp://x"] {
      let d = defs(json!({"s":{"url":url}}));
      let r = run(&d[0], &[field("t", false, false, None)], &[("t", "x$y")]);
      assert_eq!(r.unwrap_err().code, "unsafe_value", "{url}");
    }
  }

  /// Scenario: only a change of what a server runs or calls (or its removal) counts as "changed".
  #[test]
  fn detects_changes_that_matter() {
    let old = defs(json!({"a":{"command":"x","args":["1"],"timeout":10},"b":{"url":"https://u"}}));
    let same = defs(json!({"a":{"command":"x","args":["1"],"timeout":99,"description":"new"},
                           "b":{"url":"https://u"},"c":{"command":"y"}}));
    assert!(!servers_changed(&old, &same));
    let moved = defs(json!({"a":{"command":"x","args":["1"]},"b":{"url":"https://other"}}));
    assert!(servers_changed(&old, &moved));
    let removed = defs(json!({"a":{"command":"x","args":["1"]}}));
    assert!(servers_changed(&old, &removed));
  }

  /// Scenario: server names are made safe for pi and two spellings of one name collide.
  #[test]
  fn pi_names_are_sanitised() {
    assert_eq!(pi_name("my-plugin", "files.v2"), "plugin_my-plugin_files_v2");
    assert_eq!(pi_name("aion", "browser"), "browser", "built-in servers keep their short name");
    assert_eq!(name_key("plugin_a-b_c"), name_key("plugin_a_b-c"));
  }
}
