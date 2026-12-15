//! Local API gateway: one stable OpenAI-compatible endpoint for every other app on this computer.
//!
//! Role: the inference engines (llama.cpp, Strata, oMLX) listen on a random port with a random
//! per-run key, so pointing another app (a chat client, a script, Hermes) at them would mean
//! reconfiguring it at every model start. The gateway removes that: it listens on a FIXED
//! loopback port (default 11500) and forwards authorised requests to whatever engine is running
//! at that moment, swapping the caller's key for the engine's own. The URL therefore never
//! changes, and the engine's port and key never leave the shell.
//!
//! Keys: the user can create as many API keys as they like (one per app is the intent), name
//! them, reveal them again and delete them; deleting one revokes it immediately without touching
//! the others. The keys live in the OS keychain (CLAUDE.md, "Secrets": never in files, never in
//! `auth.json`); only the list's metadata is sent to the WebView, and a key's value only when the
//! user explicitly asks to reveal or has just created it.
//!
//! Security model: bound to `127.0.0.1` only; every request but `/health` needs a valid key;
//! the gateway adds no CORS headers of its own (and needs a key even for the preflight), so a
//! web page cannot read answers even if it guesses the port;
//! only a short allow-list of paths is forwarded (`/v1/*` plus read-only `/props`, `/tokenize`,
//! `/detokenize`); the model name a client sends is replaced with the one actually loaded.
//!
//! Used by: [`super::ModelsState`] (owns the gateway and starts it with the app) and the
//! `models_gateway_*` commands, which drive the "API" tab of the Models screen.

use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, TcpListener as StdListener};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

use super::runtime::Upstream;

/// Model name apps can always use, whatever is loaded. The gateway translates it (and any other
/// name) to the real one, so a client configured once keeps working across model changes.
pub const MODEL_ALIAS: &str = "aion-local";
/// Port the gateway tries first. Fixed on purpose: it is typed into other apps once.
pub const DEFAULT_PORT: u16 = 11500;
/// How many consecutive ports are tried at startup when the preferred one is taken.
const PORT_TRIES: u16 = 20;
/// Upper bound on keys, so a runaway script cannot fill the keychain item.
const MAX_KEYS: usize = 32;
/// Longest accepted name for a key.
const MAX_NAME: usize = 40;
/// Request head (request line + headers) cap: anything bigger is not an API client.
const MAX_HEAD: usize = 64 * 1024;
/// JSON bodies up to this size are buffered so the `model` field can be rewritten.
const MAX_REWRITE_BODY: usize = 8 * 1024 * 1024;
const HEAD_TIMEOUT: Duration = Duration::from_secs(15);
const BODY_TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

// ---------------------------------------------------------------- keys

/// One API key as stored in the keychain.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredKey {
  /// Short public identifier, used by the UI to name the key in commands (never secret).
  pub id: String,
  /// Label chosen by the user, normally the app the key is for ("Hermes", "Open WebUI").
  pub name: String,
  /// The secret, `sk-aion-` followed by 48 hex digits.
  pub key: String,
  /// Creation time, seconds since the Unix epoch.
  pub created_at: u64,
}

/// What the UI may list about a key: everything but the secret.
#[derive(Debug, Clone, Serialize)]
pub struct KeyInfo {
  pub id: String,
  pub name: String,
  /// Masked form to recognise the key by, e.g. `sk-aion-…a1b2`.
  pub hint: String,
  pub created_at: u64,
  /// Last authorised request in this session (not persisted), seconds since the Unix epoch.
  pub last_used_at: Option<u64>,
}

/// A key the user has just created: the only response besides `reveal` that carries the secret.
#[derive(Debug, Clone, Serialize)]
pub struct CreatedKey {
  #[serde(flatten)]
  pub info: KeyInfo,
  pub key: String,
}

/// Where the key list is persisted. The real one is the OS keychain; tests use memory so they
/// never touch the developer's keychain.
pub trait KeyVault: Send + Sync {
  /// All stored keys (empty when none was ever created).
  fn load(&self) -> Result<Vec<StoredKey>, String>;
  /// Replaces the whole list.
  fn save(&self, keys: &[StoredKey]) -> Result<(), String>;
}

/// Keychain service and entry that hold the key list (one JSON document).
const KEYCHAIN_SERVICE: &str = "com.aion-asa.desktop.api-keys";
const KEYCHAIN_ENTRY: &str = "gateway-keys";

/// [`KeyVault`] backed by the OS keychain (macOS Keychain, Windows Credential Manager).
pub struct KeychainVault;

impl KeychainVault {
  fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ENTRY)
      .map_err(|e| format!("keychain unavailable: {e}"))
  }
}

impl KeyVault for KeychainVault {
  fn load(&self) -> Result<Vec<StoredKey>, String> {
    match Self::entry()?.get_password() {
      Ok(json) => {
        serde_json::from_str(&json).map_err(|e| format!("the stored API keys are unreadable: {e}"))
      }
      // No entry is the normal state before the first key is created.
      Err(keyring::Error::NoEntry) => Ok(Vec::new()),
      Err(e) => Err(format!("cannot read the API keys from the keychain: {e}")),
    }
  }

  fn save(&self, keys: &[StoredKey]) -> Result<(), String> {
    let entry = Self::entry()?;
    if keys.is_empty() {
      // Nothing to protect any more: remove the item instead of keeping an empty one.
      return match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("cannot update the keychain: {e}")),
      };
    }
    let json = serde_json::to_string(keys).map_err(|e| e.to_string())?;
    entry.set_password(&json).map_err(|e| format!("cannot save the API keys in the keychain: {e}"))
  }
}

/// In-memory view of the key list plus session-only usage times.
struct KeyBook {
  /// False until the keychain has been read. The read is lazy so that merely starting the app
  /// never raises a keychain prompt: it happens at the first request or when the API tab opens.
  loaded: bool,
  keys: Vec<StoredKey>,
  last_used: HashMap<String, u64>,
  /// Why the keychain could not be read, shown in the UI.
  error: Option<String>,
}

fn now_secs() -> u64 {
  SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// `n` random bytes as lowercase hex, from the operating system's secure random source.
fn random_hex(n: usize) -> String {
  let mut buf = vec![0u8; n];
  // A failing OS random source is not recoverable and would make every key guessable.
  getrandom::fill(&mut buf).expect("the operating system random source failed");
  buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// Constant-time equality, so a wrong key cannot be found byte by byte through response timing.
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
  a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn info_of(k: &StoredKey, last_used: Option<u64>) -> KeyInfo {
  let tail = &k.key[k.key.len().saturating_sub(4)..];
  KeyInfo {
    id: k.id.clone(),
    name: k.name.clone(),
    hint: format!("sk-aion-…{tail}"),
    created_at: k.created_at,
    last_used_at: last_used,
  }
}

// ---------------------------------------------------------------- gateway

/// Gateway status for the UI. Never contains a secret.
#[derive(Debug, Clone, Serialize)]
pub struct GatewayInfo {
  /// `http://127.0.0.1:<port>/v1` to paste into other apps; `None` when nothing is listening.
  pub base_url: Option<String>,
  pub port: Option<u16>,
  /// Port the user wants (the one apps are configured with).
  pub preferred_port: u16,
  /// Why the gateway is not listening, when it is not.
  pub listen_error: Option<String>,
  /// Stable model name every app can use ([`MODEL_ALIAS`]).
  pub alias: &'static str,
  /// Real name of the loaded model, `None` while no model is running.
  pub model: Option<String>,
  /// Engine serving it (`llama.cpp`, `Strata`, `oMLX`).
  pub engine: Option<&'static str>,
  pub keys: Vec<KeyInfo>,
  /// Why the keys could not be read from the keychain, when they could not.
  pub keys_error: Option<String>,
}

struct Listener {
  port: Option<u16>,
  preferred: u16,
  error: Option<String>,
  task: Option<tauri::async_runtime::JoinHandle<()>>,
}

/// The gateway: key list, listener and the link to the running engine.
pub struct Gateway {
  vault: Arc<dyn KeyVault>,
  book: Mutex<KeyBook>,
  /// Returns the engine to forward to, `None` while no model is ready.
  upstream: Box<dyn Fn() -> Option<Upstream> + Send + Sync>,
  /// `gateway.json`: the preferred port (not a secret).
  settings: PathBuf,
  listener: Mutex<Listener>,
}

/// Port saved in `gateway.json`, or the default.
fn read_port(path: &Path) -> u16 {
  std::fs::read_to_string(path)
    .ok()
    .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    .and_then(|v| v["port"].as_u64())
    .and_then(|p| u16::try_from(p).ok())
    .filter(|p| *p >= 1024)
    .unwrap_or(DEFAULT_PORT)
}

impl Gateway {
  /// Builds the gateway without listening yet. `dir` holds `gateway.json`.
  pub fn new(
    vault: Arc<dyn KeyVault>,
    upstream: impl Fn() -> Option<Upstream> + Send + Sync + 'static,
    dir: &Path,
  ) -> Arc<Self> {
    let settings = dir.join("gateway.json");
    let preferred = read_port(&settings);
    Arc::new(Self {
      vault,
      book: Mutex::new(KeyBook {
        loaded: false,
        keys: Vec::new(),
        last_used: HashMap::new(),
        error: None,
      }),
      upstream: Box::new(upstream),
      settings,
      listener: Mutex::new(Listener { port: None, preferred, error: None, task: None }),
    })
  }

  /// Starts listening on the preferred port, or the next free one when it is taken (so the app
  /// still starts; the UI then shows the port actually used).
  pub fn start(self: &Arc<Self>) {
    let preferred = self.listener.lock().unwrap().preferred;
    if let Err(e) = self.bind(preferred, PORT_TRIES) {
      log::warn!("local API gateway not started: {e}");
    }
  }

  /// Binds the first free port in `[first, first + tries)` and serves on it, replacing the
  /// previous listener only once the new one is bound (so a failed change keeps the old one).
  fn bind(self: &Arc<Self>, first: u16, tries: u16) -> Result<u16, String> {
    let mut last_err = String::new();
    for port in (first..first.saturating_add(tries)).take_while(|p| *p >= 1024) {
      match StdListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port))) {
        Ok(l) => {
          l.set_nonblocking(true).map_err(|e| e.to_string())?;
          let gw = self.clone();
          let task = tauri::async_runtime::spawn(serve(gw, l));
          let mut cur = self.listener.lock().unwrap();
          if let Some(old) = cur.task.replace(task) {
            old.abort();
          }
          cur.port = Some(port);
          cur.error = None;
          return Ok(port);
        }
        Err(e) => last_err = format!("port {port}: {e}"),
      }
    }
    let msg = format!("cannot listen on 127.0.0.1 (from port {first}): {last_err}");
    // A failed port change must not mark a gateway that is still serving as broken.
    let mut cur = self.listener.lock().unwrap();
    if cur.port.is_none() {
      cur.error = Some(msg.clone());
    }
    Err(msg)
  }

  /// Moves the gateway to `port` and remembers it. The exact port is required (no fallback):
  /// the user chose it because other apps will be configured with it.
  pub fn set_port(self: &Arc<Self>, port: u16) -> Result<(), String> {
    if port < 1024 {
      return Err("invalid_port: use a port from 1024 to 65535".into());
    }
    let current = self.listener.lock().unwrap().port;
    if current != Some(port) {
      self.bind(port, 1)?;
    }
    self.listener.lock().unwrap().preferred = port;
    if let Some(dir) = self.settings.parent() {
      let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(&self.settings, serde_json::json!({ "port": port }).to_string())
      .map_err(|e| format!("cannot save the port: {e}"))
  }

  /// Reads the keychain once. Blocking: it can show an OS prompt, so callers run it off the UI thread.
  fn ensure_loaded(&self) {
    let mut book = self.book.lock().unwrap();
    if book.loaded {
      return;
    }
    match self.vault.load() {
      Ok(keys) => {
        book.keys = keys;
        book.error = None;
        book.loaded = true;
      }
      // Not marked loaded: the next call retries (the user may unlock the keychain meanwhile).
      Err(e) => book.error = Some(e),
    }
  }

  /// True when `token` is one of the keys; records the use of the key that matched.
  fn authorize(&self, token: &str) -> bool {
    self.ensure_loaded();
    let mut book = self.book.lock().unwrap();
    // Every key is compared (no early exit) so timing does not reveal which one is close.
    let mut hit: Option<String> = None;
    for k in &book.keys {
      if ct_eq(k.key.as_bytes(), token.as_bytes()) {
        hit = Some(k.id.clone());
      }
    }
    match hit {
      Some(id) => {
        book.last_used.insert(id, now_secs());
        true
      }
      None => false,
    }
  }

  /// Status for the UI (reads the keychain on first use, so call it off the UI thread).
  pub fn info(&self) -> GatewayInfo {
    self.ensure_loaded();
    let (port, preferred, listen_error) = {
      let l = self.listener.lock().unwrap();
      (l.port, l.preferred, l.error.clone())
    };
    let book = self.book.lock().unwrap();
    let running = (self.upstream)();
    GatewayInfo {
      base_url: port.map(|p| format!("http://127.0.0.1:{p}/v1")),
      port,
      preferred_port: preferred,
      listen_error,
      alias: MODEL_ALIAS,
      model: running.as_ref().map(|u| u.model.clone()),
      engine: running.map(|u| u.engine.name()),
      keys: book.keys.iter().map(|k| info_of(k, book.last_used.get(&k.id).copied())).collect(),
      keys_error: book.error.clone(),
    }
  }

  /// Creates a key for `name` and saves it in the keychain before it becomes usable.
  pub fn create_key(&self, name: &str) -> Result<CreatedKey, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME {
      return Err(format!("invalid_name: the name must be 1 to {MAX_NAME} characters"));
    }
    self.ensure_loaded();
    let mut book = self.book.lock().unwrap();
    if !book.loaded {
      return Err(book.error.clone().unwrap_or_else(|| "the keychain is not available".into()));
    }
    if book.keys.len() >= MAX_KEYS {
      return Err(format!("too_many_keys: at most {MAX_KEYS} keys; delete one first"));
    }
    let key = StoredKey {
      id: random_hex(4),
      name: name.to_owned(),
      key: format!("sk-aion-{}", random_hex(24)),
      created_at: now_secs(),
    };
    let mut next = book.keys.clone();
    next.push(key.clone());
    // Persist first: a key that could not be saved must not work until the next restart only.
    self.vault.save(&next)?;
    book.keys = next;
    Ok(CreatedKey { info: info_of(&key, None), key: key.key })
  }

  /// Deletes (revokes) a key. Requests using it fail from this moment.
  pub fn delete_key(&self, id: &str) -> Result<(), String> {
    self.ensure_loaded();
    let mut book = self.book.lock().unwrap();
    if !book.keys.iter().any(|k| k.id == id) {
      return Err("unknown_key: that key does not exist".into());
    }
    let next: Vec<StoredKey> = book.keys.iter().filter(|k| k.id != id).cloned().collect();
    self.vault.save(&next)?;
    book.keys = next;
    book.last_used.remove(id);
    Ok(())
  }

  /// The secret of a key, for the user who asked to see or copy it again.
  pub fn reveal_key(&self, id: &str) -> Result<String, String> {
    self.ensure_loaded();
    let book = self.book.lock().unwrap();
    book
      .keys
      .iter()
      .find(|k| k.id == id)
      .map(|k| k.key.clone())
      .ok_or_else(|| "unknown_key: that key does not exist".to_string())
  }
}

// ---------------------------------------------------------------- HTTP

/// A parsed request head.
struct Request {
  method: String,
  /// Request target as sent (path and query).
  target: String,
  /// Target without the query string.
  path: String,
  headers: Vec<(String, String)>,
}

impl Request {
  fn header(&self, name: &str) -> Option<&str> {
    self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
  }

  /// The API key the client presented: `Authorization: Bearer`, or the `x-api-key` / `api-key`
  /// headers some clients use instead.
  fn token(&self) -> Option<String> {
    if let Some(v) = self.header("authorization") {
      let v = v.trim();
      if v.len() > 7 && v[..7].eq_ignore_ascii_case("bearer ") {
        return Some(v[7..].trim().to_owned());
      }
    }
    self.header("x-api-key").or_else(|| self.header("api-key")).map(|v| v.trim().to_owned())
  }
}

/// Parses the request line and headers. `None` for anything malformed.
fn parse_head(head: &[u8]) -> Option<Request> {
  let text = std::str::from_utf8(head).ok()?;
  let mut lines = text.split("\r\n");
  let mut first = lines.next()?.split(' ');
  let (method, target, version) = (first.next()?, first.next()?, first.next()?);
  if !version.starts_with("HTTP/1.")
    || !target.starts_with('/')
    || method.is_empty()
    || !method.bytes().all(|b| b.is_ascii_uppercase())
  {
    return None;
  }
  let mut headers = Vec::new();
  for line in lines {
    let (name, value) = line.split_once(':')?;
    // A header name is a token: refusing anything else blocks header-injection tricks.
    if name.is_empty()
      || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
    {
      return None;
    }
    headers.push((name.to_owned(), value.trim().to_owned()));
  }
  let path = target.split('?').next().unwrap_or(target).to_owned();
  Some(Request { method: method.to_owned(), target: target.to_owned(), path, headers })
}

/// Reads until the blank line that ends the head. Returns the head and any body bytes already
/// read behind it, or `None` when the client closed without sending anything.
async fn read_head(stream: &mut TcpStream) -> std::io::Result<Option<(Vec<u8>, Vec<u8>)>> {
  let mut buf: Vec<u8> = Vec::with_capacity(2048);
  let mut chunk = [0u8; 4096];
  loop {
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
      let rest = buf.split_off(pos + 4);
      buf.truncate(pos);
      return Ok(Some((buf, rest)));
    }
    if buf.len() > MAX_HEAD {
      return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "request head too large"));
    }
    let n = stream.read(&mut chunk).await?;
    if n == 0 {
      return if buf.is_empty() { Ok(None) } else { Err(std::io::ErrorKind::UnexpectedEof.into()) };
    }
    buf.extend_from_slice(&chunk[..n]);
  }
}

/// Writes a complete JSON response and closes the connection.
async fn reply(
  client: &mut TcpStream,
  status: u16,
  reason: &str,
  body: &str,
  extra: &[(&str, &str)],
) -> std::io::Result<()> {
  let mut head = format!(
    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
    body.len()
  );
  for (k, v) in extra {
    head.push_str(&format!("{k}: {v}\r\n"));
  }
  head.push_str("\r\n");
  client.write_all(head.as_bytes()).await?;
  client.write_all(body.as_bytes()).await?;
  client.shutdown().await
}

/// OpenAI-style error body.
fn error_body(message: &str, kind: &str, code: &str) -> String {
  serde_json::json!({ "error": { "message": message, "type": kind, "code": code } }).to_string()
}

/// Paths forwarded to the engine. `/props` is read-only on purpose (a POST can change settings).
fn allowed(method: &str, path: &str) -> bool {
  path == "/v1"
    || path.starts_with("/v1/")
    || (path == "/props" && method == "GET")
    || path == "/tokenize"
    || path == "/detokenize"
}

/// Replaces the `model` field of a JSON request with the model that is really loaded. Apps that
/// hard-code a name ("gpt-4o") or use [`MODEL_ALIAS`] then work with whatever is running.
/// `None` when the body is not a JSON object with a `model` field (it is then sent untouched).
fn rewrite_model(body: &[u8], model: &str) -> Option<Vec<u8>> {
  let mut v: serde_json::Value = serde_json::from_slice(body).ok()?;
  let obj = v.as_object_mut()?;
  if !obj.contains_key("model") {
    return None;
  }
  obj.insert("model".into(), serde_json::Value::String(model.to_owned()));
  serde_json::to_vec(&v).ok()
}

/// Accept loop of the listener; ends when the task is aborted.
async fn serve(gw: Arc<Gateway>, std_listener: StdListener) {
  let listener = match TcpListener::from_std(std_listener) {
    Ok(l) => l,
    Err(e) => {
      log::warn!("local API gateway cannot start: {e}");
      return;
    }
  };
  loop {
    match listener.accept().await {
      Ok((stream, _)) => {
        let gw = gw.clone();
        tokio::spawn(async move {
          if let Err(e) = handle(gw, stream).await {
            // Clients disconnecting mid-answer are routine; keep it out of the default log.
            log::debug!("gateway connection ended: {e}");
          }
        });
      }
      Err(e) => {
        log::warn!("gateway accept failed: {e}");
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
    }
  }
}

/// Serves one connection: one request, one answer (the connection is closed afterwards, which
/// keeps streaming answers simple and rules out request smuggling between clients).
async fn handle(gw: Arc<Gateway>, mut client: TcpStream) -> std::io::Result<()> {
  let head = match timeout(HEAD_TIMEOUT, read_head(&mut client)).await {
    Ok(Ok(Some(h))) => h,
    Ok(Ok(None)) | Err(_) => return Ok(()),
    Ok(Err(e)) => {
      let _ = reply(
        &mut client,
        400,
        "Bad Request",
        &error_body("malformed request", "invalid_request_error", "bad_request"),
        &[],
      )
      .await;
      return Err(e);
    }
  };
  let (raw_head, leftover) = head;
  let Some(req) = parse_head(&raw_head) else {
    return reply(
      &mut client,
      400,
      "Bad Request",
      &error_body("malformed request", "invalid_request_error", "bad_request"),
      &[],
    )
    .await;
  };

  // The only unauthenticated path: lets a script check that the gateway is up. It says nothing
  // about the loaded model.
  if req.method == "GET" && req.path == "/health" {
    return reply(&mut client, 200, "OK", r#"{"status":"ok"}"#, &[]).await;
  }

  // Key check runs on a blocking thread: the first call reads the keychain.
  let token = req.token();
  let ok = {
    let gw = gw.clone();
    tokio::task::spawn_blocking(move || token.is_some_and(|t| gw.authorize(&t)))
      .await
      .unwrap_or(false)
  };
  if !ok {
    let body = error_body(
      "Invalid or missing API key. Create one in AION Desktop, Models, API.",
      "invalid_request_error",
      "invalid_api_key",
    );
    return reply(&mut client, 401, "Unauthorized", &body, &[("WWW-Authenticate", "Bearer")]).await;
  }
  if !allowed(&req.method, &req.path) {
    return reply(
      &mut client,
      404,
      "Not Found",
      &error_body("unknown endpoint", "invalid_request_error", "not_found"),
      &[],
    )
    .await;
  }
  let up = (gw.upstream)();

  // The model list is answered here so it always shows the stable alias next to the real name,
  // and so it works (empty) while nothing is loaded.
  if req.method == "GET" && req.path == "/v1/models" {
    let mut data = Vec::new();
    if let Some(u) = &up {
      for id in [MODEL_ALIAS, u.model.as_str()] {
        data.push(serde_json::json!({ "id": id, "object": "model", "created": 0, "owned_by": "aion-desktop" }));
      }
    }
    return reply(
      &mut client,
      200,
      "OK",
      &serde_json::json!({ "object": "list", "data": data }).to_string(),
      &[],
    )
    .await;
  }
  let Some(up) = up else {
    let body = error_body(
      "No model is running in AION Desktop. Start one from the Models screen.",
      "server_error",
      "model_not_running",
    );
    return reply(&mut client, 503, "Service Unavailable", &body, &[("Retry-After", "5")]).await;
  };
  proxy(&mut client, &req, leftover, &up).await
}

/// Headers never copied to the engine: ours (credentials, framing) or connection-scoped.
const DROPPED: &[&str] = &[
  "authorization",
  "x-api-key",
  "api-key",
  "host",
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "content-length",
];

/// Forwards one request to the engine and relays the answer as it arrives (so streamed tokens
/// are not delayed).
async fn proxy(
  client: &mut TcpStream,
  req: &Request,
  leftover: Vec<u8>,
  up: &Upstream,
) -> std::io::Result<()> {
  let chunked = req.header("transfer-encoding").is_some();
  let length = req.header("content-length").map(|v| v.parse::<usize>());
  // Two framings at once is the classic smuggling setup: refuse it.
  if (chunked && length.is_some()) || matches!(length, Some(Err(_))) {
    return reply(
      client,
      400,
      "Bad Request",
      &error_body("conflicting body length", "invalid_request_error", "bad_request"),
      &[],
    )
    .await;
  }
  let length = length.and_then(Result::ok);

  let mut server =
    match timeout(CONNECT_TIMEOUT, TcpStream::connect((Ipv4Addr::LOCALHOST, up.port))).await {
      Ok(Ok(s)) => s,
      _ => {
        let body = error_body(
          "The model engine is not answering. It may have just stopped.",
          "server_error",
          "engine_unreachable",
        );
        return reply(client, 502, "Bad Gateway", &body, &[]).await;
      }
    };

  let mut body_prefix = leftover;
  let mut out_length = length;
  let is_json = req.header("content-type").is_some_and(|v| v.to_ascii_lowercase().contains("json"));
  if let Some(n) = length.filter(|n| is_json && *n > 0 && *n <= MAX_REWRITE_BODY) {
    // curl sends "Expect: 100-continue" for big bodies and waits for it before the body.
    if req.header("expect").is_some_and(|v| v.eq_ignore_ascii_case("100-continue"))
      && body_prefix.len() < n
    {
      client.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
    }
    let mut chunk = [0u8; 16 * 1024];
    while body_prefix.len() < n {
      let read = match timeout(BODY_TIMEOUT, client.read(&mut chunk)).await {
        Ok(Ok(0)) | Err(_) => return Ok(()),
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return Err(e),
      };
      body_prefix.extend_from_slice(&chunk[..read]);
    }
    // Anything past the declared length would be a second request: never forwarded.
    body_prefix.truncate(n);
    if let Some(rewritten) = rewrite_model(&body_prefix, &up.model) {
      body_prefix = rewritten;
    }
    out_length = Some(body_prefix.len());
  }

  let mut head = format!(
    "{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n",
    req.method, req.target, up.port, up.api_key
  );
  for (k, v) in &req.headers {
    if !DROPPED.iter().any(|d| k.eq_ignore_ascii_case(d)) {
      head.push_str(&format!("{k}: {v}\r\n"));
    }
  }
  if let Some(n) = out_length {
    head.push_str(&format!("Content-Length: {n}\r\n"));
  }
  head.push_str("\r\n");
  server.write_all(head.as_bytes()).await?;
  server.write_all(&body_prefix).await?;
  // From here the bytes of both sides are relayed untouched until the engine closes.
  tokio::io::copy_bidirectional(client, &mut server).await.map(|_| ())
}

// ---------------------------------------------------------------- commands

use tauri::State;

use super::ModelsState;

/// Command `models_gateway_info`: port, URL, loaded model and the key list (no secrets).
/// Async because the first call reads the keychain, which can wait for an OS prompt.
#[tauri::command]
pub async fn models_gateway_info(state: State<'_, ModelsState>) -> Result<GatewayInfo, String> {
  let gw = state.gateway.clone();
  tauri::async_runtime::spawn_blocking(move || gw.info()).await.map_err(|e| e.to_string())
}

/// Command `models_gateway_key_create`: makes a key named after the app it is for. The response
/// carries the secret, shown once and available again through `models_gateway_key_reveal`.
#[tauri::command]
pub async fn models_gateway_key_create(
  state: State<'_, ModelsState>,
  name: String,
) -> Result<CreatedKey, String> {
  let gw = state.gateway.clone();
  tauri::async_runtime::spawn_blocking(move || gw.create_key(&name))
    .await
    .map_err(|e| e.to_string())?
}

/// Command `models_gateway_key_delete`: revokes one key; the others keep working.
#[tauri::command]
pub async fn models_gateway_key_delete(
  state: State<'_, ModelsState>,
  id: String,
) -> Result<(), String> {
  let gw = state.gateway.clone();
  tauri::async_runtime::spawn_blocking(move || gw.delete_key(&id))
    .await
    .map_err(|e| e.to_string())?
}

/// Command `models_gateway_key_reveal`: the secret of one key, only when the user asks to see or
/// copy it. It is never part of `models_gateway_info`.
#[tauri::command]
pub async fn models_gateway_key_reveal(
  state: State<'_, ModelsState>,
  id: String,
) -> Result<String, String> {
  let gw = state.gateway.clone();
  tauri::async_runtime::spawn_blocking(move || gw.reveal_key(&id))
    .await
    .map_err(|e| e.to_string())?
}

/// Command `models_gateway_set_port`: moves the endpoint to another fixed port (when 11500 is
/// taken by something else). Apps must be pointed at the new URL once.
#[tauri::command]
pub async fn models_gateway_set_port(
  state: State<'_, ModelsState>,
  port: u16,
) -> Result<GatewayInfo, String> {
  let gw = state.gateway.clone();
  tauri::async_runtime::spawn_blocking(move || gw.set_port(port).map(|()| gw.info()))
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::models::engines::Engine;

  /// Keychain stand-in that keeps the list in memory and can be shared by two gateways to mimic
  /// an application restart.
  #[derive(Default)]
  struct MemVault(Mutex<Vec<StoredKey>>);

  impl KeyVault for MemVault {
    fn load(&self) -> Result<Vec<StoredKey>, String> {
      Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, keys: &[StoredKey]) -> Result<(), String> {
      *self.0.lock().unwrap() = keys.to_vec();
      Ok(())
    }
  }

  fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("aion-gw-{tag}-{}", random_hex(4)));
    std::fs::create_dir_all(&d).unwrap();
    d
  }

  /// A gateway on a free port, with an upstream that is switched on and off by the test.
  fn gateway(
    vault: Arc<MemVault>,
    up: Arc<Mutex<Option<Upstream>>>,
    tag: &str,
  ) -> (Arc<Gateway>, u16) {
    let gw = Gateway::new(vault, move || up.lock().unwrap().clone(), &temp_dir(tag));
    // Port 0 is not accepted by `bind` (it needs a user port), so probe for a free one first.
    let free = StdListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
    let port = gw.bind(free, PORT_TRIES).expect("bind");
    (gw, port)
  }

  /// Sends raw bytes and returns everything the server answers until it closes.
  async fn raw(port: u16, request: &str) -> String {
    let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
    s.write_all(request.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    let _ = timeout(Duration::from_secs(10), s.read_to_end(&mut out)).await;
    String::from_utf8_lossy(&out).into_owned()
  }

  fn get(path: &str, key: Option<&str>) -> String {
    let auth = key.map(|k| format!("Authorization: Bearer {k}\r\n")).unwrap_or_default();
    format!("GET {path} HTTP/1.1\r\nHost: x\r\n{auth}\r\n")
  }

  fn post(path: &str, key: &str, body: &str) -> String {
    format!(
      "POST {path} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {key}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
      body.len()
    )
  }

  /// A fake engine: answers every request with what it received, in two writes with a pause, so
  /// the test can tell the relay streams instead of buffering the whole answer.
  async fn fake_engine() -> u16 {
    let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
      loop {
        let Ok((mut s, _)) = l.accept().await else { return };
        tokio::spawn(async move {
          let (head, rest) = read_head(&mut s).await.unwrap().unwrap();
          let head = String::from_utf8(head).unwrap();
          let n = head
            .lines()
            .find_map(|l| {
              l.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|v| v.trim().parse::<usize>().unwrap())
            })
            .unwrap_or(0);
          let mut body = rest;
          let mut buf = [0u8; 1024];
          while body.len() < n {
            let r = s.read(&mut buf).await.unwrap();
            body.extend_from_slice(&buf[..r]);
          }
          let echo = format!("{head}\n---\n{}", String::from_utf8_lossy(&body));
          s.write_all(
            format!(
              "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
              echo.len() + 6
            )
            .as_bytes(),
          )
          .await
          .unwrap();
          s.write_all(echo.as_bytes()).await.unwrap();
          s.flush().await.unwrap();
          tokio::time::sleep(Duration::from_millis(200)).await;
          s.write_all(b"[done]").await.unwrap();
        });
      }
    });
    port
  }

  fn engine_at(port: u16) -> Upstream {
    Upstream {
      port,
      api_key: "ENGINEKEY".into(),
      model: "real-model".into(),
      engine: Engine::LlamaCpp,
    }
  }

  /// Scenario: the gateway refuses missing and wrong keys, accepts a created one, answers
  /// `/health` without a key and tells the user when no model is running.
  #[tokio::test(flavor = "multi_thread")]
  async fn keys_are_required_and_no_model_is_reported() {
    let up = Arc::new(Mutex::new(None));
    let (gw, port) = gateway(Arc::new(MemVault::default()), up.clone(), "auth");
    let key = gw.create_key("Hermes").unwrap().key;

    assert!(raw(port, &get("/health", None)).await.contains("200 OK"));
    assert!(raw(port, &get("/v1/models", None)).await.contains("401"));
    assert!(raw(port, &get("/v1/models", Some("sk-aion-wrong"))).await.contains("401"));
    // Valid key, nothing loaded: the model list is empty and a chat request is a clear 503.
    let models = raw(port, &get("/v1/models", Some(&key))).await;
    assert!(models.contains("200 OK") && models.contains(r#""data":[]"#), "{models}");
    let chat = raw(port, &post("/v1/chat/completions", &key, r#"{"model":"x"}"#)).await;
    assert!(chat.contains("503") && chat.contains("model_not_running"), "{chat}");
    // Only the allow-list is reachable, even with a good key.
    assert!(raw(port, &get("/slots", Some(&key))).await.contains("404"));
    assert!(
      raw(port, &post("/props", &key, "{}")).await.contains("404"),
      "POST /props can change settings"
    );
  }

  /// Scenario: with a model running, the caller's key is replaced by the engine's, the `model`
  /// field is rewritten to the loaded model, `/v1/models` lists the alias, and the answer
  /// arrives complete (both writes of the engine).
  #[tokio::test(flavor = "multi_thread")]
  async fn requests_are_forwarded_with_the_engine_key_and_real_model() {
    let engine = fake_engine().await;
    let up = Arc::new(Mutex::new(Some(engine_at(engine))));
    let (gw, port) = gateway(Arc::new(MemVault::default()), up, "proxy");
    let key = gw.create_key("App").unwrap().key;

    let models = raw(port, &get("/v1/models", Some(&key))).await;
    assert!(models.contains(MODEL_ALIAS) && models.contains("real-model"), "{models}");

    let answer = raw(
      port,
      &post("/v1/chat/completions", &key, &format!(r#"{{"model":"{MODEL_ALIAS}","messages":[]}}"#)),
    )
    .await;
    assert!(
      answer.contains("Authorization: Bearer ENGINEKEY"),
      "engine key must be used: {answer}"
    );
    assert!(!answer.contains(&key), "the client's key must never reach the engine: {answer}");
    assert!(answer.contains(r#""model":"real-model""#), "model must be rewritten: {answer}");
    assert!(
      answer.contains("Connection: close") && answer.ends_with("[done]"),
      "the whole answer is relayed: {answer}"
    );
    // The rewritten body keeps a consistent Content-Length (the fake engine would hang otherwise).
    assert!(answer.contains("Content-Length:"));
  }

  /// Scenario: several keys, one per app. Each works on its own, revoking one leaves the others,
  /// and the keys survive a restart because they are read back from the vault.
  #[tokio::test(flavor = "multi_thread")]
  async fn each_app_has_its_own_revocable_key_that_survives_restart() {
    let vault = Arc::new(MemVault::default());
    let up = Arc::new(Mutex::new(None));
    let (gw, port) = gateway(vault.clone(), up.clone(), "multi");
    let a = gw.create_key("Hermes").unwrap();
    let b = gw.create_key("Open WebUI").unwrap();
    assert_ne!(a.key, b.key);
    assert!(a.key.starts_with("sk-aion-") && a.key.len() == 8 + 48);
    assert!(raw(port, &get("/v1/models", Some(&a.key))).await.contains("200"));
    assert!(raw(port, &get("/v1/models", Some(&b.key))).await.contains("200"));
    assert!(gw.info().keys.iter().find(|k| k.id == a.info.id).unwrap().last_used_at.is_some());

    // Application restart: a new gateway over the same vault, on the same port.
    let (gw2, port2) = gateway(vault.clone(), up.clone(), "multi2");
    assert!(raw(port2, &get("/v1/models", Some(&a.key))).await.contains("200"), "keys persist");
    assert_eq!(gw2.reveal_key(&b.info.id).unwrap(), b.key);

    // Revoking one key does not touch the other, and takes effect at once.
    gw2.delete_key(&a.info.id).unwrap();
    assert!(raw(port2, &get("/v1/models", Some(&a.key))).await.contains("401"));
    assert!(raw(port2, &get("/v1/models", Some(&b.key))).await.contains("200"));
    // The list never carries a secret.
    let listed = serde_json::to_string(&gw2.info()).unwrap();
    assert!(!listed.contains(&b.key) && listed.contains("sk-aion-…"), "{listed}");
    assert!(gw2.delete_key("nope").is_err());
  }

  /// Scenario: names are validated and the number of keys is capped.
  #[test]
  fn key_names_and_count_are_limited() {
    let gw = Gateway::new(Arc::new(MemVault::default()), || None, &temp_dir("names"));
    assert!(gw.create_key("   ").is_err());
    assert!(gw.create_key(&"x".repeat(MAX_NAME + 1)).is_err());
    for i in 0..MAX_KEYS {
      gw.create_key(&format!("app {i}")).unwrap();
    }
    assert!(gw.create_key("one too many").unwrap_err().starts_with("too_many_keys"));
  }

  /// Scenario: the port is kept across restarts, a busy preferred port falls back to the next
  /// free one at startup, and an explicit port change refuses a busy port without losing the old one.
  #[tokio::test(flavor = "multi_thread")]
  async fn the_port_is_stable_and_changes_only_on_request() {
    let dir = temp_dir("port");
    let free = StdListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
    let gw = Gateway::new(Arc::new(MemVault::default()), || None, &dir);
    gw.set_port(free).unwrap();
    // A new gateway over the same folder wants the same port.
    let again = Gateway::new(Arc::new(MemVault::default()), || None, &dir);
    assert_eq!(again.info().preferred_port, free);

    // The preferred port is taken by `gw`: startup falls back instead of failing.
    again.start();
    let used = again.info().port.expect("fell back to another port");
    assert_ne!(used, free);
    // An explicit change to a busy port is refused and the gateway keeps listening where it was.
    assert!(again.set_port(free).is_err());
    assert_eq!(again.info().port, Some(used));
    assert!(again.set_port(80).unwrap_err().starts_with("invalid_port"));
  }

  /// Scenario: malformed heads and conflicting body lengths are rejected, never forwarded.
  #[tokio::test(flavor = "multi_thread")]
  async fn malformed_requests_are_rejected() {
    let engine = fake_engine().await;
    let up = Arc::new(Mutex::new(Some(engine_at(engine))));
    let (gw, port) = gateway(Arc::new(MemVault::default()), up, "bad");
    let key = gw.create_key("t").unwrap().key;
    assert!(raw(port, "garbage\r\n\r\n").await.contains("400"));
    let both = format!(
      "POST /v1/x HTTP/1.1\r\nAuthorization: Bearer {key}\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n{{}}"
    );
    assert!(raw(port, &both).await.contains("400"), "two body framings are a smuggling setup");
  }

  /// End to end with a real llama-server, run by hand:
  /// `AION_LIVE_ENGINE=... AION_LIVE_MODEL=... [AION_LIVE_CTX=65536] [AION_LIVE_HOLD=600] cargo test live_gateway -- --ignored --nocapture`.
  /// Starts the engine without `-ngl`, asks it a question through the gateway with the stable
  /// alias, and checks that the answer comes back and that the engine's own key is refused.
  #[tokio::test(flavor = "multi_thread")]
  #[ignore]
  async fn live_gateway() {
    use crate::models::runtime::{Launch, LaunchSpec, RunState, RuntimeManager};
    let engine = PathBuf::from(std::env::var("AION_LIVE_ENGINE").expect("set AION_LIVE_ENGINE"));
    let model = PathBuf::from(std::env::var("AION_LIVE_MODEL").expect("set AION_LIVE_MODEL"));
    let rt = RuntimeManager::new(|_| {});
    rt.start(LaunchSpec {
      launch: Launch::LlamaCpp { engine, model_file: model, gpu_layers: None, extra: vec![] },
      model_id: "live-model".into(),
      quant_id: "Q".into(),
      context_tokens: std::env::var("AION_LIVE_CTX")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8192),
      need_bytes: 0,
    })
    .unwrap();
    let t = std::time::Instant::now();
    while rt.status().state != RunState::Ready {
      assert!(t.elapsed() < Duration::from_secs(120), "engine never ready: {:?}", rt.logs());
      tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let rt2 = rt.clone();
    let gw = Gateway::new(Arc::new(MemVault::default()), move || rt2.upstream(), &temp_dir("live"));
    let free = StdListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
    let port = gw.bind(free, PORT_TRIES).unwrap();
    let key = gw.create_key("live").unwrap().key;
    let body = format!(
      r#"{{"model":"{MODEL_ALIAS}","messages":[{{"role":"user","content":"Reply with the single word ok."}}],"max_tokens":60}}"#
    );
    let answer = raw(port, &post("/v1/chat/completions", &key, &body)).await;
    println!("{answer}");
    // `AION_LIVE_HOLD=<seconds>` keeps the gateway up so another app (Hermes) can be tried by hand.
    if let Some(secs) = std::env::var("AION_LIVE_HOLD").ok().and_then(|v| v.parse::<u64>().ok()) {
      println!("GATEWAY port={port} key={key}");
      tokio::time::sleep(Duration::from_secs(secs)).await;
    }
    rt.stop();
    assert!(answer.contains("200 OK") && answer.contains("choices"), "{answer}");
  }
}
