//! Keeps pi's config folder limited to what AION itself configured.
//!
//! Role: the chat model picker must offer ONLY models installed from the Hub (provider
//! `aion-local`) and remote connections created in the Models screen (`aion-remote-*`). pi however
//! lists every model it can authenticate, so leftovers (a hand-made provider in `models.json`, a
//! default model in `settings.json`, credentials in `auth.json`, provider keys inherited from the
//! terminal) would show up as selectable models. [`sanitize`] removes them before every pi spawn
//! (see `pi::pi_environment`) and at startup (`lib.rs`); [`PROVIDER_ENV_VARS`] lists the inherited
//! variables that `pi::pi_environment` removes from pi's environment.
//!
//! Secrets are not touched here: AION keys live in the OS keychain and reach pi only through
//! the environment (CLAUDE.md, "Secrets").

use std::path::Path;

use serde_json::{Value, json};

use super::external::LOCAL_PROVIDER;
use super::remote::PROVIDER_PREFIX;

/// Provider API-key variables that pi turns into built-in providers (anthropic, openai, google...).
/// Removed from pi's inherited environment so a key exported in the user's shell or system does
/// not add models AION did not configure. AION's own variables (`AION_REMOTE_KEY_*`,
/// `AION_LOCAL_API_KEY`) are not listed and are applied after the removal.
pub const PROVIDER_ENV_VARS: &[&str] = &[
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_BASE_URL",
  "AZURE_OPENAI_RESOURCE_NAME",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_CLOUD_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "MISTRAL_API_KEY",
  "GROQ_API_KEY",
  "CEREBRAS_API_KEY",
  "XAI_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "HF_TOKEN",
  "HUGGINGFACE_API_KEY",
  "MOONSHOT_API_KEY",
  "ZAI_API_KEY",
  "MINIMAX_API_KEY",
  "AI_GATEWAY_API_KEY",
  "COPILOT_GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "AWS_BEARER_TOKEN_BEDROCK",
];

/// True for the provider keys AION writes into `models.json`: the engine started from the Hub and
/// the remote connections.
pub fn is_aion_provider(key: &str) -> bool {
  key == LOCAL_PROVIDER || key.starts_with(PROVIDER_PREFIX)
}

/// Returns `models.json` content without any provider that AION does not own.
fn clean_models(mut root: Value) -> Value {
  if let Some(providers) = root.get_mut("providers").and_then(Value::as_object_mut) {
    providers.retain(|k, _| is_aion_provider(k));
  }
  root
}

/// Returns `settings.json` content without a default/enabled model of a foreign provider (pi
/// would otherwise answer with it when the user picked nothing). Other keys are kept.
fn clean_settings(mut root: Value) -> Value {
  let Some(obj) = root.as_object_mut() else { return root };
  let foreign_default =
    obj.get("defaultProvider").and_then(Value::as_str).is_some_and(|p| !is_aion_provider(p));
  if foreign_default {
    obj.remove("defaultProvider");
    obj.remove("defaultModel");
  }
  // `enabledModels` patterns are `provider/id`; keep only AION's.
  if let Some(list) = obj.get_mut("enabledModels").and_then(Value::as_array_mut) {
    list
      .retain(|p| p.as_str().is_some_and(|s| is_aion_provider(s.split('/').next().unwrap_or(""))));
    if list.is_empty() {
      obj.remove("enabledModels");
    }
  }
  root
}

/// Reads a JSON file; `None` when missing or unparsable (left alone then: not ours to repair).
fn read_json(path: &Path) -> Option<Value> {
  serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// Writes `value` to `path` through a temp file, so pi never reads half a file.
fn write_json(path: &Path, value: &Value) -> std::io::Result<()> {
  let tmp = path.with_extension("json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?)?;
  std::fs::rename(&tmp, path)
}

/// Removes from `pi_dir` everything that would make pi offer a model AION did not configure:
/// foreign providers in `models.json`, a foreign default in `settings.json` and any credential in
/// `auth.json` (AION never writes it). Only rewrites a file when it changes; best effort, errors
/// are returned for logging but must not stop pi from starting.
pub fn sanitize(pi_dir: &Path) -> std::io::Result<()> {
  for (name, clean) in
    [("models.json", clean_models as fn(Value) -> Value), ("settings.json", clean_settings)]
  {
    let path = pi_dir.join(name);
    if let Some(old) = read_json(&path) {
      let new = clean(old.clone());
      if new != old {
        write_json(&path, &new)?;
      }
    }
  }
  let auth = pi_dir.join("auth.json");
  if read_json(&auth).is_some_and(|v| v.as_object().is_some_and(|o| !o.is_empty())) {
    write_json(&auth, &json!({}))?;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn dir() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("aion-piconf-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&d).unwrap();
    d
  }

  /// Foreign providers and defaults go away; AION's providers and unrelated keys stay.
  #[test]
  fn removes_foreign_keeps_aion() {
    let d = dir();
    std::fs::write(
      d.join("models.json"),
      json!({"providers": {"custom": {}, "aion-local": {"x": 1}, "aion-remote-compat-c18fbccf": {}}}).to_string(),
    )
    .unwrap();
    std::fs::write(
      d.join("settings.json"),
      json!({"defaultProvider": "custom", "defaultModel": "m", "theme": "dark"}).to_string(),
    )
    .unwrap();
    std::fs::write(d.join("auth.json"), json!({"openai": {"key": "k"}}).to_string()).unwrap();
    sanitize(&d).unwrap();
    let m = read_json(&d.join("models.json")).unwrap();
    let keys: Vec<_> = m["providers"].as_object().unwrap().keys().cloned().collect();
    assert_eq!(keys, ["aion-local", "aion-remote-compat-c18fbccf"]);
    assert_eq!(read_json(&d.join("settings.json")).unwrap(), json!({"theme": "dark"}));
    assert_eq!(read_json(&d.join("auth.json")).unwrap(), json!({}));
    // Idempotent: a second run changes nothing.
    sanitize(&d).unwrap();
    assert_eq!(read_json(&d.join("models.json")).unwrap(), m);
  }

  /// An AION default is kept; missing files are not created.
  #[test]
  fn keeps_aion_default_and_creates_nothing() {
    let d = dir();
    sanitize(&d).unwrap();
    assert!(!d.join("models.json").exists());
    std::fs::write(d.join("settings.json"), json!({"defaultProvider": "aion-local"}).to_string())
      .unwrap();
    sanitize(&d).unwrap();
    assert_eq!(
      read_json(&d.join("settings.json")).unwrap(),
      json!({"defaultProvider": "aion-local"})
    );
  }
}
