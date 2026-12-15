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
  // - `conversations.files_dir` (renamed `session_dir` by v2) named a chat folder: a root chat uses
  //   its own id and its branches share the root's folder.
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
  // v2: one folder per chat under `sessions/` ("sessions/<root>/{uploads,workspace,.pi}").
  //
  // - `files_dir` becomes `session_dir`: it no longer names a folder under `files/` but the chat
  //   folder `sessions/<session_dir>/` (a root chat uses its own id, branches share the root's).
  // - RESET, by product decision (no data migration): the v1 layout kept uploads in `files/<dir>/`
  //   and pi's contexts as flat `sessions/<id>.jsonl`, whose headers carry the old working
  //   folder, so no row of v1 can be served by the new layout. `messages` goes first (it
  //   references `conversations`), then `conversations`, so no row points to a path that is
  //   about to be deleted (the shell removes those folders after this migration, see
  //   `files::remove_legacy_layout`).
  // - `folders` is kept: those rows are only names chosen by the user and hold no path, so the
  //   reset has no reason to take them away.
  "
  DELETE FROM messages;
  DELETE FROM conversations;
  ALTER TABLE conversations RENAME COLUMN files_dir TO session_dir;
  ",
];

/// First schema version whose layout is `sessions/<session_dir>/...`. A database that was opened at
/// an older version (including an empty file) is reset by [`MIGRATIONS`] and the shell must then
/// delete the old `files/` folder and the flat `sessions/*.jsonl` files (they have no index row).
pub const SESSION_LAYOUT_VERSION: i64 = 2;

/// Latest schema version known to this build.
pub fn latest_version() -> i64 {
  MIGRATIONS.len() as i64
}

/// Applies every pending migration and returns the version the database had BEFORE (0 for a new
/// file). The caller uses it to run one-off file system work tied to a migration (the layout reset
/// of v2) exactly when that migration just ran.
///
/// Idempotent: a database already at the latest version is left untouched (and a second call
/// returns the latest version); a database from a NEWER build (downgrade) is refused rather than
/// corrupted.
pub fn migrate(conn: &Connection) -> Result<i64> {
  let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
  if current > latest_version() {
    return Err(super::StoreError::new(
      "internal",
      format!(
        "index.db has schema v{current}, newer than this app understands (v{})",
        latest_version()
      ),
    ));
  }
  for (index, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(sql)?;
    // `user_version` cannot be bound as a parameter; the value is a loop counter, not input.
    tx.execute_batch(&format!("PRAGMA user_version = {}", index + 1))?;
    tx.commit()?;
  }
  Ok(current)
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

  /// Scenario: a v1 database with chats, messages and a folder is reset by v2: conversations and
  /// messages are gone, the folder stays, `session_dir` is queryable, and `migrate` reports v1.
  #[test]
  fn v2_resets_chats_keeps_folders_and_renames_the_column() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    conn.execute_batch(MIGRATIONS[0]).unwrap();
    conn.execute_batch("PRAGMA user_version = 1").unwrap();
    conn.execute_batch(
      "INSERT INTO folders VALUES ('f1','Work','work',0,'t','t');
       INSERT INTO conversations (id, profile_slug, created_at, updated_at, files_dir) VALUES ('c1','p','t','t','c1');
       INSERT INTO messages (conversation_id, id, seq, role, content, created_at) VALUES ('c1','m1',1,'user','hi','t');",
    )
    .unwrap();

    assert_eq!(migrate(&conn).unwrap(), 1);

    let count = |table: &str| -> i64 {
      conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    };
    assert_eq!((count("conversations"), count("messages"), count("folders")), (0, 0, 1));
    conn.execute("INSERT INTO conversations (id, profile_slug, created_at, updated_at, session_dir) VALUES ('c2','p','t','t','c2')", []).unwrap();

    // A second run must report the latest version and keep the new data.
    assert_eq!(migrate(&conn).unwrap(), latest_version());
    assert_eq!(count("conversations"), 1);
  }

  /// Scenario: a brand-new file reports version 0, which still counts as "layout reset".
  #[test]
  fn new_database_reports_version_zero() {
    let conn = Connection::open_in_memory().unwrap();
    let from = migrate(&conn).unwrap();
    assert_eq!(from, 0);
    assert!(from < SESSION_LAYOUT_VERSION);
  }
}
