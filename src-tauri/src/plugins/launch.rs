//! The user's own launch command (or address) for a plugin's MCP server.
//!
//! Role: a plugin installed from a catalog, AION's included, declares what each server runs or
//! calls. The user may change it: another version of the package, one more option, a proxy
//! address. The change is saved next to the plugin's settings (`config.rs`) and never in the plugin
//! folder, so the files stay the ones that were downloaded (their hash still matches the
//! repository), a new version of the plugin does not undo the change, and going back to the original
//! only means forgetting it.
//!
//! Only the command line of a local server or the URL of a remote one can change. Environment,
//! headers and sign-in stay the plugin's: they carry `${user_config.*}` references to values kept
//! in the keychain, and a secret typed in a command would be saved in clear.
//!
//! Text format: words separated by white space; double quotes keep a word with spaces together and
//! a doubled quote inside them is a quote. Backslashes are plain characters (Windows paths).
//!
//! Used by `store.rs` (the plugin list and the config handed to pi) and the `plugin_launch_set`
//! command. The bundled plugins are left out: the connectors have their own checked form
//! (`connectors::check_settings`), because their server receives a token of the user's account.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::config;
use super::mcp::{self, ConfigField, ServerDef, ServerInfo};
use crate::plugins_builtin::is_builtin;
use crate::store::{Result, StoreError};

/// Longest text accepted: a command line, never a document (Windows itself stops at 32 KB).
const MAX_TEXT: usize = 8 * 1024;

/// A saved change of one server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
  /// What the user wants to run or call.
  pub text: String,
  /// What the plugin declared when the user changed it. When the installed plugin declares
  /// something else, the UI says that the original was updated.
  pub base: String,
}

fn invalid(msg: &str) -> StoreError {
  StoreError::new("launch_invalid", msg)
}

/// One word as the user has to type it.
fn quoted(word: &str) -> String {
  if !word.is_empty() && !word.contains(|c: char| c.is_whitespace() || c == '"') {
    return word.to_string();
  }
  format!("\"{}\"", word.replace('"', "\"\""))
}

/// Splits a command line into words (see the module doc for the format).
fn words(line: &str) -> Result<Vec<String>> {
  let mut out = Vec::new();
  // `None` between two words, so that `""` counts as an empty word and extra spaces do not.
  let mut word: Option<String> = None;
  let mut in_quotes = false;
  let mut chars = line.chars().peekable();
  while let Some(c) = chars.next() {
    match c {
      '"' if in_quotes && chars.peek() == Some(&'"') => {
        chars.next();
        word.get_or_insert_default().push('"');
      }
      '"' => {
        in_quotes = !in_quotes;
        word.get_or_insert_default();
      }
      c if c.is_whitespace() && !in_quotes => out.extend(word.take()),
      c => word.get_or_insert_default().push(c),
    }
  }
  if in_quotes {
    return Err(invalid("a quote is not closed"));
  }
  out.extend(word);
  Ok(out)
}

/// What a declaration runs or calls, in the form the user reads and edits. Empty when it has
/// neither a command nor a URL.
pub fn text_of(def: &ServerDef) -> String {
  let text = |key: &str| def.raw.get(key).and_then(|v| v.as_str());
  if let Some(command) = text("command") {
    let args = def.raw.get("args").and_then(|a| a.as_array());
    let args = args.into_iter().flatten().filter_map(|a| a.as_str());
    return std::iter::once(command).chain(args).map(quoted).collect::<Vec<_>>().join(" ");
  }
  text("url").unwrap_or_default().to_string()
}

/// `def` running or calling `text` instead. The kind of server never changes: a local one keeps
/// being a command, a remote one an address. Errors: `launch_invalid`.
fn with_text(def: &ServerDef, text: &str) -> Result<ServerDef> {
  let mut out = def.clone();
  let Some(raw) = out.raw.as_object_mut() else { return Err(invalid("not a server")) };
  if raw.contains_key("command") {
    let mut words = words(text)?.into_iter();
    let program = words.next().filter(|p| !p.is_empty()).ok_or_else(|| invalid("no program"))?;
    raw.insert("command".into(), json!(program));
    raw.insert("args".into(), json!(words.collect::<Vec<_>>()));
  } else {
    let http = text.starts_with("https://") || text.starts_with("http://");
    if !http || text.contains(char::is_whitespace) {
      return Err(invalid("not an http(s) address"));
    }
    raw.insert("url".into(), json!(text));
  }
  Ok(out)
}

/// The saved change of server `def` of plugin `id`, applied. `None` when there is none, or when it
/// no longer fits (a new version of the plugin turned a local server into a remote one).
fn changed(data: &Path, id: &str, def: &ServerDef) -> Option<(ServerDef, Launch)> {
  if is_builtin(id) || def.unsupported.is_some() {
    return None;
  }
  let launch = config::launch(data, id, &def.name)?;
  match with_text(def, &launch.text) {
    Ok(def) => Some((def, launch)),
    Err(e) => {
      log::warn!("saved command of {id}/{} ignored: {}", def.name, e.message);
      None
    }
  }
}

/// The server as it really runs: the plugin's declaration with the user's change, if any.
pub fn effective(data: &Path, id: &str, def: &ServerDef) -> ServerDef {
  changed(data, id, def).map(|(def, _)| def).unwrap_or_else(|| def.clone())
}

/// The UI description of the server as it really runs, with the plugin's original next to it when
/// the user changed it.
pub fn info(data: &Path, id: &str, def: &ServerDef) -> ServerInfo {
  let Some((def_now, launch)) = changed(data, id, def) else { return mcp::info_of(def) };
  let original = text_of(def);
  ServerInfo {
    original_updated: launch.base != original,
    original: Some(original),
    ..mcp::info_of(&def_now)
  }
}

/// Saves what server `server` of plugin `id` must run or call; `None`, or the original text, goes
/// back to what the plugin declares. Counts from the next message.
///
/// Everything that would only fail later, inside a chat, is refused here: an unclosed quote, an
/// address that is not http(s), a `${...}` the plugin has no value for. Errors: `plugin_builtin`,
/// `server_not_found`, `launch_invalid`, `launch_unknown_variable` (the message is the reference).
pub fn set(
  data: &Path,
  id: &str,
  servers: &[ServerDef],
  fields: &[ConfigField],
  server: &str,
  text: Option<&str>,
) -> Result<()> {
  if is_builtin(id) {
    return Err(StoreError::new("plugin_builtin", "the servers of this plugin are fixed"));
  }
  let def = servers
    .iter()
    .find(|d| d.name == server && d.unsupported.is_none())
    .ok_or_else(|| StoreError::new("server_not_found", format!("server {server} not found")))?;
  let base = text_of(def);
  let Some(text) = text.map(str::trim).filter(|t| *t != base) else {
    return config::set_launch(data, id, server, None);
  };
  if text.len() > MAX_TEXT || text.contains(char::is_control) {
    return Err(invalid("too long, or not one line of text"));
  }
  with_text(def, text)?;
  if let Some(reference) = mcp::unknown_reference(text, fields) {
    return Err(StoreError::new("launch_unknown_variable", reference));
  }
  config::set_launch(data, id, server, Some(Launch { text: text.to_string(), base }))
}

#[cfg(test)]
mod tests {
  use super::super::manifest::tests::Tmp;
  use super::*;

  /// One local and one remote server, as a catalog plugin declares them, and their settings.
  fn plugin() -> (Vec<ServerDef>, Vec<ConfigField>) {
    let servers = mcp::parse_servers(&json!({
      "local": {"command": "uvx", "args": ["--from", "pkg[a,b]==1.0", "two words"], "env": {"K": "${user_config.key}"}},
      "web": {"url": "https://a.example/mcp", "headers": {"A": "Bearer ${user_config.key}"}},
      "old": {"type": "sse", "url": "https://a.example/sse"}
    }))
    .unwrap();
    let manifest = json!({"userConfig": {"key": {"type": "string", "sensitive": true}}});
    (servers, mcp::parse_user_config(&manifest))
  }

  fn by<'a>(servers: &'a [ServerDef], name: &str) -> &'a ServerDef {
    servers.iter().find(|s| s.name == name).unwrap()
  }

  /// Scenario: any list of words survives being shown and typed back, Windows paths, quotes and
  /// empty words included; line breaks between words do not matter, an open quote is refused.
  #[test]
  fn words_round_trip() {
    let list = ["C:\\Program Files\\x\\", "", "a\"b", "\"", "--k=v", "pkg[a,b]>=1", "${HOME}"];
    let line = list.map(quoted).join("  ");
    assert_eq!(words(&line).unwrap(), list);
    assert_eq!(words(" npx\n  -y  pkg ").unwrap(), ["npx", "-y", "pkg"]);
    assert_eq!(words("npx \"a b").unwrap_err().code, "launch_invalid");
  }

  /// Scenario: a changed command or address is what runs, everything else of the server stays, and
  /// the UI gets both texts; `None` or the original text goes back to the plugin's own.
  #[test]
  fn change_and_reset() {
    let d = Tmp::new("launch");
    let (servers, fields) = plugin();
    let put = |server: &str, text: Option<&str>| set(&d.0, "acme", &servers, &fields, server, text);
    let local = by(&servers, "local");
    let original = "uvx --from pkg[a,b]==1.0 \"two words\"";
    assert_eq!(info(&d.0, "acme", local).target, original);
    assert_eq!(info(&d.0, "acme", local).original, None);

    put("local", Some(" uvx pkg==2.0 --key ${user_config.key} ")).unwrap();
    let now = effective(&d.0, "acme", local);
    assert_eq!(now.raw["args"], json!(["pkg==2.0", "--key", "${user_config.key}"]));
    assert_eq!(now.raw["env"], local.raw["env"]);
    let shown = info(&d.0, "acme", local);
    assert_eq!(shown.target, "uvx pkg==2.0 --key ${user_config.key}");
    assert_eq!(shown.original.as_deref(), Some(original));
    assert!(!shown.original_updated);

    put("web", Some("https://proxy.example/mcp")).unwrap();
    let web = effective(&d.0, "acme", by(&servers, "web"));
    assert_eq!(web.raw["url"], "https://proxy.example/mcp");
    assert_eq!(web.raw["headers"], by(&servers, "web").raw["headers"]);

    put("local", None).unwrap();
    assert_eq!(&effective(&d.0, "acme", local), local);
    // The other server keeps its change until it is reset too.
    assert!(info(&d.0, "acme", by(&servers, "web")).original.is_some());
    put("web", Some("https://a.example/mcp")).unwrap();
    assert_eq!(info(&d.0, "acme", by(&servers, "web")).original, None);
  }

  /// Scenario: what could not start is refused when it is typed, with nothing saved; a server the
  /// app cannot run, one that does not exist and the bundled plugins cannot be changed.
  #[test]
  fn mistakes_are_refused() {
    let d = Tmp::new("launch-bad");
    let (servers, fields) = plugin();
    let put = |id: &str, server: &str, text: &str| {
      set(&d.0, id, &servers, &fields, server, Some(text)).unwrap_err()
    };
    for (server, text) in [
      ("local", ""),
      ("local", "\"\" x"),
      ("local", "npx \"a"),
      ("local", "npx a\nb"),
      ("web", "npx a"),
      ("web", "https://a b"),
      ("web", ""),
    ] {
      assert_eq!(put("acme", server, text).code, "launch_invalid", "{server}: {text:?}");
    }
    for reference in ["${user_config.nope}", "${OPENAI_API_KEY}", "${not valid}"] {
      let e = put("acme", "local", &format!("npx {reference}"));
      assert_eq!((e.code.as_str(), e.message.as_str()), ("launch_unknown_variable", reference));
    }
    assert_eq!(put("acme", "ghost", "npx a").code, "server_not_found");
    assert_eq!(put("acme", "old", "https://b.example").code, "server_not_found");
    assert_eq!(put("aion-microsoft-365", "local", "npx a").code, "plugin_builtin");
    assert!(servers.iter().all(|s| info(&d.0, "acme", s).original.is_none()));
  }

  /// Scenario: a new version of the plugin keeps the user's command and says the original changed;
  /// a server that became remote drops the command, which no longer means anything.
  #[test]
  fn plugin_updates() {
    let d = Tmp::new("launch-update");
    let (servers, fields) = plugin();
    set(&d.0, "acme", &servers, &fields, "local", Some("uvx mine")).unwrap();
    let new =
      mcp::parse_servers(&json!({"local": {"command": "uvx", "args": ["pkg==3"]}})).unwrap();
    let shown = info(&d.0, "acme", &new[0]);
    assert_eq!(
      (shown.target.as_str(), shown.original.as_deref()),
      ("uvx mine", Some("uvx pkg==3"))
    );
    assert!(shown.original_updated);
    let remote = mcp::parse_servers(&json!({"local": {"url": "https://a.example/mcp"}})).unwrap();
    assert_eq!(info(&d.0, "acme", &remote[0]).target, "https://a.example/mcp");
  }
}
