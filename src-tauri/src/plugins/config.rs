//! Values the user entered for a plugin's MCP servers (`userConfig` and implied `${VAR}` fields).
//!
//! Role: the plugin declares what it needs (an API key, a folder, a region…, see
//! [`ConfigField`]); this module stores what the user answered.
//! * Ordinary values live in `<data>/plugins/.config/<plugin>.json`.
//! * Next to them, when the plugin's tools ask before running ([`rule`]) and the commands or
//!   addresses the user changed ([`launch`]).
//! * Sensitive values live **only** in the OS keychain ([`PLUGIN_SECRETS_SERVICE`]); the JSON file
//!   keeps just the *names* of the secrets that are set, because a keychain cannot be listed and
//!   uninstalling must know what to delete. No secret is ever returned to the UI: [`view`] says
//!   whether one is set, nothing more.
//!
//! Used by the `plugin_config_*` Tauri commands, by `store.rs` (to resolve the servers of an agent)
//! and by uninstall / replace (to delete what a plugin saved).
//!
//! [`PLUGIN_SECRETS_SERVICE`]: crate::secrets::PLUGIN_SECRETS_SERVICE

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::AION_PLUGIN;
use super::launch::Launch;
use super::mcp::ConfigField;
use super::store::write_atomic;
use crate::layout;
use crate::permissions::PluginRule;
use crate::secrets::KeyStore;
use crate::store::{Result, StoreError};

/// Longest value accepted for one field: a pasted token or path, never a document.
const MAX_VALUE: usize = 8 * 1024;

/// Content of the config file of one plugin.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
  /// Non-sensitive values by field key.
  #[serde(default)]
  values: BTreeMap<String, String>,
  /// Keys of the sensitive fields that have a value in the keychain (names only).
  #[serde(default)]
  secrets: BTreeSet<String>,
  /// When the plugin's tools ask before running.
  #[serde(default)]
  permission: PluginRule,
  /// What the user wants some servers to run or call instead of what the plugin declares, by server.
  #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
  launch: BTreeMap<String, Launch>,
}

fn read(data: &Path, plugin: &str) -> Result<Stored> {
  let file = layout::plugin_config_file(data, plugin)?;
  // A missing or damaged file means "nothing entered yet": the user is asked again, nothing breaks.
  Ok(
    std::fs::read_to_string(file)
      .ok()
      .and_then(|t| serde_json::from_str(&t).ok())
      .unwrap_or_default(),
  )
}

fn write(data: &Path, plugin: &str, stored: &Stored) -> Result<()> {
  write_atomic(&layout::plugin_config_file(data, plugin)?, &serde_json::to_string_pretty(stored)?)
}

/// Keychain entry of one secret field.
fn secret_key(plugin: &str, key: &str) -> String {
  format!("{plugin}/{key}")
}

/// One field as the UI shows it. For a sensitive field only `set` is known to the UI.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FieldView {
  /// Current value of a non-sensitive field; always `None` for a sensitive one.
  pub value: Option<String>,
  /// A value (or, for a sensitive field, a secret) is stored.
  pub set: bool,
}

/// What is stored for each of `fields`, without any secret value.
pub fn view(
  data: &Path,
  plugin: &str,
  fields: &[ConfigField],
) -> Result<BTreeMap<String, FieldView>> {
  let stored = read(data, plugin)?;
  Ok(
    fields
      .iter()
      .map(|f| {
        let view = if f.sensitive {
          FieldView { value: None, set: stored.secrets.contains(&f.key) }
        } else {
          let value = stored.values.get(&f.key).cloned();
          FieldView { set: value.is_some(), value }
        };
        (f.key.clone(), view)
      })
      .collect(),
  )
}

/// Every stored value of `fields`, secrets included, for resolving the servers of an agent.
///
/// A secret the keychain cannot give back (locked, deleted by hand) is left out and logged: the
/// server then reports the setting as missing instead of failing the whole agent.
pub fn load_values(
  data: &Path,
  secrets: &dyn KeyStore,
  plugin: &str,
  fields: &[ConfigField],
) -> BTreeMap<String, String> {
  let stored = read(data, plugin).unwrap_or_default();
  let mut out = BTreeMap::new();
  for f in fields {
    if f.sensitive {
      if !stored.secrets.contains(&f.key) {
        continue;
      }
      match secrets.get(&secret_key(plugin, &f.key)) {
        Ok(Some(v)) => {
          out.insert(f.key.clone(), v);
        }
        Ok(None) => {}
        Err(e) => log::warn!("secret {} of plugin {plugin} unavailable: {e}", f.key),
      }
    } else if let Some(v) = stored.values.get(&f.key) {
      out.insert(f.key.clone(), v.clone());
    }
  }
  out
}

/// Checks a value against the kind of its field.
fn check_value(field: &ConfigField, value: &str) -> Result<()> {
  let bad = |msg: &str| Err(StoreError::new("config_invalid", format!("{}: {msg}", field.key)));
  if value.len() > MAX_VALUE || value.contains('\0') {
    return bad("value too long or not text");
  }
  match field.kind.as_str() {
    "number" if value.parse::<f64>().is_err() => bad("not a number"),
    "boolean" if value != "true" && value != "false" => bad("not true or false"),
    // Secrets and paths are single-line; a pasted trailing newline was trimmed by the caller.
    _ if value.contains(['\n', '\r']) => bad("must be one line"),
    _ => Ok(()),
  }
}

/// Saves the answers in `input` (field key → new value; `None` or an empty text clears the field).
///
/// Keys that are not fields of the plugin are refused (`config_unknown_field`), so the WebView
/// cannot make the shell write arbitrary keychain entries. Errors: `config_unknown_field`,
/// `config_invalid`, `keychain` (the keychain refused).
pub fn set(
  data: &Path,
  secrets: &dyn KeyStore,
  plugin: &str,
  fields: &[ConfigField],
  input: &BTreeMap<String, Option<String>>,
) -> Result<()> {
  // Validate everything first so a bad answer does not leave the others half saved.
  let mut plan = Vec::new();
  for (key, value) in input {
    let field = fields
      .iter()
      .find(|f| f.key == *key)
      .ok_or_else(|| StoreError::new("config_unknown_field", format!("unknown field {key}")))?;
    let value = value.as_deref().map(str::trim).filter(|v| !v.is_empty());
    if let Some(v) = value {
      check_value(field, v)?;
    }
    plan.push((field, value));
  }
  let mut stored = read(data, plugin)?;
  for (field, value) in plan {
    let keychain = |e: String| StoreError::new("keychain", e);
    match (field.sensitive, value) {
      (true, Some(v)) => {
        secrets.set(&secret_key(plugin, &field.key), v).map_err(keychain)?;
        stored.secrets.insert(field.key.clone());
      }
      (true, None) => {
        secrets.delete(&secret_key(plugin, &field.key)).map_err(keychain)?;
        stored.secrets.remove(&field.key);
      }
      (false, Some(v)) => {
        stored.values.insert(field.key.clone(), v.to_string());
      }
      (false, None) => {
        stored.values.remove(&field.key);
      }
    }
  }
  write(data, plugin, &stored)
}

/// When the tools of `plugin` ask before running. The app's own plugin (the agent browser) never
/// asks here: the browser has its own questions, on the actions that matter (`browser/`).
pub fn rule(data: &Path, plugin: &str) -> PluginRule {
  if plugin == AION_PLUGIN {
    return PluginRule::Allow;
  }
  read(data, plugin).unwrap_or_default().permission
}

/// Saves the rule of `plugin`. Errors: `plugin_builtin` for the app's own plugin.
pub fn set_rule(data: &Path, plugin: &str, rule: PluginRule) -> Result<()> {
  if plugin == AION_PLUGIN {
    return Err(StoreError::new("plugin_builtin", "this plugin has its own confirmations"));
  }
  let mut stored = read(data, plugin)?;
  stored.permission = rule;
  write(data, plugin, &stored)
}

/// What the user wants `server` of `plugin` to run or call, when they changed it. See `launch.rs`.
pub fn launch(data: &Path, plugin: &str, server: &str) -> Option<Launch> {
  read(data, plugin).unwrap_or_default().launch.remove(server)
}

/// Saves the change of `server`, or forgets it (`None`). `launch::set` checks it first.
pub fn set_launch(data: &Path, plugin: &str, server: &str, launch: Option<Launch>) -> Result<()> {
  let mut stored = read(data, plugin)?;
  match launch {
    Some(l) => {
      stored.launch.insert(server.to_string(), l);
    }
    None => {
      stored.launch.remove(server);
    }
  }
  write(data, plugin, &stored)
}

/// Deletes the secrets a plugin saved (keychain entries and their names) and a "never ask" rule,
/// keeping ordinary values and the user's own commands. Used when an update changes what the plugin's servers run or call: a secret entered for the old
/// target must not be handed to the new one, nor the trust given to it.
pub fn clear_secrets(data: &Path, secrets: &dyn KeyStore, plugin: &str) -> Result<()> {
  let mut stored = read(data, plugin)?;
  if stored.permission == PluginRule::Allow {
    stored.permission = PluginRule::Chat;
  }
  for key in std::mem::take(&mut stored.secrets) {
    secrets.delete(&secret_key(plugin, &key)).map_err(|e| StoreError::new("keychain", e))?;
  }
  write(data, plugin, &stored)
}

/// Deletes everything saved for a plugin: secrets, values and its data folder. Used on uninstall.
pub fn remove_all(data: &Path, secrets: &dyn KeyStore, plugin: &str) -> Result<()> {
  clear_secrets(data, secrets, plugin)?;
  let file = layout::plugin_config_file(data, plugin)?;
  if file.exists() {
    std::fs::remove_file(file)?;
  }
  let dir = layout::plugin_data_dir(data, plugin)?;
  if dir.exists() {
    std::fs::remove_dir_all(dir)?;
  }
  Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
  use super::super::manifest::tests::Tmp;
  use super::*;
  use std::cell::RefCell;

  /// In-memory keychain for the tests.
  #[derive(Default)]
  pub struct Fake(pub RefCell<BTreeMap<String, String>>);
  impl KeyStore for Fake {
    fn get(&self, k: &str) -> std::result::Result<Option<String>, String> {
      Ok(self.0.borrow().get(k).cloned())
    }
    fn set(&self, k: &str, v: &str) -> std::result::Result<(), String> {
      self.0.borrow_mut().insert(k.into(), v.into());
      Ok(())
    }
    fn delete(&self, k: &str) -> std::result::Result<(), String> {
      self.0.borrow_mut().remove(k);
      Ok(())
    }
  }

  fn fields() -> Vec<ConfigField> {
    let f = |key: &str, kind: &str, sensitive: bool| ConfigField {
      key: key.into(),
      kind: kind.into(),
      title: key.into(),
      description: String::new(),
      required: false,
      default: None,
      sensitive,
    };
    vec![f("token", "string", true), f("region", "string", false), f("port", "number", false)]
  }

  fn answers(items: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<String>> {
    items.iter().map(|(k, v)| (k.to_string(), v.map(String::from))).collect()
  }

  /// Scenario: secrets go to the keychain only; the file and the UI view never hold them.
  #[test]
  fn secrets_stay_in_the_keychain() {
    let d = Tmp::new("cfg-secret");
    let kc = Fake::default();
    set(
      &d.0,
      &kc,
      "acme",
      &fields(),
      &answers(&[("token", Some(" s3cret\n")), ("region", Some("eu"))]),
    )
    .unwrap();
    let file = std::fs::read_to_string(layout::plugin_config_file(&d.0, "acme").unwrap()).unwrap();
    assert!(!file.contains("s3cret"));
    assert!(file.contains("\"eu\""));
    assert_eq!(kc.0.borrow().get("acme/token").map(String::as_str), Some("s3cret"));
    let v = view(&d.0, "acme", &fields()).unwrap();
    assert_eq!(v["token"], FieldView { value: None, set: true });
    assert_eq!(v["region"], FieldView { value: Some("eu".into()), set: true });
    assert!(!v["port"].set);
    let all = load_values(&d.0, &kc, "acme", &fields());
    assert_eq!(all["token"], "s3cret");
  }

  /// Scenario: the rule is saved next to the values, a value this version does not know follows the
  /// chat without losing them, and the trust given to a plugin goes when its servers change.
  #[test]
  fn permission_rule() {
    let d = Tmp::new("cfg-rule");
    let kc = Fake::default();
    assert_eq!(rule(&d.0, "acme"), PluginRule::Chat);
    assert_eq!(rule(&d.0, AION_PLUGIN), PluginRule::Allow);
    assert!(set_rule(&d.0, AION_PLUGIN, PluginRule::Ask).is_err());
    set(&d.0, &kc, "acme", &fields(), &answers(&[("region", Some("eu"))])).unwrap();
    for (before, after) in
      [(PluginRule::Allow, PluginRule::Chat), (PluginRule::Ask, PluginRule::Ask)]
    {
      set_rule(&d.0, "acme", before).unwrap();
      assert_eq!(rule(&d.0, "acme"), before);
      clear_secrets(&d.0, &kc, "acme").unwrap();
      assert_eq!(rule(&d.0, "acme"), after);
    }
    let file = layout::plugin_config_file(&d.0, "acme").unwrap();
    let text = std::fs::read_to_string(&file).unwrap().replace("\"ask\"", "\"later\"");
    std::fs::write(&file, text).unwrap();
    assert_eq!(rule(&d.0, "acme"), PluginRule::Chat);
    assert_eq!(load_values(&d.0, &kc, "acme", &fields())["region"], "eu");
  }

  /// Scenario: clearing a field removes it; unknown keys and badly typed values are refused
  /// before anything is written.
  #[test]
  fn clearing_and_validation() {
    let d = Tmp::new("cfg-valid");
    let kc = Fake::default();
    set(&d.0, &kc, "acme", &fields(), &answers(&[("token", Some("x")), ("region", Some("eu"))]))
      .unwrap();
    set(&d.0, &kc, "acme", &fields(), &answers(&[("token", None), ("region", Some("  "))]))
      .unwrap();
    assert!(kc.0.borrow().is_empty());
    assert!(!view(&d.0, "acme", &fields()).unwrap()["region"].set);
    let err =
      set(&d.0, &kc, "acme", &fields(), &answers(&[("region", Some("eu")), ("ghost", Some("x"))]))
        .unwrap_err();
    assert_eq!(err.code, "config_unknown_field");
    assert!(!view(&d.0, "acme", &fields()).unwrap()["region"].set);
    let err = set(&d.0, &kc, "acme", &fields(), &answers(&[("port", Some("abc"))])).unwrap_err();
    assert_eq!(err.code, "config_invalid");
    assert_eq!(set(&d.0, &kc, "../x", &fields(), &answers(&[])).unwrap_err().code, "invalid_id");
  }

  /// Scenario: clearing secrets keeps ordinary values; removing everything deletes the file and the
  /// data folder too.
  #[test]
  fn clear_and_remove() {
    let d = Tmp::new("cfg-remove");
    let kc = Fake::default();
    set(&d.0, &kc, "acme", &fields(), &answers(&[("token", Some("x")), ("region", Some("eu"))]))
      .unwrap();
    clear_secrets(&d.0, &kc, "acme").unwrap();
    assert!(kc.0.borrow().is_empty());
    assert_eq!(load_values(&d.0, &kc, "acme", &fields())["region"], "eu");
    std::fs::create_dir_all(layout::plugin_data_dir(&d.0, "acme").unwrap()).unwrap();
    remove_all(&d.0, &kc, "acme").unwrap();
    assert!(!layout::plugin_config_file(&d.0, "acme").unwrap().exists());
    assert!(!layout::plugin_data_dir(&d.0, "acme").unwrap().exists());
  }
}
