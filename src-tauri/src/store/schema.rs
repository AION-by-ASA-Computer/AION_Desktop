//! Schema and migrations of `index.db`.
//!
//! Role: brings an empty or older database to the latest version. The version lives in
//! `PRAGMA user_version`; each migration is a numbered step applied inside a transaction, so a
//! crash never leaves a half-migrated file. New features (full-text search, projects,
//! automations) add steps here and never edit an old one.

use rusqlite::Connection;

use super::Result;

/// Ordered migrations: index `i` takes the database from version `i` to `i + 1`.
const MIGRATIONS: &[&str] = &[
  // v1: conversations, messages and folders.
  //
  // - Timestamps are ISO-8601 UTC text (`strftime`), which sorts chronologically as text and is
  //   the format the UI already expects.
  // - `conversations.files_dir` names the folder under `sessions/`: a root chat uses its own id and
  //   its branches share the root's folder (docs/piano-fase-6-storage.md, "Decisioni di progetto").
  // - `pi_session` / `messages.pi_entry_id` bind a chat to pi's JSONL session (T4); both stay NULL
  //   for chats that never ran a turn with a persisted session.
  // - `messages.body` holds every message field the UI keeps besides the columns (timeline,
  //   steps, attachments, reasoning, ...): the UI evolves these without schema changes.
  // - `seq` is dense and 1-based per conversation; it is renumbered by the code on delete, so it
  //   is only indexed, not UNIQUE (a renumbering UPDATE would hit the constraint mid-way).
  // - `name_key` (lower-case name) enforces case-insensitive folder uniqueness.
  "
  CREATE TABLE folders (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    name_key   TEXT NOT NULL UNIQUE,
    position   INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE conversations (
    id             TEXT PRIMARY KEY,
    title          TEXT,
    profile_slug   TEXT NOT NULL,
    metadata       TEXT NOT NULL DEFAULT '{}',
    folder_id      TEXT REFERENCES folders(id) ON DELETE SET NULL,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    forked_from_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    root_id        TEXT,
    fork_seq       INTEGER,
    pi_session     TEXT,
    files_dir      TEXT NOT NULL
  );
  CREATE INDEX conversations_updated ON conversations(updated_at DESC);
  CREATE INDEX conversations_parent ON conversations(forked_from_id, fork_seq);
  CREATE TABLE messages (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    id              TEXT NOT NULL,
    seq             INTEGER NOT NULL,
    role            TEXT NOT NULL,
    content         TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    body            TEXT NOT NULL DEFAULT '{}',
    pi_entry_id     TEXT,
    PRIMARY KEY (conversation_id, id)
  );
  CREATE INDEX messages_order ON messages(conversation_id, seq);
  ",
];

/// Latest schema version known to this build.
pub fn latest_version() -> i64 {
  MIGRATIONS.len() as i64
}

/// Applies every pending migration. Idempotent: a database already at the latest version is left
/// untouched; a database from a NEWER build (downgrade) is refused rather than corrupted.
pub fn migrate(conn: &Connection) -> Result<()> {
  let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
  if current > latest_version() {
    return Err(super::StoreError::new(
      "internal",
      format!("index.db has schema v{current}, newer than this app understands (v{})", latest_version()),
    ));
  }
  for (index, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(sql)?;
    // `user_version` cannot be bound as a parameter; the value is a loop counter, not input.
    tx.execute_batch(&format!("PRAGMA user_version = {}", index + 1))?;
    tx.commit()?;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: an empty database is brought to the latest version, and migrating twice is a no-op.
  #[test]
  fn migrates_an_empty_database_and_is_idempotent() {
    let conn = super::super::open_in_memory().unwrap();
    let v: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
    assert_eq!(v, latest_version());
    migrate(&conn).unwrap();
    let tables: i64 = conn
      .query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('folders','conversations','messages')", [], |r| r.get(0))
      .unwrap();
    assert_eq!(tables, 3);
  }

  /// Scenario: a database written by a newer app must not be opened and silently downgraded.
  #[test]
  fn refuses_a_newer_schema() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&format!("PRAGMA user_version = {}", latest_version() + 1)).unwrap();
    assert!(migrate(&conn).is_err());
  }
}
