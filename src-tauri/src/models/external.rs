//! Other inference engines already on the user's computer: Ollama and LM Studio.
//!
//! Role: AION runs GGUF models with its own llama.cpp (see `runtime.rs`), but many users already
//! have Ollama or LM Studio with models downloaded. Duplicating those multi-GB files would be
//! wasteful, so the shell detects the two apps on their well-known loopback ports (11434 and
//! 1234), lists the models they serve, and, when the user connects one, exposes it to pi as an
//! OpenAI-compatible provider by writing pi's `models.json` in the app-owned agent folder
//! (docs: "Ollama e LM Studio già installati si possono usare come provider, senza duplicare i
//! modelli"). The apps stay in charge of their own models and processes: AION never starts,
//! stops or modifies them.
//!
//! Security: probes go to loopback only and bypass any system proxy (a corporate proxy must
//! never see, or answer for, `127.0.0.1`). `models.json` holds the placeholder key `local`
//! that these servers ignore, never a real secret.
//!
//! Used by: the `models_external_*` commands below, called from the Models screen.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

/// Engines other than the one AION installs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
  Ollama,
  LmStudio,
}

impl Kind {
  pub const ALL: [Kind; 2] = [Kind::Ollama, Kind::LmStudio];

  fn name(self) -> &'static str {
    match self {
      Kind::Ollama => "Ollama",
      Kind::LmStudio => "LM Studio",
    }
  }

  /// Well-known default port of the engine's local server.
  fn port(self) -> u16 {
    match self {
      Kind::Ollama => 11434,
      Kind::LmStudio => 1234,
    }
  }

  /// Key of the provider in pi's `models.json`. The `aion-` prefix keeps it apart from any
  /// provider the user may have configured by hand.
  fn provider_key(self) -> &'static str {
    match self {
      Kind::Ollama => "aion-ollama",
      Kind::LmStudio => "aion-lmstudio",
    }
  }

  /// Endpoint that lists the models; also what tells us the server is up.
  fn probe_path(self) -> &'static str {
    match self {
      Kind::Ollama => "/api/tags",
      Kind::LmStudio => "/v1/models",
    }
  }
}

/// A model served by an external engine.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ExternalModel {
  pub id: String,
  /// Size on disk when the engine reports it (Ollama does, LM Studio does not).
  pub size_bytes: Option<u64>,
}

/// What the UI shows for one engine.
#[derive(Debug, Clone, Serialize)]
pub struct ExternalEngine {
  pub kind: Kind,
  pub name: &'static str,
  pub base_url: String,
  /// The app seems to be installed on this computer.
  pub installed: bool,
  /// Its local server answers right now.
  pub running: bool,
  /// The user chose to use it from AION (its models are exposed to pi).
  pub connected: bool,
  pub models: Vec<ExternalModel>,
}

/// Models of an Ollama `/api/tags` answer.
pub fn parse_ollama_tags(v: &Value) -> Vec<ExternalModel> {
  v["models"]
    .as_array()
    .map(|l| {
      l.iter()
        .filter_map(|m| {
          Some(ExternalModel { id: m["name"].as_str()?.to_owned(), size_bytes: m["size"].as_u64() })
        })
        .collect()
    })
    .unwrap_or_default()
}

/// Models of an OpenAI-style `/v1/models` answer. LM Studio also lists embedding models; those
/// cannot chat, so ids that look like embedders are left out.
pub fn parse_openai_models(v: &Value) -> Vec<ExternalModel> {
  v["data"]
    .as_array()
    .map(|l| {
      l.iter()
        .filter_map(|m| m["id"].as_str())
        .filter(|id| !id.to_ascii_lowercase().contains("embed"))
        .map(|id| ExternalModel { id: id.to_owned(), size_bytes: None })
        .collect()
    })
    .unwrap_or_default()
}

/// True when the engine's app or CLI exists in its usual places.
fn is_installed(kind: Kind) -> bool {
  let home =
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
  let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
  let mut paths: Vec<PathBuf> = Vec::new();
  match kind {
    Kind::Ollama => {
      paths.extend(
        [
          "/Applications/Ollama.app",
          "/usr/local/bin/ollama",
          "/usr/bin/ollama",
          "/opt/homebrew/bin/ollama",
        ]
        .map(PathBuf::from),
      );
      paths.extend(local.iter().map(|l| l.join("Programs").join("Ollama").join("ollama.exe")));
    }
    Kind::LmStudio => {
      paths.push(PathBuf::from("/Applications/LM Studio.app"));
      paths.extend(home.iter().map(|h| h.join(".lmstudio")));
      paths.extend(local.iter().map(|l| l.join("Programs").join("LM Studio")));
    }
  }
  paths.iter().any(|p| p.exists())
}

/// Asks the engine's local server for its models. `None` when nothing answers.
async fn probe_models(kind: Kind) -> Option<Vec<ExternalModel>> {
  // `no_proxy`: the request must go straight to loopback even when a system proxy is set.
  let client =
    reqwest::Client::builder().no_proxy().timeout(Duration::from_millis(900)).build().ok()?;
  let url = format!("http://127.0.0.1:{}{}", kind.port(), kind.probe_path());
  let v: Value = client.get(url).send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
  Some(match kind {
    Kind::Ollama => parse_ollama_tags(&v),
    Kind::LmStudio => parse_openai_models(&v),
  })
}

/// The provider entry pi reads from `models.json` (OpenAI-compatible chat endpoint).
pub fn provider_entry(kind: Kind, models: &[ExternalModel]) -> Value {
  json!({
    "baseUrl": format!("http://127.0.0.1:{}/v1", kind.port()),
    "api": "openai-completions",
    // Placeholder: both servers ignore it, pi needs a non-empty value to offer the models.
    "apiKey": "local",
    "models": models.iter().map(|m| json!({ "id": m.id })).collect::<Vec<_>>(),
  })
}

/// Key of the provider that exposes the engine AION itself started (oMLX or Strata).
pub const LOCAL_PROVIDER: &str = "aion-local";

/// Provider entry for the engine AION started. The key is NOT written: `apiKey` is the
/// `${VAR}` interpolation pi expands from its environment (the shell sets the variable when it
/// starts pi), so the per-session secret never reaches a file (CLAUDE.md, "Secrets"). The `${}` is
/// required: pi treats a bare name as a literal key, and the engine would answer 401.
pub fn local_provider_entry(base_url: &str, model_id: &str) -> Value {
  json!({
    "baseUrl": base_url,
    "api": "openai-completions",
    "apiKey": format!("${{{}}}", super::runtime::LOCAL_KEY_ENV),
    "models": [{ "id": model_id }],
  })
}

/// Sets or removes the `aion-local` provider in an existing `models.json`, leaving everything
/// else untouched. `None` removes it (no engine of that kind is running).
pub fn merge_local_provider(existing: Value, provider: Option<(&str, &str)>) -> Value {
  let mut root = if existing.is_object() { existing } else { json!({}) };
  if !root["providers"].is_object() {
    root["providers"] = json!({});
  }
  let providers = root["providers"].as_object_mut().expect("providers is an object");
  match provider {
    Some((base, model)) => {
      providers.insert(LOCAL_PROVIDER.to_owned(), local_provider_entry(base, model));
    }
    None => {
      providers.remove(LOCAL_PROVIDER);
    }
  }
  root
}

/// Writes the `aion-local` provider for the running engine into pi's `models.json` (or removes
/// it). Returns true when the file changed. Called by the shell right before pi is restarted, so
/// pi's model list always matches the engine that is actually running.
pub fn sync_local_provider(
  app: &AppHandle,
  provider: Option<(String, String)>,
) -> Result<bool, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("pi");
  let path = dir.join("models.json");
  let existing: Value = std::fs::read_to_string(&path)
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or(Value::Null);
  // Nothing to remove and no file yet: do not create one.
  if existing.is_null() && provider.is_none() {
    return Ok(false);
  }
  let merged = merge_local_provider(
    existing.clone(),
    provider.as_ref().map(|(b, m)| (b.as_str(), m.as_str())),
  );
  if merged == existing {
    return Ok(false);
  }
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  // Write then rename, so pi never reads a half-written file.
  let tmp = dir.join("models.json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(&merged).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
  Ok(true)
}

/// Adds or removes AION's provider entries in an existing `models.json`, leaving everything
/// else untouched. `connected` lists the engines to expose with their current models.
pub fn merge_models_json(existing: Value, connected: &[(Kind, Vec<ExternalModel>)]) -> Value {
  let mut root = if existing.is_object() { existing } else { json!({}) };
  if !root["providers"].is_object() {
    root["providers"] = json!({});
  }
  for kind in Kind::ALL {
    let providers = root["providers"].as_object_mut().expect("providers is an object");
    match connected.iter().find(|(k, _)| *k == kind) {
      Some((_, models)) if !models.is_empty() => {
        providers.insert(kind.provider_key().to_owned(), provider_entry(kind, models));
      }
      // Disconnected, or connected with no model to offer: no entry.
      _ => {
        providers.remove(kind.provider_key());
      }
    }
  }
  root
}

fn config_path(app: &AppHandle) -> PathBuf {
  app.path().app_data_dir().unwrap_or_default().join("external.json")
}

/// Engines the user chose to connect, from `external.json`.
fn load_connected(app: &AppHandle) -> Vec<Kind> {
  std::fs::read_to_string(config_path(app))
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

fn save_connected(app: &AppHandle, list: &[Kind]) -> Result<(), String> {
  let path = config_path(app);
  if let Some(dir) = path.parent() {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  std::fs::write(path, serde_json::to_vec(list).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())
}

/// Writes pi's `models.json` for the given connected engines. Returns true when the file
/// content changed (so pi must be restarted to pick it up).
fn write_models_json(dir: &Path, connected: &[(Kind, Vec<ExternalModel>)]) -> Result<bool, String> {
  let path = dir.join("models.json");
  let existing: Value = std::fs::read_to_string(&path)
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or(Value::Null);
  // Nothing connected and no file yet: do not create one (it would restart pi for nothing).
  if existing.is_null() && connected.is_empty() {
    return Ok(false);
  }
  let merged = merge_models_json(existing.clone(), connected);
  if merged == existing {
    return Ok(false);
  }
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  // Write then rename, so pi never reads a half-written file.
  let tmp = dir.join("models.json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(&merged).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
  Ok(true)
}

/// Detects both engines and, for the connected ones that are running, refreshes pi's provider
/// list (a model pulled in Ollama since last time appears without any action).
async fn status_and_sync(app: &AppHandle) -> Result<Vec<ExternalEngine>, String> {
  let connected = load_connected(app);
  let mut out = Vec::new();
  let mut expose = Vec::new();
  for kind in Kind::ALL {
    let probed = probe_models(kind).await;
    let is_connected = connected.contains(&kind);
    if is_connected && let Some(models) = &probed {
      expose.push((kind, models.clone()));
    }
    out.push(ExternalEngine {
      kind,
      name: kind.name(),
      base_url: format!("http://127.0.0.1:{}", kind.port()),
      installed: is_installed(kind),
      running: probed.is_some(),
      connected: is_connected,
      models: probed.unwrap_or_default(),
    });
  }
  sync_pi(app, &connected, expose)?;
  Ok(out)
}

/// Applies the exposure to pi's folder. A connected engine that is currently down keeps the
/// entry it had (it simply fails to answer, like any offline provider).
fn sync_pi(
  app: &AppHandle,
  connected: &[Kind],
  expose: Vec<(Kind, Vec<ExternalModel>)>,
) -> Result<(), String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("pi");
  // Keep entries of connected-but-down engines: only touch what we can see or must remove.
  let existing: Value = std::fs::read_to_string(dir.join("models.json"))
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or(Value::Null);
  let mut keep = expose;
  for kind in connected {
    if !keep.iter().any(|(k, _)| k == kind) {
      let old = existing["providers"][kind.provider_key()]["models"]
        .as_array()
        .map(|l| {
          l.iter()
            .filter_map(|m| {
              m["id"].as_str().map(|id| ExternalModel { id: id.to_owned(), size_bytes: None })
            })
            .collect::<Vec<_>>()
        })
        .unwrap_or_default();
      keep.push((*kind, old));
    }
  }
  if write_models_json(&dir, &keep)? {
    // pi reads models.json at startup: restart it if idle so the models show up.
    if let Some(pi) = app.try_state::<crate::pi::PiState>() {
      let _ = pi.restart_if_idle();
    }
  }
  Ok(())
}

/// Command `models_external_status`: which of Ollama and LM Studio are installed, running and
/// connected, and the models each serves.
#[tauri::command]
pub async fn models_external_status(app: AppHandle) -> Result<Vec<ExternalEngine>, String> {
  status_and_sync(&app).await
}

/// Command `models_external_connect`: exposes (or stops exposing) an engine's models to pi.
#[tauri::command]
pub async fn models_external_connect(
  app: AppHandle,
  kind: Kind,
  connect: bool,
) -> Result<Vec<ExternalEngine>, String> {
  let mut list = load_connected(&app);
  list.retain(|k| *k != kind);
  if connect {
    if probe_models(kind).await.is_none() {
      return Err(format!("not_running: {} is not running", kind.name()));
    }
    list.push(kind);
  }
  save_connected(&app, &list)?;
  status_and_sync(&app).await
}

#[cfg(test)]
mod tests {
  use super::*;

  fn m(id: &str) -> ExternalModel {
    ExternalModel { id: id.into(), size_bytes: None }
  }

  #[test]
  fn parses_both_listings() {
    let o = parse_ollama_tags(
      &json!({"models":[{"name":"qwen3:8b","size":5200000000u64},{"name":"llama3.2:3b","size":2000000000u64}]}),
    );
    assert_eq!(o.len(), 2);
    assert_eq!(o[0].size_bytes, Some(5_200_000_000));
    let l = parse_openai_models(
      &json!({"data":[{"id":"qwen3-8b"},{"id":"text-embedding-nomic-embed-text-v1.5"}]}),
    );
    assert_eq!(l, vec![m("qwen3-8b")], "embedding models are not chat models");
    assert!(parse_ollama_tags(&json!({})).is_empty());
  }

  /// Scenario: connecting adds only AION's provider, keeps the user's own providers, and
  /// disconnecting removes only what AION added.
  #[test]
  fn merge_keeps_foreign_providers() {
    let existing = json!({"providers":{"mine":{"baseUrl":"http://x"}},"other":1});
    let with = merge_models_json(existing, &[(Kind::Ollama, vec![m("qwen3:8b")])]);
    assert_eq!(with["providers"]["mine"]["baseUrl"], "http://x");
    assert_eq!(with["other"], 1);
    assert_eq!(with["providers"]["aion-ollama"]["baseUrl"], "http://127.0.0.1:11434/v1");
    assert_eq!(with["providers"]["aion-ollama"]["models"][0]["id"], "qwen3:8b");
    assert_eq!(with["providers"]["aion-ollama"]["apiKey"], "local");
    let without = merge_models_json(with, &[]);
    assert!(without["providers"].get("aion-ollama").is_none());
    assert_eq!(without["providers"]["mine"]["baseUrl"], "http://x");
  }

  /// Scenario: the file is rewritten only when its content changes, so pi is not restarted for nothing.
  #[test]
  fn write_reports_changes_only() {
    let dir = std::env::temp_dir().join(format!("aion-ext-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let set = vec![(Kind::LmStudio, vec![m("qwen3-8b")])];
    assert!(write_models_json(&dir, &set).unwrap());
    assert!(!write_models_json(&dir, &set).unwrap());
    assert!(write_models_json(&dir, &[]).unwrap());
  }

  /// The engine AION started is exposed to pi as a custom provider that names the key's
  /// environment variable instead of containing the key, and other providers survive.
  #[test]
  fn local_provider_never_contains_the_key() {
    let existing =
      json!({"providers": {"mine": {"baseUrl": "x"}, "aion-ollama": {"baseUrl": "y"}}});
    let with =
      merge_local_provider(existing.clone(), Some(("http://127.0.0.1:9000/v1", "model-a")));
    let p = &with["providers"][LOCAL_PROVIDER];
    assert_eq!(p["baseUrl"], "http://127.0.0.1:9000/v1");
    assert_eq!(p["models"][0]["id"], "model-a");
    assert_eq!(p["apiKey"], format!("${{{}}}", crate::models::runtime::LOCAL_KEY_ENV));
    assert!(with["providers"]["mine"].is_object() && with["providers"]["aion-ollama"].is_object());
    // Stopping the engine removes only our entry.
    let without = merge_local_provider(with, None);
    assert!(without["providers"][LOCAL_PROVIDER].is_null());
    assert_eq!(without, existing);
  }
}
