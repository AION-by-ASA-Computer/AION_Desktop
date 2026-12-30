//! Remote models: connections to models that run elsewhere (OpenAI, Anthropic, Google Gemini, or
//! any OpenAI-compatible server such as vLLM on the company network), used from AION like any
//! other model.
//!
//! Role: the Models screen ("Remote" tab, `ui/src/screens/models/RemoteTab.tsx`) works exactly like
//! the model settings of AION Agents: the user adds a **connection** (type + API key + address when
//! needed), tests it to list the models the provider serves, picks one, names it and saves. One
//! connection is one model; the same provider can be connected several times (two keys, two
//! servers). This module replaces the former `onprem.rs` (one on-premise server) and the fixed list
//! of provider keys of `secrets.rs`.
//!
//! pi stays the only component that talks to the models: each enabled connection becomes a custom
//! provider (`aion-remote-<type>-<id>`) in pi's `models.json`; the shell only lists models (probe)
//! and stores the configuration.
//!
//! Secrets (CLAUDE.md, "Secrets"): the key of a connection lives only in the OS keychain
//! ([`crate::secrets`], entry `remote:<id>`) and reaches pi only as the environment variable
//! [`secrets::remote_env_var`]; `models.json` holds the `${VARIABLE}` interpolation, never the key,
//! and no command returns a key to the WebView (only whether one is stored). Connection ids are
//! generated here, never taken from the UI, so the UI cannot choose which variable is exported.
//!
//! Persisted state: `<app data>/remote_models.json` (no secret).
//!
//! Migration: [`migrate_at`] converts what the old screens stored (the on-premise server and the
//! provider keys) the first time the app starts with this module.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::secrets::{self, KeyStore};

/// Prefix of the providers this module owns in pi's `models.json`; every entry with it is
/// rewritten on each sync, anything else (Ollama, LM Studio, local model, hand-made) is untouched.
pub const PROVIDER_PREFIX: &str = "aion-remote-";

/// Provider key of the old on-premise screen, removed from `models.json` by the migration.
const LEGACY_ONPREM_PROVIDER: &str = "aion-onprem";

/// A connection test waits at most this long: a LAN server answers in milliseconds, a wrong
/// address should fail quickly instead of freezing the button.
const TEST_TIMEOUT: Duration = Duration::from_secs(8);

/// Longest wait for the optional limits of a gateway (see [`fill_missing_limits`]): the model list
/// already arrived, so a server that does not have them must not hold the test back.
const LIMITS_TIMEOUT: Duration = Duration::from_secs(3);

/// Models asked one by one for their context (see [`context_from_tokenize`]). A company gateway lists
/// a handful; a public one with hundreds must not receive a burst of requests for a connection test.
const MAX_TOKENIZE_PROBES: usize = 16;

/// Output budget given to pi when the server announces a larger one: servers often report the
/// whole context as "max output", and pi would then reserve all of it for every answer.
const MAX_OUTPUT_TOKENS: u64 = 32_768;

/// Substrings of OpenAI model ids that cannot chat (embeddings, speech, images, moderation); the
/// OpenAI list mixes them with the chat models.
const NON_CHAT_MARKERS: &[&str] = &[
  "embed",
  "whisper",
  "tts",
  "dall-e",
  "moderation",
  "transcribe",
  "gpt-image",
  "realtime",
  "audio",
];

/// The four kinds of connection the UI offers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
  #[serde(rename = "openai")]
  OpenAi,
  #[serde(rename = "anthropic")]
  Anthropic,
  #[serde(rename = "gemini")]
  Gemini,
  /// Any server speaking the OpenAI API (vLLM, LM Studio on another machine, gateways…).
  #[serde(rename = "openai_compatible")]
  OpenAiCompatible,
}

impl Kind {
  /// Short tag used inside the pi provider key.
  fn tag(self) -> &'static str {
    match self {
      Kind::OpenAi => "openai",
      Kind::Anthropic => "anthropic",
      Kind::Gemini => "gemini",
      Kind::OpenAiCompatible => "compat",
    }
  }

  /// Address used when the user types none. `None` means the address is mandatory.
  fn default_base_url(self) -> Option<&'static str> {
    match self {
      Kind::OpenAi => Some("https://api.openai.com/v1"),
      Kind::Anthropic => Some("https://api.anthropic.com"),
      Kind::Gemini => Some("https://generativelanguage.googleapis.com/v1beta"),
      Kind::OpenAiCompatible => None,
    }
  }

  /// The `api` pi uses to talk to the provider (`models.json`).
  fn pi_api(self) -> &'static str {
    match self {
      // The official OpenAI API is spoken through the Responses API, as pi's built-in provider does.
      Kind::OpenAi => "openai-responses",
      Kind::Anthropic => "anthropic-messages",
      Kind::Gemini => "google-generative-ai",
      Kind::OpenAiCompatible => "openai-completions",
    }
  }

  /// Id of the legacy keychain entry (`secrets::LEGACY_PROVIDERS`) that held this kind's key.
  fn legacy_id(self) -> Option<&'static str> {
    match self {
      Kind::OpenAi => Some("openai"),
      Kind::Anthropic => Some("anthropic"),
      Kind::Gemini => Some("gemini"),
      Kind::OpenAiCompatible => None,
    }
  }
}

/// One model found by a probe, with what the provider tells about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteModel {
  pub id: String,
  /// Human name when the provider gives one (Anthropic, Gemini).
  #[serde(default)]
  pub display_name: Option<String>,
  /// Context window in tokens, when reported.
  pub context_window: Option<u64>,
  /// Longest answer in tokens, when reported (capped, see [`MAX_OUTPUT_TOKENS`]).
  pub max_output_tokens: Option<u64>,
  /// The model thinks before answering (reasoning models).
  pub reasoning: bool,
  /// The model accepts images.
  pub vision: bool,
}

/// A saved connection (one model). Contains no secret.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Connection {
  /// Generated by the shell: 8 characters `[a-z0-9]` (see [`valid_id`]).
  pub id: String,
  pub kind: Kind,
  /// Name shown in the chat's model picker.
  pub display_name: String,
  /// Model id sent to the provider.
  pub model_id: String,
  /// Address of the API; `None` uses the kind's default.
  pub base_url: Option<String>,
  /// Context pi works with: the model's own, or a smaller one chosen by the user.
  pub context_window: Option<u64>,
  /// Context the server declared for the model at the last test: the ceiling of `context_window`.
  /// `None` when the server does not say, and in connections saved before this field existed.
  #[serde(default)]
  pub model_context: Option<u64>,
  pub max_output_tokens: Option<u64>,
  pub reasoning: bool,
  pub vision: bool,
  /// Offered in the chat. A disabled connection keeps its key and settings.
  pub enabled: bool,
}

/// Content of `remote_models.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Store {
  /// The one-time migration of the old screens already ran.
  #[serde(default)]
  migrated: bool,
  #[serde(default)]
  connections: Vec<Connection>,
}

/// A connection plus whether its key is in the keychain (the key itself never leaves the shell).
#[derive(Debug, Clone, Serialize)]
pub struct ConnectionView {
  #[serde(flatten)]
  pub connection: Connection,
  pub key_configured: bool,
}

/// What the UI shows: the connections and the old provider keys still waiting for a model.
#[derive(Debug, Clone, Serialize)]
pub struct RemoteStatus {
  pub connections: Vec<ConnectionView>,
  /// Kinds (`openai`, `anthropic`, `gemini`) with a key saved by the old keys screen and no
  /// connection yet: the UI offers to pick their model.
  pub legacy_keys: Vec<String>,
}

/// Result of a connection test: the address that worked (it may differ from the typed one, see
/// [`candidate_urls`]), how long the provider took and the models found.
#[derive(Debug, Clone, Serialize)]
pub struct ProbeResult {
  pub base_url: String,
  pub latency_ms: u64,
  pub models: Vec<RemoteModel>,
}

/// What the UI sends to create (`id` empty) or update (`id` set) a connection.
#[derive(Debug, Clone, Deserialize)]
pub struct SaveInput {
  pub id: Option<String>,
  pub kind: Kind,
  pub display_name: String,
  pub model_id: String,
  pub base_url: Option<String>,
  /// Empty keeps the stored key (editing) or reuses the legacy one (creating).
  pub api_key: Option<String>,
  pub context_window: Option<u64>,
  /// Context the server declared for this model, when a test found it (see [`Connection`]).
  #[serde(default)]
  pub model_context: Option<u64>,
  pub max_output_tokens: Option<u64>,
  pub reasoning: bool,
  pub vision: bool,
  pub enabled: bool,
}

// ---------------------------------------------------------------------------------------------
// Addresses and probing
// ---------------------------------------------------------------------------------------------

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

/// The address to use for `kind`: the typed one (normalized) or the kind's default. Anthropic's
/// base is the host root: pi (and the probe) add `/v1` themselves, so a pasted `/v1` is dropped.
pub fn resolve_base(kind: Kind, typed: Option<&str>) -> Result<String, String> {
  let typed = typed.map(str::trim).filter(|s| !s.is_empty());
  let base = match (typed, kind.default_base_url()) {
    (Some(t), _) => normalize_base_url(t)?,
    (None, Some(d)) => d.to_string(),
    (None, None) => return Err("invalid_url: the server address is required".into()),
  };
  Ok(if kind == Kind::Anthropic { base.trim_end_matches("/v1").to_string() } else { base })
}

/// Addresses to try, in order: the one typed, then (OpenAI-compatible servers only) the same with
/// `/v1` appended when it does not already end with it (users often paste the server root,
/// `http://host:8000`). The official providers have one fixed layout.
pub fn candidate_urls(kind: Kind, base: &str) -> Vec<String> {
  let mut out = vec![base.to_string()];
  if kind == Kind::OpenAiCompatible && !base.ends_with("/v1") {
    out.push(format!("{base}/v1"));
  }
  out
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

/// HTTP client for the endpoint. Private-network and loopback hosts bypass the system proxy: a
/// corporate proxy cannot reach (or must not see) a server of the local network.
fn client_for(base_url: &str) -> Result<reqwest::Client, String> {
  let mut builder = reqwest::Client::builder().timeout(TEST_TIMEOUT);
  if is_local_host(base_url) {
    builder = builder.no_proxy();
  }
  builder.build().map_err(|e| e.to_string())
}

/// True when the id belongs to a model that cannot chat (embedding, speech, image, moderation).
fn is_non_chat_id(id: &str) -> bool {
  let id = id.to_ascii_lowercase();
  NON_CHAT_MARKERS.iter().any(|m| id.contains(m))
}

/// Models of an OpenAI-style `/models` answer, with the extra fields vLLM (and servers built on it)
/// add: `max_model_len` / `context_length`, and a `capabilities` object. Embedding-only models
/// cannot chat and are left out; on the official OpenAI list (`strict`) so are speech/image ones.
pub fn parse_openai_models(v: &Value, strict: bool) -> Option<Vec<RemoteModel>> {
  let list = v["data"].as_array()?;
  Some(
    list
      .iter()
      .filter_map(|m| {
        let id = m["id"].as_str()?.to_string();
        let caps = &m["capabilities"];
        let embed_only = caps["embeddings"] == true && caps["text_generation"] == false
          || id.to_ascii_lowercase().contains("embed")
          || (strict && is_non_chat_id(&id));
        if embed_only {
          return None;
        }
        // Servers disagree on the field names: vLLM (`max_model_len`), OpenRouter
        // (`context_length`, `top_provider`), LiteLLM-style routers (`max_input_tokens`,
        // `context_window`), OpenAI-like `capabilities.limits`. Take the first one present.
        let context_window = m["max_model_len"]
          .as_u64()
          .or_else(|| m["context_length"].as_u64())
          .or_else(|| m["context_window"].as_u64())
          .or_else(|| m["max_context_length"].as_u64())
          .or_else(|| m["max_input_tokens"].as_u64())
          .or_else(|| m["top_provider"]["context_length"].as_u64())
          .or_else(|| caps["limits"]["context_window"].as_u64());
        let max_output_tokens = caps["limits"]["max_output_tokens"]
          .as_u64()
          .or_else(|| m["max_output_tokens"].as_u64())
          .or_else(|| m["max_completion_tokens"].as_u64())
          .or_else(|| m["top_provider"]["max_completion_tokens"].as_u64())
          .map(|n| n.min(MAX_OUTPUT_TOKENS));
        let modality_has_image =
          |k: &str| m["architecture"][k].as_array().is_some_and(|t| t.iter().any(|x| x == "image"));
        Some(RemoteModel {
          id,
          display_name: None,
          context_window,
          max_output_tokens,
          reasoning: caps["reasoning"] == true || m["reasoning"].is_object(),
          vision: caps["vision"] == true
            || m["input_types"].as_array().is_some_and(|t| t.iter().any(|x| x == "image"))
            || modality_has_image("input_modalities")
            || m["supports_vision"] == true,
        })
      })
      .collect(),
  )
}

/// Completes `models` with the limits of a LiteLLM `/model/info` answer, matched by name. Only what
/// the model list left out is filled: what the server says about itself comes first. A gateway can
/// serve one name from several deployments, and the request may land on any: the smallest limit wins.
fn merge_model_info(models: &mut [RemoteModel], info: &Value) {
  let Some(entries) = info["data"].as_array() else { return };
  for model in models {
    let of_model = || entries.iter().filter(|e| e["model_name"] == model.id.as_str());
    let smallest = |field: &str| of_model().filter_map(|e| e["model_info"][field].as_u64()).min();
    let supports = |field: &str| of_model().any(|e| e["model_info"][field] == true);
    let (context, output) = (smallest("max_input_tokens"), smallest("max_output_tokens"));
    let (reasoning, vision) = (supports("supports_reasoning"), supports("supports_vision"));
    model.context_window = model.context_window.or(context);
    model.max_output_tokens = model.max_output_tokens.or(output.map(|n| n.min(MAX_OUTPUT_TOKENS)));
    model.reasoning |= reasoning;
    model.vision |= vision;
  }
}

/// Context of one model from the answer of vLLM's `/tokenize`, which carries `max_model_len`.
/// Routers that forward requests to the model server (AION Router) list bare ids but pass this call
/// through, so the figure is the real one of the server behind them. It generates nothing. The text
/// goes as a chat message, not as `prompt`: AION Router adds an empty `messages` to every request
/// without one, and vLLM refuses it.
async fn context_from_tokenize(
  client: reqwest::Client,
  base: String,
  key: String,
  id: String,
) -> Option<u64> {
  let mut request = client
    .post(format!("{base}/tokenize"))
    .timeout(LIMITS_TIMEOUT)
    .json(&json!({"model": id, "messages": [{"role": "user", "content": "hi"}]}));
  if !key.is_empty() {
    request = request.bearer_auth(key);
  }
  let resp = request.send().await.ok().filter(|r| r.status().is_success())?;
  resp.json::<Value>().await.ok()?["max_model_len"].as_u64().filter(|n| *n > 0)
}

/// Asks a gateway for the limits its model list does not carry: first LiteLLM's `/model/info` (one
/// request for all the models), then `/tokenize` for each model still unknown. Best effort: any
/// other server answers with an error and the models stay as they are, for the user to complete.
async fn fill_missing_limits(
  client: &reqwest::Client,
  base: &str,
  key: &str,
  models: &mut [RemoteModel],
) {
  if models.iter().all(|m| m.context_window.is_some()) {
    return;
  }
  let mut request = client.get(format!("{base}/model/info")).timeout(LIMITS_TIMEOUT);
  if !key.is_empty() {
    request = request.bearer_auth(key);
  }
  if let Ok(resp) = request.send().await
    && resp.status().is_success()
    && let Ok(info) = resp.json::<Value>().await
  {
    merge_model_info(models, &info);
  }
  // All at once: the test waits for the slowest answer, not for their sum.
  let asked: Vec<_> = models
    .iter()
    .enumerate()
    .filter(|(_, m)| m.context_window.is_none())
    .take(MAX_TOKENIZE_PROBES)
    .map(|(i, m)| {
      let ask =
        context_from_tokenize(client.clone(), base.to_string(), key.to_string(), m.id.clone());
      (i, tauri::async_runtime::spawn(ask))
    })
    .collect();
  for (i, answer) in asked {
    if let Ok(Some(context)) = answer.await {
      models[i].context_window = Some(context);
      // vLLM has no output limit of its own: an answer can be as long as the context allows.
      models[i].max_output_tokens =
        models[i].max_output_tokens.or(Some(context.min(MAX_OUTPUT_TOKENS)));
    }
  }
}

/// Models of Anthropic's `GET /v1/models`: `display_name`, `max_input_tokens`, `max_tokens` and (on
/// recent API versions) a `capabilities` block. Without a capability the safe default is "accepts
/// images, no extended thinking"; the user can change both in the form.
pub fn parse_anthropic_models(v: &Value) -> Option<Vec<RemoteModel>> {
  let list = v["data"].as_array()?;
  Some(
    list
      .iter()
      .filter_map(|m| {
        let id = m["id"].as_str()?.to_string();
        let caps = &m["capabilities"];
        Some(RemoteModel {
          id,
          display_name: m["display_name"].as_str().map(str::to_string),
          context_window: m["max_input_tokens"].as_u64(),
          max_output_tokens: m["max_tokens"].as_u64().map(|n| n.min(MAX_OUTPUT_TOKENS)),
          reasoning: caps["thinking"]["supported"] == true,
          vision: caps["image_input"]["supported"].as_bool().unwrap_or(true),
        })
      })
      .collect(),
  )
}

/// Models of Gemini's `GET /models`: only those that can `generateContent` (chat), without the
/// `models/` prefix of their name. Embedding, image-generation and speech models are left out.
pub fn parse_gemini_models(v: &Value) -> Option<Vec<RemoteModel>> {
  let list = v["models"].as_array()?;
  Some(
    list
      .iter()
      .filter_map(|m| {
        let name = m["name"].as_str()?;
        let id = name.strip_prefix("models/").unwrap_or(name).to_string();
        let can_chat = m["supportedGenerationMethods"]
          .as_array()
          .is_some_and(|ms| ms.iter().any(|x| x == "generateContent"));
        let lower = id.to_ascii_lowercase();
        if !can_chat || ["embed", "imagen", "aqa", "tts", "veo"].iter().any(|x| lower.contains(x)) {
          return None;
        }
        Some(RemoteModel {
          id,
          display_name: m["displayName"].as_str().map(str::to_string),
          context_window: m["inputTokenLimit"].as_u64(),
          max_output_tokens: m["outputTokenLimit"].as_u64().map(|n| n.min(MAX_OUTPUT_TOKENS)),
          reasoning: m["thinking"] == true,
          // Gemini models are multimodal.
          vision: true,
        })
      })
      .collect(),
  )
}

/// Parses a provider's model list according to the connection kind.
fn parse_models(kind: Kind, v: &Value) -> Option<Vec<RemoteModel>> {
  match kind {
    Kind::OpenAi => parse_openai_models(v, true),
    Kind::OpenAiCompatible => parse_openai_models(v, false),
    Kind::Anthropic => parse_anthropic_models(v),
    Kind::Gemini => parse_gemini_models(v),
  }
}

/// The model-list request of each provider. The key travels in a header, never in the URL (which
/// could end up in logs or proxies).
fn list_request(
  client: &reqwest::Client,
  kind: Kind,
  base: &str,
  key: &str,
) -> reqwest::RequestBuilder {
  match kind {
    Kind::OpenAi | Kind::OpenAiCompatible => {
      let request = client.get(format!("{base}/models"));
      // Many internal servers need no key: send the header only when there is one.
      if key.is_empty() { request } else { request.bearer_auth(key) }
    }
    // `limit=1000`: the default page holds only 20 models.
    Kind::Anthropic => client
      .get(format!("{base}/v1/models?limit=1000"))
      .header("x-api-key", key)
      .header("anthropic-version", "2023-06-01"),
    Kind::Gemini => {
      client.get(format!("{base}/models?pageSize=1000")).header("x-goog-api-key", key)
    }
  }
}

/// Tries the candidate addresses and returns the first that lists models. The error says why the
/// last attempt failed, with a code the UI translates (`invalid_url`, `missing_key`, `invalid_key`,
/// `unreachable`, `unauthorized`, `bad_response`).
pub async fn probe(
  kind: Kind,
  typed_base: Option<&str>,
  api_key: &str,
) -> Result<ProbeResult, String> {
  let key = api_key.trim();
  // The official providers cannot be queried without a key; compatible servers often can.
  if key.is_empty() && kind != Kind::OpenAiCompatible {
    return Err("missing_key: enter the API key".into());
  }
  if !key.is_empty() {
    secrets::check_key(key).map_err(|e| format!("invalid_key: {e}"))?;
  }
  let base = resolve_base(kind, typed_base)?;
  let client = client_for(&base)?;
  let mut last_error = String::new();
  for candidate in candidate_urls(kind, &base) {
    let started = Instant::now();
    match list_request(&client, kind, &candidate, key).send().await {
      Err(e) => last_error = format!("unreachable: {e}"),
      Ok(resp)
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED
          || resp.status() == reqwest::StatusCode::FORBIDDEN =>
      {
        return Err(format!("unauthorized: the server refused the key ({})", resp.status()));
      }
      Ok(resp) if !resp.status().is_success() => {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        // Gemini answers 400 (not 401) for a wrong key.
        if kind == Kind::Gemini && body.contains("API key") {
          return Err(format!("unauthorized: the server refused the key ({status})"));
        }
        last_error = format!("bad_response: {candidate} answered {status}");
      }
      Ok(resp) => {
        let latency_ms = started.elapsed().as_millis() as u64;
        match resp.json::<Value>().await.ok().as_ref().and_then(|v| parse_models(kind, v)) {
          Some(mut models) => {
            if kind == Kind::OpenAiCompatible {
              fill_missing_limits(&client, &candidate, key, &mut models).await;
            }
            return Ok(ProbeResult { base_url: candidate, latency_ms, models });
          }
          None => last_error = format!("bad_response: {candidate} did not return a model list"),
        }
      }
    }
  }
  Err(last_error)
}

// ---------------------------------------------------------------------------------------------
// Configuration -> pi
// ---------------------------------------------------------------------------------------------

/// A valid connection id: exactly 8 lowercase letters or digits. Checked on every id read from
/// disk or from the UI, because the id becomes part of an environment variable name.
pub fn valid_id(id: &str) -> bool {
  id.len() == 8 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// A fresh random connection id.
fn new_id() -> String {
  uuid::Uuid::new_v4().simple().to_string()[..8].to_string()
}

/// Key of a connection's provider in pi's `models.json`.
pub fn provider_key(c: &Connection) -> String {
  format!("{PROVIDER_PREFIX}{}-{}", c.kind.tag(), c.id)
}

/// The provider entry pi reads from `models.json`. The key is the `${VAR}` interpolation pi
/// expands from its environment (a bare name would be taken as a literal key).
pub fn provider_entry(c: &Connection) -> Value {
  let mut model = json!({
    "id": c.model_id,
    "name": c.display_name,
    "reasoning": c.reasoning,
    "input": if c.vision { json!(["text", "image"]) } else { json!(["text"]) },
  });
  if let Some(n) = c.context_window {
    model["contextWindow"] = json!(n);
  }
  if let Some(n) = c.max_output_tokens {
    model["maxTokens"] = json!(n);
  }
  let base = c.base_url.clone().or_else(|| c.kind.default_base_url().map(str::to_string));
  json!({
    "name": c.display_name,
    "baseUrl": base,
    "api": c.kind.pi_api(),
    "apiKey": format!("${{{}}}", secrets::remote_env_var(&c.id)),
    "models": [model],
  })
}

/// Replaces every provider owned by this module (and the old on-premise one) with the enabled
/// connections, leaving every other provider untouched.
pub fn merge_providers(existing: Value, connections: &[Connection]) -> Value {
  let mut root = if existing.is_object() { existing } else { json!({}) };
  if !root["providers"].is_object() {
    root["providers"] = json!({});
  }
  let providers = root["providers"].as_object_mut().expect("providers is an object");
  providers.retain(|k, _| !k.starts_with(PROVIDER_PREFIX) && k != LEGACY_ONPREM_PROVIDER);
  for c in connections.iter().filter(|c| c.enabled && valid_id(&c.id)) {
    providers.insert(provider_key(c), provider_entry(c));
  }
  root
}

/// Writes pi's `models.json` in `pi_dir` for `connections` (write then rename, so pi never reads
/// half a file). Returns true when the content changed, i.e. pi must restart to see it.
fn write_models_json(pi_dir: &Path, connections: &[Connection]) -> Result<bool, String> {
  let path = pi_dir.join("models.json");
  let existing: Value = std::fs::read_to_string(&path)
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or(Value::Null);
  let merged = merge_providers(existing.clone(), connections);
  // Nothing to expose and no file yet: do not create one.
  if merged == existing || (existing.is_null() && connections.is_empty()) {
    return Ok(false);
  }
  std::fs::create_dir_all(pi_dir).map_err(|e| e.to_string())?;
  let tmp = pi_dir.join("models.json.tmp");
  std::fs::write(&tmp, serde_json::to_vec_pretty(&merged).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
  Ok(true)
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
  app.path().app_data_dir().map_err(|e| e.to_string())
}

fn store_path(data: &Path) -> PathBuf {
  data.join("remote_models.json")
}

fn load_store(data: &Path) -> Store {
  std::fs::read_to_string(store_path(data))
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

fn save_store(data: &Path, store: &Store) -> Result<(), String> {
  std::fs::create_dir_all(data).map_err(|e| e.to_string())?;
  std::fs::write(store_path(data), serde_json::to_vec_pretty(store).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())
}

/// pi reads `models.json` and its environment (the keys) only at startup: restart it so the change
/// applies now. A running turn is not killed: the change then applies at the next restart.
fn restart_pi(app: &AppHandle) {
  if let Some(pi) = app.try_state::<crate::pi::PiState>() {
    let _ = pi.restart_if_idle();
  }
}

/// Ids of the enabled connections: the keys the shell exports to pi (see `pi::provider_env`).
pub fn active_ids(app: &AppHandle) -> Vec<String> {
  let Ok(data) = data_dir(app) else { return Vec::new() };
  load_store(&data)
    .connections
    .into_iter()
    .filter(|c| c.enabled && valid_id(&c.id))
    .map(|c| c.id)
    .collect()
}

// ---------------------------------------------------------------------------------------------
// Validation and edits (pure, no keychain)
// ---------------------------------------------------------------------------------------------

/// Validates the form and applies it to `store`: updates the connection named by `input.id` or
/// adds a new one with the id from `make_id`. Returns the saved connection. Does not touch the
/// keychain or the disk (the commands do, in the right order).
fn apply_save(
  store: &mut Store,
  input: &SaveInput,
  make_id: impl FnOnce() -> String,
) -> Result<Connection, String> {
  let display_name = input.display_name.trim();
  let model_id = input.model_id.trim();
  if display_name.is_empty() || display_name.chars().count() > 80 {
    return Err("invalid_input: the name must have 1 to 80 characters".into());
  }
  if model_id.is_empty() || model_id.len() > 200 || model_id.chars().any(char::is_control) {
    return Err("invalid_input: choose the model".into());
  }
  // The address is mandatory for compatible servers; for the others it only overrides the default.
  let base_url = match input.kind {
    Kind::OpenAiCompatible => Some(resolve_base(input.kind, input.base_url.as_deref())?),
    _ => match input.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
      Some(typed) => {
        let base = resolve_base(input.kind, Some(typed))?;
        // The default address is not stored: it can change with the app, a custom one cannot.
        (Some(base.as_str()) != input.kind.default_base_url()).then_some(base)
      }
      None => None,
    },
  };
  let existing = match input.id.as_deref().filter(|s| !s.is_empty()) {
    Some(id) => {
      if !valid_id(id) {
        return Err("invalid_input: unknown connection".into());
      }
      Some(id.to_string())
    }
    None => None,
  };
  // The model's own context unless the user chose one, and never more than the model has: pi would
  // otherwise fill the chat past the real limit and the server would refuse the request.
  let model_context = input.model_context.filter(|n| *n > 0);
  let context_window = match (input.context_window.filter(|n| *n > 0), model_context) {
    (Some(chosen), Some(max)) => Some(chosen.min(max)),
    (chosen, max) => chosen.or(max),
  };
  let connection = Connection {
    id: existing.clone().unwrap_or_else(make_id),
    kind: input.kind,
    display_name: display_name.to_string(),
    model_id: model_id.to_string(),
    base_url,
    context_window,
    model_context,
    max_output_tokens: input.max_output_tokens.filter(|n| *n > 0).map(|n| n.min(MAX_OUTPUT_TOKENS)),
    reasoning: input.reasoning,
    vision: input.vision,
    enabled: input.enabled,
  };
  match (existing, store.connections.iter_mut().find(|c| c.id == connection.id)) {
    (Some(_), Some(slot)) => *slot = connection.clone(),
    (Some(_), None) => return Err("invalid_input: unknown connection".into()),
    (None, _) => store.connections.push(connection.clone()),
  }
  Ok(connection)
}

// ---------------------------------------------------------------------------------------------
// Migration of the old screens
// ---------------------------------------------------------------------------------------------

/// What `onprem.json` (the old on-premise screen) contained.
#[derive(Debug, Default, Deserialize)]
struct LegacyOnPrem {
  #[serde(default)]
  base_url: String,
  #[serde(default)]
  connected: bool,
  #[serde(default)]
  models: Vec<RemoteModel>,
}

/// One-time conversion of what the old screens stored, run at startup before pi is spawned:
/// - a connected on-premise server becomes one compatible connection per model (same address, same
///   key); its old file, keychain entry and pi provider are removed;
/// - keys of providers that are no longer offered (OpenRouter, Mistral, Groq, xAI, DeepSeek) are
///   deleted: they would keep working invisibly, with nothing in the UI to remove them;
/// - keys of OpenAI, Anthropic and Gemini stay in the keychain: they have no model chosen yet, so
///   the Remote tab lists them (`legacy_keys`) and lets the user pick one.
///
/// Idempotent: a flag in `remote_models.json` records that it ran. `Ok(false)` when there was
/// nothing to do. Takes the data folder and the key store so it can be tested without a keychain.
pub fn migrate_at(data: &Path, keys: &dyn KeyStore) -> Result<bool, String> {
  let mut store = load_store(data);
  if store.migrated {
    return Ok(false);
  }
  let legacy_file = data.join("onprem.json");
  if let Ok(text) = std::fs::read_to_string(&legacy_file)
    && let Ok(old) = serde_json::from_str::<LegacyOnPrem>(&text)
  {
    let key = keys.get(secrets::ONPREM_LEGACY_ID).ok().flatten();
    if old.connected
      && let Some(key) = key
    {
      for m in &old.models {
        let id = new_id();
        keys.set(&secrets::remote_key_account(&id), &key)?;
        store.connections.push(Connection {
          id,
          kind: Kind::OpenAiCompatible,
          display_name: m.id.clone(),
          model_id: m.id.clone(),
          base_url: Some(old.base_url.clone()),
          context_window: m.context_window,
          model_context: m.context_window,
          max_output_tokens: m.max_output_tokens,
          reasoning: m.reasoning,
          vision: m.vision,
          enabled: true,
        });
      }
    }
  }
  // The old entry goes away whether or not it was converted.
  let _ = std::fs::remove_file(&legacy_file);
  keys.delete(secrets::ONPREM_LEGACY_ID)?;
  for id in secrets::DROPPED_PROVIDER_IDS {
    keys.delete(id)?;
  }
  store.migrated = true;
  save_store(data, &store)?;
  write_models_json(&data.join("pi"), &store.connections)?;
  Ok(true)
}

/// Startup hook (see `lib.rs`): migrates with the real keychain. A failure is logged, not fatal:
/// the app must start, and the migration is retried at the next start because the flag is only
/// written on success.
pub fn migrate_at_startup(app: &AppHandle) {
  match data_dir(app).and_then(|data| migrate_at(&data, &secrets::Keychain)) {
    Ok(true) => log::info!("remote models: migrated the old on-premise and provider-key settings"),
    Ok(false) => {}
    Err(err) => log::warn!("remote models: migration failed: {err}"),
  }
}

// ---------------------------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------------------------

/// The saved connections with their key flag, and the old keys without a model.
fn status_at(data: &Path, keys: &dyn KeyStore) -> RemoteStatus {
  let store = load_store(data);
  let connections: Vec<ConnectionView> = store
    .connections
    .iter()
    .map(|c| ConnectionView {
      key_configured: valid_id(&c.id)
        && matches!(keys.get(&secrets::remote_key_account(&c.id)), Ok(Some(_))),
      connection: c.clone(),
    })
    .collect();
  // A legacy key is offered only until its kind has a connection of its own.
  let legacy_keys = secrets::configured_legacy_kinds(keys)
    .into_iter()
    .filter(|id| !store.connections.iter().any(|c| c.kind.legacy_id() == Some(*id)))
    .map(str::to_string)
    .collect();
  RemoteStatus { connections, legacy_keys }
}

/// Command `models_remote_list`: the connections and the old keys waiting for a model. Never
/// returns a key.
#[tauri::command]
pub fn models_remote_list(app: AppHandle) -> Result<RemoteStatus, String> {
  Ok(status_at(&data_dir(&app)?, &secrets::Keychain))
}

/// The key to test with: the typed one, else the stored one of the connection being edited, else
/// the old key of the kind (the "pick a model for my saved key" flow), else none.
fn key_for_test(typed: Option<&str>, id: Option<&str>, kind: Kind, keys: &dyn KeyStore) -> String {
  if let Some(t) = typed.map(str::trim).filter(|t| !t.is_empty()) {
    return t.to_string();
  }
  if let Some(id) = id.filter(|i| valid_id(i))
    && let Ok(Some(k)) = keys.get(&secrets::remote_key_account(id))
  {
    return k;
  }
  kind.legacy_id().and_then(|l| keys.get(l).ok().flatten()).unwrap_or_default()
}

/// Command `models_remote_test`: lists the models of a provider without saving anything. An empty
/// `api_key` falls back to the key already stored (see [`key_for_test`]).
#[tauri::command]
pub async fn models_remote_test(
  kind: Kind,
  base_url: Option<String>,
  api_key: Option<String>,
  id: Option<String>,
) -> Result<ProbeResult, String> {
  let key = key_for_test(api_key.as_deref(), id.as_deref(), kind, &secrets::Keychain);
  probe(kind, base_url.as_deref(), &key).await
}

/// Command `models_remote_save`: creates or updates a connection. Order matters: the key goes to
/// the keychain first, then the configuration, then pi's `models.json`, so a failure never leaves
/// pi pointing at a key that was not stored. The old key of the kind is moved into the new
/// connection (and deleted) when no key is typed.
#[tauri::command]
pub fn models_remote_save(app: AppHandle, input: SaveInput) -> Result<RemoteStatus, String> {
  let data = data_dir(&app)?;
  let keys = secrets::Keychain;
  let mut store = load_store(&data);
  let is_new = input.id.as_deref().is_none_or(str::is_empty);
  let connection = apply_save(&mut store, &input, new_id)?;
  let account = secrets::remote_key_account(&connection.id);

  let typed = input.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
  let mut used_legacy = None;
  match typed {
    Some(key) => keys.set(&account, secrets::check_key(key)?)?,
    // Editing keeps the stored key; creating needs one.
    None if !is_new => {}
    None => match input.kind.legacy_id().and_then(|l| keys.get(l).ok().flatten().map(|k| (l, k))) {
      Some((legacy_id, key)) => {
        keys.set(&account, &key)?;
        used_legacy = Some(legacy_id);
      }
      None => {
        return Err("missing_key: enter the API key (any value if the server needs none)".into());
      }
    },
  }
  save_store(&data, &store)?;
  if let Some(legacy_id) = used_legacy {
    keys.delete(legacy_id)?;
  }
  write_models_json(&data.join("pi"), &store.connections)?;
  // Always restart: even with an unchanged models.json the key in pi's environment may be new.
  restart_pi(&app);
  Ok(status_at(&data, &keys))
}

/// Command `models_remote_delete`: removes a connection, its key and its pi provider.
#[tauri::command]
pub fn models_remote_delete(app: AppHandle, id: String) -> Result<RemoteStatus, String> {
  if !valid_id(&id) {
    return Err("invalid_input: unknown connection".into());
  }
  let data = data_dir(&app)?;
  let mut store = load_store(&data);
  store.connections.retain(|c| c.id != id);
  save_store(&data, &store)?;
  secrets::Keychain.delete(&secrets::remote_key_account(&id))?;
  write_models_json(&data.join("pi"), &store.connections)?;
  restart_pi(&app);
  Ok(status_at(&data, &secrets::Keychain))
}

/// Command `models_remote_legacy_remove`: deletes the old key of `kind` that the user does not
/// want to turn into a connection.
#[tauri::command]
pub fn models_remote_legacy_remove(app: AppHandle, kind: Kind) -> Result<RemoteStatus, String> {
  if let Some(legacy_id) = kind.legacy_id() {
    secrets::Keychain.delete(legacy_id)?;
  }
  Ok(status_at(&data_dir(&app)?, &secrets::Keychain))
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::cell::RefCell;
  use std::collections::HashMap;

  /// In-memory [`KeyStore`] standing in for the OS keychain.
  #[derive(Default)]
  struct FakeStore(RefCell<HashMap<String, String>>);

  impl KeyStore for FakeStore {
    fn get(&self, k: &str) -> Result<Option<String>, String> {
      Ok(self.0.borrow().get(k).cloned())
    }
    fn set(&self, k: &str, v: &str) -> Result<(), String> {
      self.0.borrow_mut().insert(k.into(), v.into());
      Ok(())
    }
    fn delete(&self, k: &str) -> Result<(), String> {
      self.0.borrow_mut().remove(k);
      Ok(())
    }
  }

  fn input(kind: Kind) -> SaveInput {
    SaveInput {
      id: None,
      kind,
      display_name: " Qwen 3 ".into(),
      model_id: "qwen3".into(),
      base_url: None,
      api_key: None,
      context_window: Some(1000),
      model_context: None,
      max_output_tokens: None,
      reasoning: true,
      vision: false,
      enabled: true,
    }
  }

  /// Scratch folder unique to a test, removed by the test.
  fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aion-remote-{name}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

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
    let models = parse_openai_models(&v, false).unwrap();
    assert_eq!(
      models,
      vec![RemoteModel {
        id: "AION-Qwen4-35B-A3B-TF".into(),
        display_name: None,
        context_window: Some(262_144),
        max_output_tokens: Some(MAX_OUTPUT_TOKENS),
        reasoning: true,
        vision: false,
      }]
    );
    // A plain OpenAI list (no extras) still works.
    let plain = parse_openai_models(&json!({"data":[{"id":"m"}]}), false).unwrap();
    assert_eq!(plain[0].context_window, None);
    assert!(parse_openai_models(&json!({"error":"x"}), false).is_none());
  }

  /// Serves one canned JSON body per path on a loopback port (404 elsewhere), for `requests`
  /// connections, and returns the server's root address.
  fn serve(routes: Vec<(&'static str, Value)>, requests: usize) -> String {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let root = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
      for stream in listener.incoming().take(requests) {
        let mut stream = stream.unwrap();
        // The whole request, body included: closing with unread bytes would reset the connection.
        let (mut head, mut buf) = (String::new(), [0u8; 4096]);
        loop {
          let n = stream.read(&mut buf).unwrap();
          head.push_str(&String::from_utf8_lossy(&buf[..n]));
          let Some((headers, body)) = head.split_once("\r\n\r\n") else { continue };
          let expected = headers
            .to_ascii_lowercase()
            .lines()
            .find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse().ok()))
            .unwrap_or(0usize);
          if n == 0 || body.len() >= expected {
            break;
          }
        }
        let path = head.split_whitespace().nth(1).unwrap_or_default();
        let (status, body) = match routes.iter().find(|(p, _)| *p == path) {
          Some((_, v)) => ("200 OK", v.to_string()),
          None => ("404 Not Found", "{}".to_string()),
        };
        let _ = write!(
          stream,
          "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
          body.len()
        );
      }
    });
    root
  }

  /// A LiteLLM gateway lists bare ids: the limits come from `/model/info`, the smallest one when
  /// several deployments share the name, and a model it does not describe stays without limits.
  #[tokio::test]
  async fn reads_the_limits_of_a_gateway() {
    let root = serve(
      vec![
        ("/v1/models", json!({"data":[{"id":"vllm103/qwen"},{"id":"other"}]})),
        (
          "/v1/model/info",
          json!({"data":[
            {"model_name":"vllm103/qwen","model_info":{"max_input_tokens":262144,"max_output_tokens":262143,"supports_reasoning":true}},
            {"model_name":"vllm103/qwen","model_info":{"max_input_tokens":200000,"max_output_tokens":null}}]}),
        ),
      ],
      3,
    );
    let r = probe(Kind::OpenAiCompatible, Some(&format!("{root}/v1")), "k").await.unwrap();
    assert_eq!(r.models[0].context_window, Some(200_000));
    assert_eq!(r.models[0].max_output_tokens, Some(MAX_OUTPUT_TOKENS));
    assert!(r.models[0].reasoning && !r.models[0].vision);
    assert_eq!(r.models[1].context_window, None);
  }

  /// AION Router: the list holds bare ids and there is no `/model/info`, but `/tokenize` reaches the
  /// vLLM server behind it, which declares the real context.
  #[tokio::test]
  async fn reads_the_context_through_a_router() {
    let root = serve(
      vec![
        (
          "/api/v1/models",
          json!({"object":"list","data":[{"id":"vllm103/qwen","owned_by":"vllm103"}]}),
        ),
        ("/api/v1/tokenize", json!({"count":1,"max_model_len":262144,"tokens":[5834]})),
      ],
      3,
    );
    let r = probe(Kind::OpenAiCompatible, Some(&format!("{root}/api/v1")), "k").await.unwrap();
    assert_eq!(r.models[0].context_window, Some(262_144));
    assert_eq!(r.models[0].max_output_tokens, Some(MAX_OUTPUT_TOKENS));
  }

  /// A server with neither limits nor `/model/info` still passes the test, with unknown limits.
  #[tokio::test]
  async fn unknown_limits_do_not_fail_the_test() {
    let root = serve(vec![("/v1/models", json!({"data":[{"id":"m"}]}))], 3);
    let r = probe(Kind::OpenAiCompatible, Some(&format!("{root}/v1")), "").await.unwrap();
    assert_eq!(r.models[0].context_window, None);
  }

  /// The context given to pi: the model's own when none is chosen, a smaller choice as it is, a
  /// larger one brought back to the model's; without a declared maximum the choice stands.
  #[test]
  fn context_never_exceeds_the_model() {
    let saved = |chosen: Option<u64>, max: Option<u64>| {
      let mut i = input(Kind::OpenAi);
      (i.context_window, i.model_context) = (chosen, max);
      let c = apply_save(&mut Store::default(), &i, || "a1b2c3d4".into()).unwrap();
      provider_entry(&c)["models"][0]["contextWindow"].as_u64()
    };
    assert_eq!(saved(None, Some(262_144)), Some(262_144));
    assert_eq!(saved(Some(100_000), Some(262_144)), Some(100_000));
    assert_eq!(saved(Some(1_000_000), Some(262_144)), Some(262_144));
    assert_eq!(saved(Some(64_000), None), Some(64_000));
    assert_eq!(saved(None, None), None);
  }

  /// A connection saved before `model_context` existed still loads.
  #[test]
  fn loads_connections_without_model_context() {
    let c: Connection = serde_json::from_value(json!({"id":"a1b2c3d4","kind":"openai_compatible",
      "display_name":"Q","model_id":"q","base_url":"http://h/v1","context_window":128000,
      "max_output_tokens":null,"reasoning":false,"vision":false,"enabled":true}))
    .unwrap();
    assert_eq!((c.context_window, c.model_context), (Some(128_000), None));
  }

  /// The official OpenAI list mixes chat models with speech, image and embedding ones: only the
  /// chat ones are kept for the OpenAI kind, while a compatible server keeps everything but
  /// embeddings (its model names are free-form).
  #[test]
  fn openai_list_keeps_chat_models_only() {
    let v = json!({"data":[{"id":"gpt-5"},{"id":"text-embedding-3-large"},{"id":"whisper-1"},
      {"id":"dall-e-3"},{"id":"gpt-4o-mini-tts"},{"id":"my-tts-llm"}]});
    let strict: Vec<_> = parse_openai_models(&v, true).unwrap().into_iter().map(|m| m.id).collect();
    assert_eq!(strict, vec!["gpt-5"]);
    let loose: Vec<_> = parse_openai_models(&v, false).unwrap().into_iter().map(|m| m.id).collect();
    assert_eq!(loose, vec!["gpt-5", "whisper-1", "dall-e-3", "gpt-4o-mini-tts", "my-tts-llm"]);
  }

  /// Anthropic: names, limits and capabilities are read; missing capabilities default to
  /// "accepts images, no thinking".
  #[test]
  fn parses_anthropic_model_list() {
    let v = json!({"data":[
      {"id":"claude-sonnet-x","display_name":"Claude Sonnet X","max_input_tokens":200000,"max_tokens":64000,
       "capabilities":{"thinking":{"supported":true},"image_input":{"supported":true}}},
      {"id":"claude-old","display_name":"Claude Old"}
    ]});
    let m = parse_anthropic_models(&v).unwrap();
    assert_eq!(m[0].display_name.as_deref(), Some("Claude Sonnet X"));
    assert_eq!(m[0].context_window, Some(200_000));
    assert_eq!(m[0].max_output_tokens, Some(MAX_OUTPUT_TOKENS));
    assert!(m[0].reasoning && m[0].vision);
    assert!(!m[1].reasoning && m[1].vision);
  }

  /// Gemini: only `generateContent` models, without the `models/` prefix; embedding models drop out.
  #[test]
  fn parses_gemini_model_list() {
    let v = json!({"models":[
      {"name":"models/gemini-2.5-pro","displayName":"Gemini 2.5 Pro","inputTokenLimit":1048576,
       "outputTokenLimit":65536,"thinking":true,"supportedGenerationMethods":["generateContent"]},
      {"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]},
      {"name":"models/imagen-3","supportedGenerationMethods":["generateContent"]}
    ]});
    let m = parse_gemini_models(&v).unwrap();
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].id, "gemini-2.5-pro");
    assert_eq!(m[0].context_window, Some(1_048_576));
    assert!(m[0].reasoning);
  }

  /// Typed addresses are normalized; the default fills in for the official providers; the server
  /// root of a compatible server also tries `/v1`.
  #[test]
  fn resolves_addresses() {
    assert_eq!(
      resolve_base(Kind::OpenAiCompatible, Some(" http://192.168.1.5:8000/qwen3/v1/ ")).unwrap(),
      "http://192.168.1.5:8000/qwen3/v1"
    );
    assert_eq!(
      resolve_base(Kind::OpenAiCompatible, Some("192.168.1.5:8000/v1/models")).unwrap(),
      "http://192.168.1.5:8000/v1"
    );
    assert!(resolve_base(Kind::OpenAiCompatible, Some("ftp://x")).is_err());
    assert!(resolve_base(Kind::OpenAiCompatible, None).is_err());
    assert_eq!(resolve_base(Kind::OpenAi, None).unwrap(), "https://api.openai.com/v1");
    assert_eq!(
      resolve_base(Kind::Anthropic, Some("https://gw.example.com/v1")).unwrap(),
      "https://gw.example.com"
    );
    assert_eq!(
      candidate_urls(Kind::OpenAiCompatible, "http://h:8000"),
      vec!["http://h:8000", "http://h:8000/v1"]
    );
    assert_eq!(
      candidate_urls(Kind::OpenAiCompatible, "http://h:8000/v1"),
      vec!["http://h:8000/v1"]
    );
    assert_eq!(candidate_urls(Kind::OpenAi, "https://api.openai.com/v1").len(), 1);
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

  /// Ids are 8 lowercase alphanumerics: anything else could smuggle characters into the name of
  /// the environment variable.
  #[test]
  fn ids_are_restricted() {
    assert!(valid_id(&new_id()));
    assert!(valid_id("a1b2c3d4"));
    for bad in ["", "short", "A1B2C3D4", "a1b2c3d4e", "a1b2c3d_", "a1b2 3d4", "../../.."] {
      assert!(!valid_id(bad), "{bad}");
    }
  }

  /// The provider names the key's environment variable, never the key; foreign providers survive,
  /// disabled connections are not offered, the old on-premise provider is dropped, and an empty
  /// list removes only ours.
  #[test]
  fn merge_never_contains_the_key_and_keeps_foreign_providers() {
    let mut store = Store::default();
    let c = apply_save(&mut store, &input(Kind::OpenAiCompatible), || "a1b2c3d4".into());
    // No address on a compatible server: refused.
    assert!(c.is_err());
    let mut i = input(Kind::OpenAiCompatible);
    i.base_url = Some("http://h/v1".into());
    let c = apply_save(&mut store, &i, || "a1b2c3d4".into()).unwrap();
    let mut off = input(Kind::OpenAi);
    off.enabled = false;
    let off = apply_save(&mut store, &off, || "e5f6g7h8".into()).unwrap();

    let existing = json!({"providers":{"aion-ollama":{"baseUrl":"x"},"aion-onprem":{},"aion-remote-old-zzzzzzzz":{}}});
    let merged = merge_providers(existing.clone(), &store.connections);
    let p = &merged["providers"][provider_key(&c)];
    assert_eq!(p["apiKey"], "${AION_REMOTE_KEY_A1B2C3D4}");
    assert_eq!(p["api"], "openai-completions");
    assert_eq!(p["baseUrl"], "http://h/v1");
    assert_eq!(
      p["models"][0],
      json!({"id":"qwen3","name":"Qwen 3","reasoning":true,"input":["text"],"contextWindow":1000})
    );
    assert!(merged["providers"].get(provider_key(&off)).is_none());
    assert!(merged["providers"].get("aion-onprem").is_none());
    assert!(merged["providers"].get("aion-remote-old-zzzzzzzz").is_none());
    assert_eq!(merged["providers"]["aion-ollama"], json!({"baseUrl":"x"}));
    assert!(!merged.to_string().contains("sk-"));

    let empty = merge_providers(merged, &[]);
    assert_eq!(empty["providers"], json!({"aion-ollama":{"baseUrl":"x"}}));
  }

  /// An official-provider connection uses the default address (not stored) and the matching API.
  #[test]
  fn official_provider_uses_default_address() {
    let mut store = Store::default();
    let c = apply_save(&mut store, &input(Kind::Anthropic), || "a1b2c3d4".into()).unwrap();
    assert_eq!(c.base_url, None);
    let p = provider_entry(&c);
    assert_eq!(p["baseUrl"], "https://api.anthropic.com");
    assert_eq!(p["api"], "anthropic-messages");
    // Typing the default explicitly does not pin it either.
    let mut i = input(Kind::OpenAi);
    i.base_url = Some("https://api.openai.com/v1/".into());
    assert_eq!(apply_save(&mut store, &i, || "b1b2c3d4".into()).unwrap().base_url, None);
    // A gateway address is kept.
    i.base_url = Some("https://gw.example.com/v1".into());
    assert_eq!(
      apply_save(&mut store, &i, || "c1b2c3d4".into()).unwrap().base_url.as_deref(),
      Some("https://gw.example.com/v1")
    );
  }

  /// Editing replaces the connection in place; an unknown or malformed id is refused, so the UI
  /// cannot pick the id (and thus the variable) of a new connection.
  #[test]
  fn editing_and_invalid_ids() {
    let mut store = Store::default();
    let first = apply_save(&mut store, &input(Kind::Gemini), || "a1b2c3d4".into()).unwrap();
    let mut edit = input(Kind::Gemini);
    edit.id = Some(first.id.clone());
    edit.display_name = "Renamed".into();
    apply_save(&mut store, &edit, || unreachable!("an edit does not generate an id")).unwrap();
    assert_eq!(store.connections.len(), 1);
    assert_eq!(store.connections[0].display_name, "Renamed");
    edit.id = Some("zzzzzzzz".into());
    assert!(apply_save(&mut store, &edit, || unreachable!()).is_err());
    edit.id = Some("../etc/pw".into());
    assert!(apply_save(&mut store, &edit, || unreachable!()).is_err());
    let mut blank = input(Kind::Gemini);
    blank.display_name = "  ".into();
    assert!(apply_save(&mut store, &blank, || "d1b2c3d4".into()).is_err());
    blank.display_name = "ok".into();
    blank.model_id = String::new();
    assert!(apply_save(&mut store, &blank, || "d1b2c3d4".into()).is_err());
  }

  /// The migration turns a connected on-premise server into one connection per model (key copied),
  /// removes the old key and file, deletes the dropped providers' keys, keeps the keys of the three
  /// main providers for the "pick a model" flow, and runs only once.
  #[test]
  fn migrates_old_screens() {
    let data = temp_dir("migrate");
    std::fs::write(
      data.join("onprem.json"),
      json!({"base_url":"http://h:8000/v1","connected":true,"models":[
        {"id":"m1","context_window":4096,"max_output_tokens":null,"reasoning":true,"vision":false},
        {"id":"m2","context_window":null,"max_output_tokens":null,"reasoning":false,"vision":true}]})
      .to_string(),
    )
    .unwrap();
    let keys = FakeStore::default();
    keys.set(secrets::ONPREM_LEGACY_ID, "secret").unwrap();
    keys.set("openai", "sk-o").unwrap();
    keys.set("groq", "gk").unwrap();
    // pi's file has the old provider and a foreign one.
    std::fs::create_dir_all(data.join("pi")).unwrap();
    std::fs::write(
      data.join("pi/models.json"),
      json!({"providers":{"aion-onprem":{},"aion-ollama":{"baseUrl":"x"}}}).to_string(),
    )
    .unwrap();

    assert!(migrate_at(&data, &keys).unwrap());
    let store = load_store(&data);
    assert!(store.migrated);
    assert_eq!(store.connections.len(), 2);
    assert!(store.connections.iter().all(|c| c.kind == Kind::OpenAiCompatible
      && c.base_url.as_deref() == Some("http://h:8000/v1")
      && keys.get(&secrets::remote_key_account(&c.id)).unwrap().as_deref() == Some("secret")));
    assert_eq!(store.connections[0].model_id, "m1");
    assert_eq!(store.connections[0].context_window, Some(4096));
    assert!(!data.join("onprem.json").exists());
    assert_eq!(keys.get(secrets::ONPREM_LEGACY_ID).unwrap(), None);
    assert_eq!(keys.get("groq").unwrap(), None);
    assert_eq!(keys.get("openai").unwrap().as_deref(), Some("sk-o"));
    let models: Value =
      serde_json::from_str(&std::fs::read_to_string(data.join("pi/models.json")).unwrap()).unwrap();
    assert!(models["providers"].get("aion-onprem").is_none());
    assert!(models["providers"].get("aion-ollama").is_some());
    assert_eq!(models["providers"].as_object().unwrap().len(), 3);

    // The kept OpenAI key is offered to the UI until a connection uses it.
    assert_eq!(status_at(&data, &keys).legacy_keys, vec!["openai"]);
    // Second run: nothing to do.
    assert!(!migrate_at(&data, &keys).unwrap());
    assert_eq!(load_store(&data).connections.len(), 2);
    let _ = std::fs::remove_dir_all(&data);
  }

  /// The test key is the typed one, else the stored key of the connection, else the old key of
  /// the kind.
  #[test]
  fn key_for_test_order() {
    let keys = FakeStore::default();
    keys.set("openai", "legacy").unwrap();
    keys.set("remote:a1b2c3d4", "stored").unwrap();
    assert_eq!(key_for_test(Some(" typed "), Some("a1b2c3d4"), Kind::OpenAi, &keys), "typed");
    assert_eq!(key_for_test(Some(""), Some("a1b2c3d4"), Kind::OpenAi, &keys), "stored");
    assert_eq!(key_for_test(None, None, Kind::OpenAi, &keys), "legacy");
    assert_eq!(key_for_test(None, None, Kind::OpenAiCompatible, &keys), "");
    // A malformed id never reaches the keychain.
    assert_eq!(key_for_test(None, Some("../x"), Kind::Gemini, &keys), "");
  }

  /// The real vLLM server's `/tokenize` declares its context (ignored: needs the company LAN).
  #[tokio::test]
  #[ignore]
  async fn real_tokenize_declares_the_context() {
    let base = "http://192.168.193.103:8000/qwen3/v1";
    let ask = context_from_tokenize(
      client_for(base).unwrap(),
      base.into(),
      String::new(),
      "AION-Qwen4-35B-A3B-TF".into(),
    );
    assert_eq!(ask.await, Some(262_144));
  }

  /// Real server from the request (ignored: needs the company LAN). `AION_TEST_BASE_URL` points it
  /// elsewhere, such as a local AION Router.
  /// `cargo test --lib models::remote::tests::real_ -- --ignored --nocapture`
  #[tokio::test]
  #[ignore]
  async fn real_endpoint_lists_models() {
    let base = std::env::var("AION_TEST_BASE_URL")
      .unwrap_or_else(|_| "http://192.168.193.103:8000/qwen3/v1".into());
    let r = probe(Kind::OpenAiCompatible, Some(&base), "any").await.unwrap();
    println!("{r:?}");
    assert!(!r.models.is_empty());
    // A router also lists `auto`, which is not a model and has no context of its own.
    assert!(r.models.iter().all(|m| m.id == "auto" || m.context_window.is_some()));
  }
}
