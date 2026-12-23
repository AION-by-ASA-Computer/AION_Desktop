//! Connectors: the bundled plugins whose account the shell itself signs in to.
//!
//! Role: `aion-gmail` and `aion-microsoft-365` (`pi/plugins/`) reach the user's mailbox and work
//! account through an OAuth app created by the user's company. pi's own MCP sign-in cannot be used:
//! * Google's server asks the user to approve reads and writes with MCP form elicitation, which pi
//!   does not support, and Google asks that the tokens and the approvals stay out of the reach of
//!   the agent, which has a shell. So the shell is the client: [`google_mcp`] is a small relay on
//!   the loopback address that adds the token and turns the requests into a card ([`approval`]).
//! * The Microsoft 365 server is a local program that wants a ready Microsoft Graph token in its
//!   environment and never renews it, so somebody has to sign in and keep the token fresh.
//!
//! [`oauth`] is the common part: sign-in in the system browser (authorization code, PKCE, loopback
//! address), tokens in the OS keychain, renewal.
//!
//! What the user types (client ID, secret, directory) is saved like the settings of any plugin
//! (`plugins/config.rs`): secrets in the keychain only. Nothing secret reaches the WebView:
//! [`ConnectorStatus`] says who is signed in and nothing more.
//!
//! Used by: `mcp_bridge.rs` ([`resolved_config`], when pi asks for an agent's servers), `lib.rs`
//! (start and commands), `pi.rs` (a Stop ends a pending approval).

pub mod approval;
pub mod google_mcp;
pub mod oauth;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::browser::mcp::CALLER_HEADER;
use crate::lane::Caller;
use crate::layout;
use crate::plugins::mcp::{Problem, escape_for_pi};
use crate::plugins::{config, manifest, oauth_store, secrets_store};
use crate::plugins_builtin::{GMAIL_PLUGIN_ID, MICROSOFT_PLUGIN_ID};
use crate::secrets::KeyStore;
use crate::store::{Result, StoreError};
use oauth::Client;

/// Who signs the user in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
  Google,
  Microsoft,
}

/// One connector: a bundled plugin with one MCP server.
#[derive(Debug)]
pub struct Connector {
  /// Plugin id.
  pub plugin: &'static str,
  /// Name of its server in `.mcp.json`.
  pub server: &'static str,
  pub provider: Provider,
}

/// The connectors of this version.
pub const CONNECTORS: &[Connector] = &[
  Connector { plugin: GMAIL_PLUGIN_ID, server: "gmail", provider: Provider::Google },
  Connector { plugin: MICROSOFT_PLUGIN_ID, server: "microsoft365", provider: Provider::Microsoft },
];

/// The connector of plugin `id`, if it is one.
pub fn of_plugin(id: &str) -> Option<&'static Connector> {
  CONNECTORS.iter().find(|c| c.plugin == id)
}

/// The app folder and the keychain stores, together because every step needs them. Tests pass
/// in-memory stores.
pub struct Stores<'a> {
  pub data: &'a Path,
  /// Values the user typed for plugins.
  pub secrets: &'a dyn KeyStore,
  /// OAuth tokens.
  pub oauth: &'a dyn KeyStore,
}

/// A Microsoft token is renewed when it lasts less than this (seconds). The server gets it once,
/// when it starts, so it must outlive the answer being written; Microsoft tokens last 60-90 minutes.
const MICROSOFT_MIN_LEFT: u64 = 30 * 60;

/// The company's app as the user entered it. Error: `connector_not_configured` when a required
/// value is missing, `connector_tenant_invalid` for a directory that is not an ID or a domain.
pub fn client_of(stores: &Stores, c: &Connector) -> Result<Client> {
  let root = layout::plugin_dir(stores.data, c.plugin)?;
  let fields = manifest::load(&root)?.config_fields;
  let values = config::load_values(stores.data, stores.secrets, c.plugin, &fields);
  if let Some(missing) = fields.iter().find(|f| f.required && !values.contains_key(&f.key)) {
    return Err(StoreError::new("connector_not_configured", missing.key.clone()));
  }
  let value = |key: &str| values.get(key).cloned();
  let default = |key: &str| fields.iter().find(|f| f.key == key).and_then(|f| f.default.clone());
  let custom_scopes = value("scopes");
  let tenant = value("tenant");
  // The directory becomes part of a URL: only the characters of an ID or a domain name.
  if let Some(t) = &tenant
    && !t.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '.')
  {
    return Err(StoreError::new("connector_tenant_invalid", "not a directory ID or domain"));
  }
  Ok(Client {
    provider: c.provider,
    id: value("client_id").unwrap_or_default(),
    secret: value("client_secret"),
    tenant,
    custom_scopes: custom_scopes.is_some(),
    scopes: custom_scopes.or_else(|| default("scopes")).unwrap_or_default(),
  })
}

/// Package of the Microsoft 365 server: the only one that may be run with the user's token.
const MICROSOFT_PACKAGE: &str = "@softeria/ms-365-mcp-server";

/// Splits the command line of the Microsoft server into program and arguments, checking it.
///
/// The user may change version and options, not the program: the shell hands it a token of their
/// work account. Characters with a meaning for `cmd.exe` (which runs `npx.cmd` on Windows) or for
/// pi's variables are refused; no option of the server needs them. Double quotes group words.
fn parse_command(line: &str) -> Result<Vec<String>> {
  let bad = |msg: &str| StoreError::new("connector_command_invalid", msg);
  if line.contains(['&', '|', '<', '>', '^', '%', '$', '`', ';', '!', '\n', '\r']) {
    return Err(bad("a character is not allowed"));
  }
  let mut words = vec![];
  let mut word = String::new();
  let mut quoted = false;
  for ch in line.chars().chain([' ']) {
    match ch {
      '"' => quoted = !quoted,
      c if c.is_whitespace() && !quoted => {
        if !word.is_empty() {
          words.push(std::mem::take(&mut word));
        }
      }
      c => word.push(c),
    }
  }
  if quoted {
    return Err(bad("a quote is not closed"));
  }
  let package = words.iter().skip(1).find(|w| !matches!(w.as_str(), "-y" | "--yes"));
  let known = package.and_then(|p| p.strip_prefix(MICROSOFT_PACKAGE)).is_some_and(|rest| {
    // Only a version or a tag may follow: npm also accepts `@npm:other-package` and URLs there.
    let version = rest.strip_prefix('@').unwrap_or(rest);
    (rest.is_empty() || rest.starts_with('@') && !version.is_empty())
      && version.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
  });
  if words.first().map(String::as_str) != Some("npx") || !known {
    return Err(bad("the command must run npx with the Microsoft 365 server"));
  }
  Ok(words)
}

/// Checks what the user typed for a connector before it is saved, so a mistake is explained in the
/// form and not at the next message. Does nothing for other plugins. Called by `plugin_config_set`.
/// Errors: `connector_command_invalid`, `connector_scopes_invalid`.
pub fn check_settings(plugin: &str, values: &BTreeMap<String, Option<String>>) -> Result<()> {
  if of_plugin(plugin).is_none() {
    return Ok(());
  }
  let typed =
    |key: &str| values.get(key).and_then(Option::as_deref).filter(|v| !v.trim().is_empty());
  if let Some(line) = typed("command") {
    parse_command(line)?;
  }
  if let Some(scopes) = typed("scopes") {
    // Scope names are words and URLs; anything else is a paste of something different.
    let ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '/' | ' ');
    if !scopes.chars().all(ok) {
      return Err(StoreError::new("connector_scopes_invalid", "not a list of permissions"));
    }
  }
  Ok(())
}

/// The command line the user typed for the server, if they changed it.
fn custom_command(stores: &Stores, c: &Connector) -> Result<Option<Vec<String>>> {
  let fields = manifest::load(&layout::plugin_dir(stores.data, c.plugin)?)?.config_fields;
  let values = config::load_values(stores.data, stores.secrets, c.plugin, &fields);
  values.get("command").map(|line| parse_command(line)).transpose()
}

/// pi's config for a connector's server, from the one resolved out of `.mcp.json`. Called by
/// `mcp_bridge.rs` every time pi asks for the agent's servers, i.e. at each message.
///
/// * Gmail: the relay's address and this run's token replace Google's URL. `caller`, the pi the
///   config is for, goes in a header, so a Stop ends only its own approvals.
/// * Microsoft 365: a Graph token that lasts at least [`MICROSOFT_MIN_LEFT`] goes in the server's
///   environment. A renewed token changes the config, so pi restarts the server with it. The
///   command and the permissions are the user's, when they changed them.
///
/// The [`Problem`] codes are the errors of [`oauth::access_token`] and `client_of`.
pub fn resolved_config(
  stores: &Stores,
  c: &Connector,
  declared: &Value,
  caller: Caller,
) -> std::result::Result<Value, Problem> {
  let problem = |e: StoreError| Problem { code: e.code, detail: String::new() };
  let client = client_of(stores, c).map_err(problem)?;
  let mut config = declared.as_object().cloned().unwrap_or_default();
  match c.provider {
    Provider::Google => {
      // Only checks that someone signed in: the relay renews the token at each call.
      if oauth::signed_in(stores, c, &client).is_none() {
        return Err(Problem { code: "connector_sign_in_required".into(), detail: String::new() });
      }
      let (url, token) = google_mcp::endpoint()
        .ok_or_else(|| Problem { code: "unavailable".into(), detail: c.server.into() })?;
      config.insert("url".into(), json!(url));
      config.insert(
        "headers".into(),
        json!({ "Authorization": format!("Bearer {token}"), CALLER_HEADER: caller.id() }),
      );
      // The relay has its own token: pi must not start a sign-in of its own.
      config.remove("oauth");
    }
    Provider::Microsoft => {
      let token =
        oauth::access_token(stores, c, &client, MICROSOFT_MIN_LEFT, None).map_err(problem)?;
      let mut env = config.get("env").and_then(Value::as_object).cloned().unwrap_or_default();
      // The server hides the tools that need a permission outside this list.
      env.insert("MS365_MCP_ALLOWED_SCOPES".into(), json!(client.scopes));
      if let Some(words) = custom_command(stores, c).map_err(problem)? {
        config.insert("command".into(), json!(words[0]));
        config.insert("args".into(), json!(words[1..]));
      }
      env.insert("MS365_MCP_OAUTH_TOKEN".into(), json!(escape_for_pi(&token)));
      config.insert("env".into(), Value::Object(env));
    }
  }
  Ok(Value::Object(config))
}

// --- language ------------------------------------------------------------------------------------

/// Language of the UI (`it`, `en`…): Google writes its approval requests in it, and the page shown
/// after a sign-in uses it. The UI sends it at start and when the user changes it.
static LANGUAGE: Mutex<String> = Mutex::new(String::new());

/// The language of the UI, English until it is known.
pub fn language() -> String {
  let lang = LANGUAGE.lock().unwrap_or_else(|e| e.into_inner());
  if lang.is_empty() { "en".into() } else { lang.clone() }
}

/// Tauri command: tells the shell the language of the UI. Anything but a short language tag is
/// ignored, because the value goes into an HTTP header.
#[tauri::command]
pub fn connector_set_language(lang: String) {
  if (2..=10).contains(&lang.len()) && lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
    *LANGUAGE.lock().unwrap_or_else(|e| e.into_inner()) = lang;
  }
}

// --- commands of the plugins page ----------------------------------------------------------------

/// State of a connector as the UI shows it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorStatus {
  /// Every required value of the company's app is filled in.
  pub configured: bool,
  /// Someone is signed in with that app.
  pub signed_in: bool,
  /// Their address, when the provider said it.
  pub account: Option<String>,
  /// Set right after a sign-in that worked but whose first call did not (for example the Gmail API
  /// is not enabled in the company's project): what the service answered.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub warning: Option<String>,
}

/// The connector of `plugin`, or `plugin_not_found`.
fn required(plugin: &str) -> Result<&'static Connector> {
  of_plugin(plugin).ok_or_else(|| StoreError::new("plugin_not_found", "not a connector"))
}

/// State of a connector from what is stored, without any network call.
pub fn status(stores: &Stores, c: &Connector) -> ConnectorStatus {
  let client = client_of(stores, c).ok();
  let tokens = client.as_ref().and_then(|cl| oauth::signed_in(stores, c, cl));
  ConnectorStatus {
    configured: client.is_some(),
    signed_in: tokens.is_some(),
    account: tokens.and_then(|t| t.account),
    warning: None,
  }
}

/// Runs `f` with the real stores, off the async runtime (keychain and network block).
async fn with_stores<T: Send + 'static>(
  app: &AppHandle,
  f: impl FnOnce(&Stores) -> Result<T> + Send + 'static,
) -> Result<T> {
  let data = app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  tauri::async_runtime::spawn_blocking(move || {
    f(&Stores { data: &data, secrets: &secrets_store(), oauth: &oauth_store() })
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?
}

/// Tauri command: state of the connector of `plugin`.
#[tauri::command]
pub async fn connector_status(app: AppHandle, plugin: String) -> Result<ConnectorStatus> {
  let c = required(&plugin)?;
  with_stores(&app, move |s| Ok(status(s, c))).await
}

/// Tauri command: signs the user in with the company's app. Opens the system browser and waits for
/// the user to finish there. Errors: `connector_not_configured`, `connector_tenant_invalid`,
/// `connector_cancelled`, `connector_timeout`, `connector_refused` (the message is the provider's),
/// `connector_scope_missing`, `connector_network`, `keychain`.
#[tauri::command]
pub async fn connector_sign_in(app: AppHandle, plugin: String) -> Result<ConnectorStatus> {
  let c = required(&plugin)?;
  let opener = app.clone();
  with_stores(&app, move |s| {
    let client = client_of(s, c)?;
    let open = |url: &str| opener.opener().open_url(url, None::<&str>).map_err(|e| e.to_string());
    oauth::sign_in(s, c, &client, &language(), &open)?;
    let mut now = status(s, c);
    if c.provider == Provider::Google {
      now.warning = google_mcp::probe(s, c).err();
    }
    Ok(now)
  })
  .await
}

/// Tauri command: stops a sign-in in progress. Harmless when there is none.
#[tauri::command]
pub fn connector_cancel() {
  oauth::cancel_sign_in();
}

/// Tauri command: forgets the tokens of `plugin` on this computer. The permission given to the
/// company's app stays in the user's account, where it can be withdrawn.
#[tauri::command]
pub async fn connector_sign_out(app: AppHandle, plugin: String) -> Result<ConnectorStatus> {
  let c = required(&plugin)?;
  with_stores(&app, move |s| {
    oauth::sign_out(s, c)?;
    Ok(status(s, c))
  })
  .await
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use crate::lane::Lane;
  use crate::plugins::config::tests::Fake;
  use crate::plugins::manifest::tests::Tmp;

  /// The pi asking for the config in these tests.
  const CHAT: Caller = Caller::Lane(Lane::MAIN);

  /// Writes the bundled plugins into `d` and saves `values` for plugin `id`.
  pub fn configured(d: &Tmp, secrets: &Fake, id: &str, values: &[(&str, &str)]) {
    crate::plugins_builtin::write_builtin(&layout::plugins_root(&d.0)).unwrap();
    let fields = manifest::load(&layout::plugin_dir(&d.0, id).unwrap()).unwrap().config_fields;
    let input = values.iter().map(|(k, v)| (k.to_string(), Some(v.to_string()))).collect();
    config::set(&d.0, secrets, id, &fields, &input).unwrap();
  }

  /// Scenario: every connector names a server its bundled plugin really declares.
  #[test]
  fn connectors_match_their_plugins() {
    let d = Tmp::new("conn-match");
    crate::plugins_builtin::write_builtin(&layout::plugins_root(&d.0)).unwrap();
    for c in CONNECTORS {
      let loaded = manifest::load(&layout::plugin_dir(&d.0, c.plugin).unwrap()).unwrap();
      let names: Vec<_> = loaded.mcp_servers.iter().map(|s| s.name.as_str()).collect();
      assert_eq!(names, [c.server]);
      assert!(loaded.mcp_servers[0].unsupported.is_none());
    }
  }

  /// Scenario: without the company's app the server has a problem instead of a config; the secret
  /// is optional for Microsoft and required for Google; a directory cannot smuggle a path.
  #[test]
  fn missing_or_bad_settings_are_reported() {
    let d = Tmp::new("conn-missing");
    let (secrets, tokens) = (Fake::default(), Fake::default());
    let s = Stores { data: &d.0, secrets: &secrets, oauth: &tokens };
    let gmail = of_plugin(GMAIL_PLUGIN_ID).unwrap();
    let ms = of_plugin(MICROSOFT_PLUGIN_ID).unwrap();
    configured(&d, &secrets, GMAIL_PLUGIN_ID, &[("client_id", "id")]);
    let err = resolved_config(&s, gmail, &json!({}), CHAT).unwrap_err();
    assert_eq!(err.code, "connector_not_configured");
    configured(&d, &secrets, MICROSOFT_PLUGIN_ID, &[("client_id", "id"), ("tenant", "a/../b")]);
    assert_eq!(client_of(&s, ms).unwrap_err().code, "connector_tenant_invalid");
    configured(&d, &secrets, MICROSOFT_PLUGIN_ID, &[("tenant", "contoso.com")]);
    assert_eq!(client_of(&s, ms).unwrap().secret, None);
    let err = resolved_config(&s, ms, &json!({}), CHAT).unwrap_err();
    assert_eq!(err.code, "connector_sign_in_required");
    assert_eq!(
      status(&s, ms),
      ConnectorStatus { configured: true, signed_in: false, account: None, warning: None }
    );
  }

  /// Scenario: signed in, Gmail reaches pi as the relay (never Google's URL or token) and Microsoft
  /// with the Graph token in the environment, keeping the declared variables.
  #[test]
  fn signed_in_connectors_get_a_config() {
    let d = Tmp::new("conn-config");
    let (secrets, tokens) = (Fake::default(), Fake::default());
    let s = Stores { data: &d.0, secrets: &secrets, oauth: &tokens };
    google_mcp::ensure_test_endpoint();
    configured(&d, &secrets, GMAIL_PLUGIN_ID, &[("client_id", "g"), ("client_secret", "x")]);
    configured(&d, &secrets, MICROSOFT_PLUGIN_ID, &[("client_id", "m"), ("tenant", "t")]);
    for c in CONNECTORS {
      let client = client_of(&s, c).unwrap();
      oauth::tests::store(&s, c, &client, "SECRET-$TOKEN", 3600);
    }
    let gmail = of_plugin(GMAIL_PLUGIN_ID).unwrap();
    let declared = json!({ "url": "https://gmailmcp.googleapis.com/mcp/v1", "oauth": {} });
    let config = resolved_config(&s, gmail, &declared, CHAT).unwrap();
    assert!(config["url"].as_str().unwrap().starts_with("http://127.0.0.1:"));
    assert!(config.get("oauth").is_none() && !config.to_string().contains("SECRET"));
    // The relay reads it back to know whose Stop ends an approval.
    assert_eq!(config["headers"][CALLER_HEADER], CHAT.id());
    let ms = of_plugin(MICROSOFT_PLUGIN_ID).unwrap();
    let config =
      resolved_config(&s, ms, &json!({ "command": "npx", "env": { "A": "1" } }), CHAT).unwrap();
    assert_eq!(config["env"]["A"], "1");
    // `$` is escaped: pi would otherwise read `$TOKEN` as a variable.
    assert_eq!(config["env"]["MS365_MCP_OAUTH_TOKEN"], escape_for_pi("SECRET-$TOKEN"));
  }

  /// Scenario: the user changes what the server may do: command and permissions reach the server as typed, and the
  /// old sign-in no longer counts because it did not grant them.
  #[test]
  fn changed_command_and_permissions() {
    let d = Tmp::new("conn-custom");
    let (secrets, tokens) = (Fake::default(), Fake::default());
    let s = Stores { data: &d.0, secrets: &secrets, oauth: &tokens };
    let ms = of_plugin(MICROSOFT_PLUGIN_ID).unwrap();
    configured(&d, &secrets, MICROSOFT_PLUGIN_ID, &[("client_id", "m"), ("tenant", "t")]);
    let before = client_of(&s, ms).unwrap();
    assert!(before.scopes.contains("Mail.Send") && !before.custom_scopes);
    oauth::tests::store(&s, ms, &before, "T", 3600);
    let command = "npx -y @softeria/ms-365-mcp-server@1.2.3 --preset mail";
    let changes = [("command", command), ("scopes", "User.Read Mail.Send")];
    configured(&d, &secrets, MICROSOFT_PLUGIN_ID, &changes);
    let err = resolved_config(&s, ms, &json!({}), CHAT).unwrap_err();
    assert_eq!(err.code, "connector_sign_in_required");
    oauth::tests::store(&s, ms, &client_of(&s, ms).unwrap(), "T", 3600);
    let config =
      resolved_config(&s, ms, &json!({ "command": "npx", "args": ["old"] }), CHAT).unwrap();
    assert_eq!(
      config["args"],
      json!(["-y", "@softeria/ms-365-mcp-server@1.2.3", "--preset", "mail"])
    );
    assert_eq!(config["env"]["MS365_MCP_ALLOWED_SCOPES"], "User.Read Mail.Send");
  }

  /// Scenario: only the Microsoft server may be started with the token: another program, another
  /// package (also through an npm alias) or shell characters are refused when saving.
  #[test]
  fn command_and_permissions_are_checked() {
    let check = |key: &str, value: &str| {
      let values = BTreeMap::from([(key.to_string(), Some(value.to_string()))]);
      check_settings(MICROSOFT_PLUGIN_ID, &values).map_err(|e| e.code)
    };
    assert!(check("command", "npx @softeria/ms-365-mcp-server --preset \"mail,files\"").is_ok());
    for bad in [
      "node evil.js",
      "npx -y other",
      "npx -y @softeria/ms-365-mcp-server-evil",
      "npx -y @softeria/ms-365-mcp-server@npm:evil",
      "npx --package=evil @softeria/ms-365-mcp-server",
      "npx -y @softeria/ms-365-mcp-server & calc",
      "npx -y @softeria/ms-365-mcp-server \"open",
    ] {
      assert_eq!(check("command", bad).unwrap_err(), "connector_command_invalid", "{bad}");
    }
    assert!(check("scopes", "User.Read https://www.googleapis.com/auth/gmail.modify").is_ok());
    assert_eq!(check("scopes", "Mail.Read; rm").unwrap_err(), "connector_scopes_invalid");
  }

  /// Scenario: the defaults shown in the form are what the bundled server really runs with.
  #[test]
  fn defaults_match_the_server_definition() {
    let d = Tmp::new("conn-defaults");
    crate::plugins_builtin::write_builtin(&layout::plugins_root(&d.0)).unwrap();
    let root = layout::plugin_dir(&d.0, MICROSOFT_PLUGIN_ID).unwrap();
    let loaded = manifest::load(&root).unwrap();
    let default = |key: &str| {
      loaded.config_fields.iter().find(|f| f.key == key).unwrap().default.clone().unwrap()
    };
    let server = std::fs::read_to_string(root.join(".mcp.json")).unwrap();
    let server: Value = serde_json::from_str(&server).unwrap();
    let server = &server["mcpServers"]["microsoft365"];
    let words = parse_command(&default("command")).unwrap();
    assert_eq!(json!(words[1..]), server["args"]);
    assert_eq!(server["env"]["MS365_MCP_ALLOWED_SCOPES"], default("scopes").as_str());
  }
}
