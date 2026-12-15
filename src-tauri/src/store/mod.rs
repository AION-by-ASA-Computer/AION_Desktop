//! Conversation index of the desktop: SQLite file `index.db` owned by the shell.
//!
//! Role in the system: the persistent implementation of the UI ports `conversations` and `folders`
//! (`ui/src/data/{conversations,folders}.ts`). The WebView reaches it only through the Tauri
//! commands of [`commands`]; the rules (titles from the first message, folder limits, branch
//! navigator data, cascade deletes) live here and not in TypeScript, so that future shell-side
//! writers (the automation scheduler) apply the same rules without a UI.
//! The rules are a 1:1 port of the in-memory store `ui/src/data/adapters/store/memory.ts`, which
//! stays as the browser/test fallback; `*_tests` in each module mirror `memory.test.ts`.
//!
//! Layout: [`schema`] (migrations), [`conversations`] (chats and messages), [`branches`]
//! (fork and navigator data), [`sessions`] (pi session bookkeeping, T4), [`folders`], [`commands`] (Tauri glue). Every function takes a plain
//! `&Connection` so tests run against an in-memory database without Tauri.
//! Architecture reference: `docs/architettura.md` ("Dove stanno i dati"), plan:
//! `docs/piano-fase-6-storage.md` (T1).

pub mod branches;
pub mod commands;
pub mod conversations;
pub mod folders;
pub mod schema;
pub mod sessions;

use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;

/// Profile every new conversation starts with (mirrors `LOCAL_PROFILE_SLUG` of the UI).
pub const DEFAULT_PROFILE: &str = "aion_std";

/// Failure of a store operation, serialized to the UI as `{ code, message }`.
///
/// `code` is machine-readable: folder codes are the `FolderErrorCode` values of
/// `ui/src/data/folders.ts` (the adapter rebuilds a `FolderError` from them); the others are
/// `not_found`, `invalid_id`, `invalid_input` and `internal`.
#[derive(Debug, Clone, Serialize)]
pub struct StoreError {
  pub code: String,
  pub message: String,
}

impl StoreError {
  /// Builds an error with a stable code and a human-readable message (for logs, not for the UI).
  pub fn new(code: &str, message: impl Into<String>) -> Self {
    Self { code: code.to_string(), message: message.into() }
  }

  /// Folder error: the message repeats the code because the UI translates by code.
  pub fn folder(code: &str) -> Self {
    Self::new(code, code)
  }
}

impl From<rusqlite::Error> for StoreError {
  fn from(err: rusqlite::Error) -> Self {
    Self::new("internal", format!("database error: {err}"))
  }
}

impl From<serde_json::Error> for StoreError {
  fn from(err: serde_json::Error) -> Self {
    Self::new("internal", format!("invalid stored JSON: {err}"))
  }
}

impl From<std::io::Error> for StoreError {
  fn from(err: std::io::Error) -> Self {
    Self::new("internal", format!("i/o error: {err}"))
  }
}

/// Result alias of the store.
pub type Result<T> = std::result::Result<T, StoreError>;

/// True for ids that are safe to use as a folder name under `sessions/` and as a database key:
/// 1–64 characters of `[A-Za-z0-9_-]`. The UI chooses conversation ids itself, and the id
/// becomes a directory name, so anything else (`..`, separators, drive letters) is refused.
pub fn is_safe_id(id: &str) -> bool {
  !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Opens (creating if needed) the database at `path` and brings it to the latest schema.
///
/// WAL keeps readers from blocking the single writer; foreign keys are off by default in SQLite
/// and the cascades of the schema depend on them.
pub fn open(path: &Path) -> Result<Connection> {
  let conn = Connection::open(path)?;
  conn.pragma_update(None, "journal_mode", "WAL")?;
  prepare(conn)
}

/// In-memory database with the same schema, for tests.
#[cfg(test)]
pub fn open_in_memory() -> Result<Connection> {
  prepare(Connection::open_in_memory()?)
}

/// Shared setup of [`open`] and [`open_in_memory`].
fn prepare(conn: Connection) -> Result<Connection> {
  conn.pragma_update(None, "foreign_keys", true)?;
  schema::migrate(&conn)?;
  Ok(conn)
}

/// Managed Tauri state: the open database, or the reason it could not be opened.
///
/// Like `PiState`, a start failure does not abort the app: it is kept and reported by every
/// command, so the UI can show it instead of the window failing to appear.
pub struct IndexState {
  slot: std::result::Result<Mutex<Connection>, String>,
}

impl IndexState {
  /// Opens `<app data>/index.db`. Called once from the Tauri `setup` hook.
  pub fn open(path: &Path) -> Self {
    let slot = open(path).map(Mutex::new).map_err(|e| e.message);
    if let Err(err) = &slot {
      log::error!("cannot open the conversation index {}: {err}", path.display());
    }
    Self { slot }
  }

  /// Runs `f` with exclusive access to the connection.
  pub fn with<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
    let conn = self.slot.as_ref().map_err(|e| StoreError::new("internal", format!("index unavailable: {e}")))?;
    let guard = conn.lock().map_err(|_| StoreError::new("internal", "index lock poisoned"))?;
    f(&guard)
  }
}
