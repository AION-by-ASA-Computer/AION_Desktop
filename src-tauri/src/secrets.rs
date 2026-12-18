//! Provider API keys in the OS keychain.
//!
//! Role in the system: the only place where LLM provider keys are stored and read. Keys live in
//! the OS keychain (macOS Keychain, Windows Credential Manager) and nowhere else: never in
//! files, never in pi's `auth.json`, never in the WebView (CLAUDE.md, "Secrets"). The shell reads
//! them when it spawns pi and hands them over as environment variables ([`PiState`] does it
//! through [`load_env`]).
//!
//! The UI can only learn *whether* a key is configured, set it, or delete it: no command in
//! this module ever returns a key. Used by `ui/src/screens/ProviderKeys.tsx` through the Tauri
//! commands `provider_keys_status`, `provider_key_set` and `provider_key_delete`.
//!
//! The key of the on-premise model server (`models/onprem.rs`) is stored here too, under its own
//! entry ([`ONPREM_ID`]) outside [`PROVIDERS`], so it does not appear among the cloud providers.
//!
//! The same keychain also holds two other kinds of secrets, under their own service names so they
//! never mix with provider keys: the values a user enters for a plugin's MCP servers
//! ([`PLUGIN_SECRETS_SERVICE`]) and the OAuth tokens those servers hand out
//! ([`MCP_OAUTH_SERVICE`]). They can be longer than one keychain entry allows (Windows stores at
//! most 2560 bytes per entry), so they go through [`Chunked`].

use serde::Serialize;
use tauri::State;

use crate::pi::PiState;

/// Keychain service name under which every provider key is stored (one entry per provider id).
const SERVICE: &str = "com.aion-asa.desktop.provider-keys";
/// Service of the values a user entered for a plugin's MCP servers (`<plugin>/<field>` entries).
pub const PLUGIN_SECRETS_SERVICE: &str = "com.aion-asa.desktop.plugin-secrets";
/// Service of the OAuth tokens of MCP servers (one entry per pi server name).
pub const MCP_OAUTH_SERVICE: &str = "com.aion-asa.desktop.mcp-oauth";

/// Providers the UI can configure: `(provider id, environment variable pi reads the key from)`.
///
/// The list is fixed on purpose: the UI sends a provider id and the shell maps it to the variable
/// itself, so a compromised WebView cannot make the shell export an arbitrary variable
/// (such as `LD_PRELOAD` or `PATH`) into the pi process.
pub const PROVIDERS: &[(&str, &str)] = &[
  ("anthropic", "ANTHROPIC_API_KEY"),
  ("openai", "OPENAI_API_KEY"),
  ("gemini", "GEMINI_API_KEY"),
  ("openrouter", "OPENROUTER_API_KEY"),
  ("mistral", "MISTRAL_API_KEY"),
  ("groq", "GROQ_API_KEY"),
  ("xai", "XAI_API_KEY"),
  ("deepseek", "DEEPSEEK_API_KEY"),
];

/// Keychain entry of the on-premise model server key (`models/onprem.rs`).
pub const ONPREM_ID: &str = "onprem";
/// Environment variable pi reads the on-premise key from (named in `models.json` as `${...}`).
pub const ONPREM_KEY_ENV: &str = "AION_ONPREM_API_KEY";

/// Storage backend for provider keys. The real one is the OS keychain; tests use an in-memory
/// fake so they never touch (or depend on) the developer's keychain.
pub trait KeyStore {
  /// Returns the stored key, or `None` when the provider has no key.
  fn get(&self, provider: &str) -> Result<Option<String>, String>;
  /// Stores or replaces the key of `provider`.
  fn set(&self, provider: &str, key: &str) -> Result<(), String>;
  /// Removes the key of `provider`. Deleting a missing key is not an error.
  fn delete(&self, provider: &str) -> Result<(), String>;
}

/// A reference to a store is a store: lets [`Chunked`] wrap a borrowed one.
impl<T: KeyStore + ?Sized> KeyStore for &T {
  fn get(&self, key: &str) -> Result<Option<String>, String> {
    (**self).get(key)
  }
  fn set(&self, key: &str, value: &str) -> Result<(), String> {
    (**self).set(key, value)
  }
  fn delete(&self, key: &str) -> Result<(), String> {
    (**self).delete(key)
  }
}

/// [`KeyStore`] backed by the OS keychain through the `keyring` crate, for provider keys.
pub struct Keychain;

/// [`KeyStore`] backed by the OS keychain under another service name (see the `*_SERVICE`
/// constants). Used for plugin secrets and OAuth tokens, wrapped in [`Chunked`].
pub struct ServiceKeychain(pub &'static str);

/// Reads one keychain entry. "No entry" is the normal state of something never stored.
fn keychain_get(service: &str, account: &str) -> Result<Option<String>, String> {
  let entry =
    keyring::Entry::new(service, account).map_err(|e| format!("keychain unavailable: {e}"))?;
  match entry.get_password() {
    Ok(key) => Ok(Some(key)),
    Err(keyring::Error::NoEntry) => Ok(None),
    Err(e) => Err(format!("cannot read the secret from the keychain: {e}")),
  }
}

fn keychain_set(service: &str, account: &str, value: &str) -> Result<(), String> {
  keyring::Entry::new(service, account)
    .map_err(|e| format!("keychain unavailable: {e}"))?
    .set_password(value)
    .map_err(|e| format!("cannot save the secret in the keychain: {e}"))
}

fn keychain_delete(service: &str, account: &str) -> Result<(), String> {
  let entry =
    keyring::Entry::new(service, account).map_err(|e| format!("keychain unavailable: {e}"))?;
  match entry.delete_credential() {
    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
    Err(e) => Err(format!("cannot delete the secret from the keychain: {e}")),
  }
}

impl KeyStore for Keychain {
  fn get(&self, provider: &str) -> Result<Option<String>, String> {
    keychain_get(SERVICE, provider)
  }

  fn set(&self, provider: &str, key: &str) -> Result<(), String> {
    keychain_set(SERVICE, provider, key)
  }

  fn delete(&self, provider: &str) -> Result<(), String> {
    keychain_delete(SERVICE, provider)
  }
}

impl KeyStore for ServiceKeychain {
  fn get(&self, key: &str) -> Result<Option<String>, String> {
    keychain_get(self.0, key)
  }

  fn set(&self, key: &str, value: &str) -> Result<(), String> {
    keychain_set(self.0, key, value)
  }

  fn delete(&self, key: &str) -> Result<(), String> {
    keychain_delete(self.0, key)
  }
}

/// Characters per keychain entry. Windows keeps each entry as UTF-16 and refuses more than 2560
/// bytes (1280 characters); 1000 leaves room, and the other platforms do not mind.
const CHUNK_CHARS: usize = 1000;

/// Wraps a [`KeyStore`] so values of any length fit: the value is cut in pieces stored under
/// `<key>#0`, `<key>#1`… and `<key>` itself holds only the piece count. OAuth tokens (a JWT plus a
/// refresh token and client registration) routinely exceed one Windows entry.
///
/// Write order keeps the store consistent after a crash: pieces first, header last, so a header
/// never points at a piece that was not written; pieces left over from a longer old value are removed
/// afterwards.
pub struct Chunked<S>(pub S);

impl<S: KeyStore> Chunked<S> {
  fn pieces_of(&self, key: &str) -> Result<usize, String> {
    match self.0.get(key)? {
      Some(header) => header
        .strip_prefix("chunks:")
        .and_then(|n| n.parse().ok())
        .ok_or_else(|| "the stored secret is damaged".to_string()),
      None => Ok(0),
    }
  }
}

impl<S: KeyStore> KeyStore for Chunked<S> {
  fn get(&self, key: &str) -> Result<Option<String>, String> {
    if self.0.get(key)?.is_none() {
      return Ok(None);
    }
    let mut out = String::new();
    for i in 0..self.pieces_of(key)? {
      let piece = self
        .0
        .get(&format!("{key}#{i}"))?
        .ok_or_else(|| "the stored secret is incomplete".to_string())?;
      out.push_str(&piece);
    }
    Ok(Some(out))
  }

  fn set(&self, key: &str, value: &str) -> Result<(), String> {
    let old = self.pieces_of(key).unwrap_or(0);
    let chars: Vec<char> = value.chars().collect();
    let pieces: Vec<String> = chars.chunks(CHUNK_CHARS).map(|c| c.iter().collect()).collect();
    for (i, piece) in pieces.iter().enumerate() {
      self.0.set(&format!("{key}#{i}"), piece)?;
    }
    self.0.set(key, &format!("chunks:{}", pieces.len()))?;
    for i in pieces.len()..old {
      self.0.delete(&format!("{key}#{i}"))?;
    }
    Ok(())
  }

  fn delete(&self, key: &str) -> Result<(), String> {
    // Header first: a half-deleted secret then reads as "not set" instead of "damaged".
    let pieces = self.pieces_of(key).unwrap_or(0);
    self.0.delete(key)?;
    for i in 0..pieces {
      self.0.delete(&format!("{key}#{i}"))?;
    }
    Ok(())
  }
}

/// Returns the environment variable name for a provider id, or an error for unknown ids.
fn env_var_for(provider: &str) -> Result<&'static str, String> {
  PROVIDERS
    .iter()
    .find(|(id, _)| *id == provider)
    .map(|(_, var)| *var)
    .ok_or_else(|| format!("unknown provider: {provider}"))
}

/// Builds the `(VARIABLE, key)` pairs to export into pi for every provider that has a key.
///
/// Called each time the shell spawns pi. A keychain read error on one provider is logged and
/// skipped: pi still starts, and the model picker simply will not list that provider.
pub fn load_env(store: &dyn KeyStore) -> Vec<(String, String)> {
  let mut env = Vec::new();
  for (id, var) in PROVIDERS {
    match store.get(id) {
      Ok(Some(key)) => env.push((var.to_string(), key)),
      Ok(None) => {}
      Err(err) => log::warn!("skipping provider {id}: {err}"),
    }
  }
  match store.get(ONPREM_ID) {
    Ok(Some(key)) => env.push((ONPREM_KEY_ENV.to_string(), key)),
    Ok(None) => {}
    Err(err) => log::warn!("skipping the on-premise key: {err}"),
  }
  env
}

/// Validation shared by every stored key (see [`save`]).
fn check_key(key: &str) -> Result<&str, String> {
  let key = key.trim();
  if key.is_empty() {
    return Err("the key is empty".to_string());
  }
  if key.contains(['\0', '\n', '\r']) {
    return Err("the key contains invalid characters".to_string());
  }
  Ok(key)
}

/// The on-premise server key, if stored (used by `models/onprem.rs` to re-test with the saved key;
/// never sent to the UI).
pub fn onprem_key() -> Option<String> {
  Keychain.get(ONPREM_ID).ok().flatten()
}

/// Whether an on-premise key is stored.
pub fn onprem_key_configured() -> bool {
  onprem_key().is_some()
}

/// Stores the on-premise server key in the keychain.
pub fn save_onprem_key(key: &str) -> Result<(), String> {
  Keychain.set(ONPREM_ID, check_key(key)?)
}

/// Removes the on-premise server key (no error when there is none).
pub fn delete_onprem_key() -> Result<(), String> {
  match Keychain.get(ONPREM_ID) {
    Ok(None) => Ok(()),
    _ => Keychain.delete(ONPREM_ID),
  }
}

/// Whether one provider has a key. The key itself is never included.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct ProviderStatus {
  pub id: &'static str,
  pub configured: bool,
}

/// Lists every known provider with its configured flag.
pub fn status(store: &dyn KeyStore) -> Vec<ProviderStatus> {
  PROVIDERS
    .iter()
    .map(|(id, _)| ProviderStatus { id, configured: matches!(store.get(id), Ok(Some(_))) })
    .collect()
}

/// Validates and stores a key. Whitespace around the key is trimmed because a pasted key often
/// carries a trailing newline that would make every request fail with an auth error.
pub fn save(store: &dyn KeyStore, provider: &str, key: &str) -> Result<(), String> {
  env_var_for(provider)?;
  // Env var values cannot hold NUL, and a key never spans several lines.
  store.set(provider, check_key(key)?)
}

/// Removes the key of a known provider.
pub fn remove(store: &dyn KeyStore, provider: &str) -> Result<(), String> {
  env_var_for(provider)?;
  store.delete(provider)
}

/// Result of a key change: whether pi was restarted so that it picks up the new environment.
/// `restarted: false` means a turn is running and the new key applies at the next restart.
#[derive(Serialize)]
pub struct KeyChange {
  pub restarted: bool,
}

/// Tauri command: which providers have a key configured. Never returns a key.
#[tauri::command]
pub fn provider_keys_status() -> Vec<ProviderStatus> {
  status(&Keychain)
}

/// Tauri command: stores a provider key in the keychain, then restarts pi if it is idle so the
/// new key takes effect (pi reads provider keys from its environment only at startup).
#[tauri::command]
pub fn provider_key_set(
  pi: State<'_, PiState>,
  provider: String,
  key: String,
) -> Result<KeyChange, String> {
  save(&Keychain, &provider, &key)?;
  Ok(KeyChange { restarted: pi.restart_if_idle()? })
}

/// Tauri command: deletes a provider key, then restarts pi if it is idle (see
/// [`provider_key_set`]).
#[tauri::command]
pub fn provider_key_delete(pi: State<'_, PiState>, provider: String) -> Result<KeyChange, String> {
  remove(&Keychain, &provider)?;
  Ok(KeyChange { restarted: pi.restart_if_idle()? })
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
    fn get(&self, provider: &str) -> Result<Option<String>, String> {
      Ok(self.0.borrow().get(provider).cloned())
    }
    fn set(&self, provider: &str, key: &str) -> Result<(), String> {
      self.0.borrow_mut().insert(provider.into(), key.into());
      Ok(())
    }
    fn delete(&self, provider: &str) -> Result<(), String> {
      self.0.borrow_mut().remove(provider);
      Ok(())
    }
  }

  /// A saved key is trimmed, shows up as configured, and is exported under the right variable.
  #[test]
  fn save_then_status_and_env() {
    let store = FakeStore::default();
    save(&store, "anthropic", "  sk-test \n").unwrap();

    let anthropic = status(&store).into_iter().find(|p| p.id == "anthropic").unwrap();
    assert!(anthropic.configured);
    assert!(!status(&store).into_iter().find(|p| p.id == "openai").unwrap().configured);
    assert_eq!(load_env(&store), vec![("ANTHROPIC_API_KEY".to_string(), "sk-test".to_string())]);
  }

  /// Deleting a key removes it from the status and from the pi environment; deleting a key
  /// that does not exist is not an error.
  #[test]
  fn delete_removes_the_key() {
    let store = FakeStore::default();
    save(&store, "openai", "k").unwrap();
    remove(&store, "openai").unwrap();
    remove(&store, "openai").unwrap();
    assert!(load_env(&store).is_empty());
  }

  /// The on-premise key is exported to pi under its fixed variable but is not listed among the
  /// cloud providers of the keys screen.
  #[test]
  fn onprem_key_is_exported_but_not_listed() {
    let store = FakeStore::default();
    store.set(ONPREM_ID, "any").unwrap();
    assert_eq!(load_env(&store), vec![(ONPREM_KEY_ENV.to_string(), "any".to_string())]);
    assert!(status(&store).iter().all(|p| p.id != ONPREM_ID));
  }

  /// Unknown providers are refused, so the UI cannot choose an arbitrary variable to export.
  #[test]
  fn unknown_provider_is_rejected() {
    let store = FakeStore::default();
    assert!(save(&store, "LD_PRELOAD", "x").is_err());
    assert!(remove(&store, "nope").is_err());
  }

  /// Empty and multi-line keys are refused before reaching the keychain.
  #[test]
  fn invalid_keys_are_rejected() {
    let store = FakeStore::default();
    assert!(save(&store, "openai", "   ").is_err());
    assert!(save(&store, "openai", "a\nb").is_err());
    assert!(store.0.borrow().is_empty());
  }

  /// Long secrets (an OAuth token set) are split over several entries and read back whole; a shorter
  /// value replacing a longer one leaves no stale pieces; deleting removes every piece.
  #[test]
  fn chunked_store_handles_long_values() {
    let inner = FakeStore::default();
    let store = Chunked(&inner);
    let long: String = "é".repeat(2600);
    store.set("k", &long).unwrap();
    assert_eq!(store.get("k").unwrap().as_deref(), Some(long.as_str()));
    // Three pieces of at most 1000 characters, plus the header.
    assert_eq!(inner.0.borrow().len(), 4);
    store.set("k", "short").unwrap();
    assert_eq!(store.get("k").unwrap().as_deref(), Some("short"));
    assert_eq!(inner.0.borrow().len(), 2);
    store.set("k", "").unwrap();
    assert_eq!(store.get("k").unwrap().as_deref(), Some(""));
    store.delete("k").unwrap();
    assert_eq!(store.get("k").unwrap(), None);
    assert!(inner.0.borrow().is_empty());
  }

  /// Every provider id maps to a distinct environment variable (a copy-paste slip in the
  /// table would make two providers share a key).
  #[test]
  fn provider_table_has_unique_ids_and_variables() {
    let mut ids: Vec<_> = PROVIDERS.iter().map(|p| p.0).collect();
    let mut vars: Vec<_> = PROVIDERS.iter().map(|p| p.1).collect();
    ids.sort();
    ids.dedup();
    vars.sort();
    vars.dedup();
    assert_eq!(ids.len(), PROVIDERS.len());
    assert_eq!(vars.len(), PROVIDERS.len());
  }
}
