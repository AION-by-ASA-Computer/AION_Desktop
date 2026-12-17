//! On-premise model server: an OpenAI-compatible endpoint the company runs itself (typically vLLM
//! on a GPU server of the local network), used from AION like any other model.
//!
//! Role: the Models screen ("On-Premise" tab, `ui/src/screens/models/OnPremTab.tsx`) takes the
//! endpoint address and an API key, tests the connection (`GET <address>/models`) and shows the
//! models found; connecting exposes them to pi as the custom provider [`PROVIDER`] in pi's
//! `models.json`, exactly like Ollama and LM Studio in [`super::external`]. pi stays the only
//! component that talks to the models: the shell only lists them.
//!
//! Secrets: the key lives in the OS keychain ([`crate::secrets`], entry `onprem`) and reaches pi
//! only as the environment variable [`crate::secrets::ONPREM_KEY_ENV`]; `models.json` contains the
//! interpolation `${AION_ONPREM_API_KEY}`, never the key (CLAUDE.md, "Secrets"). Many internal
//! servers need no key, but pi needs a non-empty one to offer the models, so the UI always asks
//! for one (any value works on such servers).
//!
//! Persisted state: `<app data>/onprem.json` with the address and the model list (no secret).

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::secrets;

/// Key of the provider in pi's `models.json` (the `aion-` prefix keeps it apart from providers
/// the user may have configured by hand).
pub const PROVIDER: &str = "aion-onprem";

/// A connection test waits at most this long: a LAN server answers in milliseconds, a wrong
/// address should fail quickly instead of freezing the button.
const TEST_TIMEOUT: Duration = Duration::from_secs(8);

/// Output budget given to pi when the server announces a larger one: servers often report the
/// whole context as "max output", and pi would then reserve all of it for every answer.
const MAX_OUTPUT_TOKENS: u64 = 32_768;

/// One model served by the endpoint, with what the server tells about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OnPremModel {
  pub id: String,
  /// Context window in tokens (vLLM: `max_model_len`), when reported.
  pub context_window: Option<u64>,
  /// Longest answer in tokens, when reported (capped, see [`MAX_OUTPUT_TOKENS`]).
  pub max_output_tokens: Option<u64>,
  /// The model thinks before answering (reasoning models).
  pub reasoning: bool,
  /// The model accepts images.
  pub vision: bool,
}

/// Saved configuration (`onprem.json`): no secret in here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct OnPremConfig {
  /// Base URL of the OpenAI-compatible API, ending before `/models` (e.g. `http://host:8000/v1`).
  pub base_url: String,
  /// The models are offered in the chat.
  pub connected: bool,
  pub models: Vec<OnPremModel>,
}

/// What the UI shows: the saved configuration plus whether a key is in the keychain.
#[derive(Debug, Clone, Serialize)]
pub struct OnPremStatus {
  #[serde(flatten)]
  pub config: OnPremConfig,
  pub key_configured: bool,
}

/// Result of a connection test: the address that worked (it may differ from the typed one, see
/// [`candidate_urls`]) and the models found.
#[derive(Debug, Clone, Serialize)]
pub struct TestResult {
  pub base_url: String,
  pub models: Vec<OnPremModel>,
}

/// Checks and normalizes a typed address: `http(s)://` required (a missing scheme gets `http://`,
/// the usual case on a LAN), surrounding spaces and trailing slashes removed.
pub fn normalize_base_url(input: &str) -> Result<String, String> {
  let trimmed = input.trim().trim_end_matches('/');
  if trimmed.is_empty() {
    return Err("invalid_url: the address is empty".into());
  }
  let with_scheme =
    if trimmed.contains("://") { trimmed.to_string() } else { format!("http://{trimmed}") };
  let url = reqwest::Url::parse(&with_scheme).map_err(|e| format!("invalid_url: {e}"))?;
  if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
    return Err("invalid_url: use an http:// or https:// address".into());
  }
  // Drop a pasted `/models` suffix: the base is what pi needs.
  Ok(with_scheme.trim_end_matches("/models").trim_end_matches('/').to_string())
}

/// Addresses to try, in order: the one typed, then the same with `/v1` appended when it does not
/// already end with it (users often paste the server root, `http://host:8000`).
pub fn candidate_urls(base: &str) -> Vec<String> {
  let mut out = vec![base.to_string()];
  if !base.ends_with("/v1") {
    out.push(format!("{base}/v1"));
  }
  out
}

/// Models of an OpenAI `/models` answer, with the extra fields vLLM (and servers built on it)
/// add: `max_model_len` / `context_length`, and a `capabilities` object. Embedding-only models
/// cannot chat and are left out.
pub fn parse_models(v: &Value) -> Option<Vec<OnPremModel>> {
  let list = v["data"].as_array()?;
  Some(
    list
      .iter()
      .filter_map(|m| {
        let id = m["id"].as_str()?.to_string();
        let caps = &m["capabilities"];
        let embed_only = caps["embeddings"] == true && caps["text_generation"] == false
          || id.to_ascii_lowercase().contains("embed");
        if embed_only {
          return None;
        }
        let context_window = m["max_model_len"]
          .as_u64()
          .or_else(|| m["context_length"].as_u64())
          .or_else(|| caps["limits"]["context_window"].as_u64());
        let max_output_tokens =
          caps["limits"]["max_output_tokens"].as_u64().map(|n| n.min(MAX_OUTPUT_TOKENS));
        Some(OnPremModel {
          id,
          context_window,
          max_output_tokens,
          reasoning: caps["reasoning"] == true || m["reasoning"].is_object(),
          vision: caps["vision"] == true
            || m["input_types"].as_array().is_some_and(|t| t.iter().any(|x| x == "image")),
        })
      })
      .collect(),
  )
}

/// HTTP client for the endpoint. Private-network and loopback hosts bypass the system proxy: a
/// corporate proxy cannot reach (or must not see) a server of the local network.
fn client_for(base_url: &str) -> Result<reqwest::Client, String> {
  let mut builder = reqwest::Client::builder().timeout(TEST_TIMEOUT);
  if is_local_host(base_url) {
    builder = builder.no_proxy();
  }
  builder.build().map_err(|e| e.to_string())
}

/// True for loopback, private IPv4/IPv6 ranges and `.local` / bare host names.
pub fn is_local_host(base_url: &str) -> bool {
  let Ok(url) = reqwest::Url::parse(base_url) else { return false };
  let Some(host) = url.host_str() else { return false };
  match host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>() {
    Ok(std::net::IpAddr::V4(ip)) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
    // Loopback or unique local addresses (fc00::/7).
    Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00,
    Err(_) => host == "localhost" || host.ends_with(".local") || !host.contains('.'),
  }
}

/// Tries the candidate addresses and returns the first that lists models. The error says why the
/// last attempt failed, with a code the UI translates (`unreachable`, `unauthorized`,
/// `not_openai`).
pub async fn test_endpoint(base_url: &str, api_key: &str) -> Result<TestResult, String> {
  let base = normalize_base_url(base_url)?;
  let client = client_for(&base)?;
  let mut last_error = String::new();
  for candidate in candidate_urls(&base) {
    let mut request = client.get(format!("{candidate}/models"));
    if !api_key.trim().is_empty() {
      request = request.bearer_auth(api_key.trim());
    }
    match request.send().await {
      Err(e) => last_error = format!("unreachable: {e}"),
      Ok(resp)
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED
          || resp.status() == reqwest::StatusCode::FORBIDDEN =>
      {
        return Err(format!("unauthorized: the server refused the key ({})", resp.status()));
      }
      Ok(resp) if !resp.status().is_success() => {
        last_error = format!("not_openai: {candidate}/models answered {}", resp.status());
      }
      Ok(resp) => match resp.json::<Value>().await.ok().as_ref().and_then(parse_models) {
        Some(models) => return Ok(TestResult { base_url: candidate, models }),
        None => last_error = format!("not_openai: {candidate}/models is not an OpenAI model list"),
      },
    }
  }
  Err(last_error)
}

/// The provider entry pi reads from `models.json`. The key is the `${VAR}` interpolation pi expands
/// from its environment (a bare name would be taken as a literal key).
pub fn provider_entry(config: &OnPremConfig) -> Value {
  json!({
    "baseUrl": config.base_url,
    "api": "openai-completions",
    "apiKey": format!("${{{}}}", secrets::ONPREM_KEY_ENV),
    "models": config.models.iter().map(|m| {
      let mut entry = json!({
        "id": m.id,
        "reasoning": m.reasoning,
        "input": if m.vision { json!(["text", "image"]) } else { json!(["text"]) },
      });
      if let Some(n) = m.context_window {
        entry["contextWindow"] = json!(n);
      }
      if let Some(n) = m.max_output_tokens {
        entry["maxTokens"] = json!(n);
      }
      entry
    }).collect::<Vec<_>>(),
  })
}

/// Sets (`Some`) or removes (`None`) the [`PROVIDER`] entry, leaving every other provider untouched.
pub fn merge_provider(existing: Value, config: Option<&OnPremConfig>) -> Value {
  let mut root = if existing.is_object() { existing } else { json!({}) };
  if !root["providers"].is_object() {
    root["providers"] = json!({});
  }
  let providers = root["providers"].as_object_mut().expect("providers is an object");
  match config {
    Some(c) if c.connected && !c.models.is_empty() => {
      providers.insert(PROVIDER.to_string(), provider_entry(c));
    }
    _ => {
      providers.remove(PROVIDER);
    }
  }
  root
}

/// Writes pi's `models.json` for `config` (write then rename, so pi never reads half a file).
/// Returns true when the content changed.
fn write_models_json(app: &AppHandle, config: Option<&OnPremConfig>) -> Result<bool, String> {
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("pi");
  let path = dir.join("models.json");
  let existing: Value = std::fs::read_to_string(&path)
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or(Value::Null);
  let merged = merge_provider(existing.clone(), config);
  if merged == existing || (existing.is_null() && config.is_none()) {
    return Ok(false);
  }
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let tmp = dir.join("models.json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(&merged).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
  Ok(true)
}

fn config_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
  Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("onprem.json"))
}

fn load_config(app: &AppHandle) -> OnPremConfig {
  config_path(app)
    .ok()
    .and_then(|p| std::fs::read_to_string(p).ok())
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

fn save_config(app: &AppHandle, config: &OnPremConfig) -> Result<(), String> {
  let path = config_path(app)?;
  if let Some(dir) = path.parent() {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  std::fs::write(path, serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())
}

/// pi reads `models.json` and its environment (the key) only at startup: restart it so the change
/// applies now. A running turn is not killed: the change then applies at the next restart.
fn restart_pi(app: &AppHandle) {
  if let Some(pi) = app.try_state::<crate::pi::PiState>() {
    let _ = pi.restart_if_idle();
  }
}

fn status(app: &AppHandle) -> OnPremStatus {
  OnPremStatus { config: load_config(app), key_configured: secrets::onprem_key_configured() }
}

/// Command `models_onprem_status`: the saved endpoint and whether it is connected.
#[tauri::command]
pub fn models_onprem_status(app: AppHandle) -> OnPremStatus {
  status(&app)
}

/// Command `models_onprem_test`: lists the models of an endpoint without saving anything.
#[tauri::command]
pub async fn models_onprem_test(base_url: String, api_key: String) -> Result<TestResult, String> {
  test_endpoint(&base_url, &api_key).await
}

/// Command `models_onprem_connect`: tests the endpoint, stores the key in the keychain, saves the
/// address and the models, writes pi's provider and restarts pi. An empty `api_key` keeps the key
/// already stored (editing the address does not require typing the key again).
#[tauri::command]
pub async fn models_onprem_connect(
  app: AppHandle,
  base_url: String,
  api_key: String,
) -> Result<OnPremStatus, String> {
  let key = if api_key.trim().is_empty() {
    secrets::onprem_key().ok_or_else(|| {
      "missing_key: enter an API key (any value if the server needs none)".to_string()
    })?
  } else {
    api_key.trim().to_string()
  };
  let tested = test_endpoint(&base_url, &key).await?;
  if tested.models.is_empty() {
    return Err("no_models: the server lists no chat model".into());
  }
  secrets::save_onprem_key(&key)?;
  let config = OnPremConfig { base_url: tested.base_url, connected: true, models: tested.models };
  save_config(&app, &config)?;
  write_models_json(&app, Some(&config))?;
  // Always restart: even with an unchanged models.json the key in pi's environment may be new.
  restart_pi(&app);
  Ok(status(&app))
}

/// Command `models_onprem_disconnect`: stops offering the models, removes the key from the keychain
/// and pi's provider; the address stays filled in for next time.
#[tauri::command]
pub fn models_onprem_disconnect(app: AppHandle) -> Result<OnPremStatus, String> {
  let mut config = load_config(&app);
  config.connected = false;
  save_config(&app, &config)?;
  secrets::delete_onprem_key()?;
  write_models_json(&app, None)?;
  restart_pi(&app);
  Ok(status(&app))
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The answer of the real test server (vLLM-based, with a `capabilities` block): context,
  /// output cap, reasoning and no vision are read; an embedding model is dropped.
  #[test]
  fn parses_vllm_model_list() {
    let v = json!({"object":"list","data":[
      {"id":"AION-Qwen4-35B-A3B-TF","max_model_len":262144,"context_length":262144,
       "capabilities":{"text_generation":true,"reasoning":true,"vision":false,"embeddings":false,
         "limits":{"context_window":262144,"max_output_tokens":262143}},
       "input_types":["text"]},
      {"id":"bge-m3-embed","capabilities":{"embeddings":true,"text_generation":false}}
    ]});
    let models = parse_models(&v).unwrap();
    assert_eq!(
      models,
      vec![OnPremModel {
        id: "AION-Qwen4-35B-A3B-TF".into(),
        context_window: Some(262_144),
        max_output_tokens: Some(MAX_OUTPUT_TOKENS),
        reasoning: true,
        vision: false,
      }]
    );
    // A plain OpenAI list (no extras) still works.
    let plain = parse_models(&json!({"data":[{"id":"m"}]})).unwrap();
    assert_eq!(plain[0].context_window, None);
    assert!(parse_models(&json!({"error":"x"})).is_none());
  }

  /// Typed addresses are normalized; the server root also tries `/v1`.
  #[test]
  fn normalizes_addresses() {
    assert_eq!(
      normalize_base_url(" http://192.168.1.5:8000/qwen3/v1/ ").unwrap(),
      "http://192.168.1.5:8000/qwen3/v1"
    );
    assert_eq!(
      normalize_base_url("192.168.1.5:8000/v1/models").unwrap(),
      "http://192.168.1.5:8000/v1"
    );
    assert!(normalize_base_url("ftp://x").is_err());
    assert!(normalize_base_url("  ").is_err());
    assert_eq!(candidate_urls("http://h:8000"), vec!["http://h:8000", "http://h:8000/v1"]);
    assert_eq!(candidate_urls("http://h:8000/v1"), vec!["http://h:8000/v1"]);
  }

  /// LAN and loopback hosts skip the system proxy; public hosts do not.
  #[test]
  fn local_hosts() {
    assert!(is_local_host("http://192.168.193.105:8000/v1"));
    assert!(is_local_host("http://10.0.0.2/v1"));
    assert!(is_local_host("http://gpu-server:8000/v1"));
    assert!(is_local_host("http://localhost:8000"));
    assert!(!is_local_host("https://api.example.com/v1"));
  }

  /// The provider names the key's environment variable, never the key; other providers survive,
  /// and disconnecting removes only ours.
  #[test]
  fn provider_never_contains_the_key() {
    let config = OnPremConfig {
      base_url: "http://h/v1".into(),
      connected: true,
      models: vec![OnPremModel {
        id: "m".into(),
        context_window: Some(1000),
        max_output_tokens: None,
        reasoning: true,
        vision: true,
      }],
    };
    let existing = json!({"providers":{"aion-ollama":{"baseUrl":"x"}}});
    let with = merge_provider(existing.clone(), Some(&config));
    let p = &with["providers"][PROVIDER];
    assert_eq!(p["apiKey"], format!("${{{}}}", secrets::ONPREM_KEY_ENV));
    assert_eq!(
      p["models"][0],
      json!({"id":"m","reasoning":true,"input":["text","image"],"contextWindow":1000})
    );
    assert_eq!(merge_provider(with, None), existing);
  }

  /// Real server from the request (ignored: needs the company LAN).
  /// `cargo test --lib models::onprem::tests::real_ -- --ignored --nocapture`
  #[tokio::test]
  #[ignore]
  async fn real_endpoint_lists_models() {
    let r = test_endpoint("http://192.168.193.105:8000/qwen3/v1", "any").await.unwrap();
    println!("{r:?}");
    assert!(!r.models.is_empty());
  }
}
