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
  // v3: projects, whose folder is a real folder of the user (docs/architettura.md, § Progetti).
  //
  // - `projects.root_path` is the canonical absolute path of the project folder, chosen by the user
  //   or created under Documents/AION. It is NOT unique in SQL: two spellings of one folder (case on
  //   macOS, verbatim prefixes on Windows) would slip past a text constraint, so `projects::store`
  //   compares canonical paths in code before inserting or relinking.
  // - `slug` is the URL id of the page (`/projects/<slug>`); `id` (a UUID) is also written to
  //   `<folder>/.aion/project.json`, so a moved or re-adopted folder is recognised.
  // - `conversations.project_id` is set when a chat is created in a project and never changes;
  //   branches inherit it (`store::branches::fork`). CASCADE is only a backstop: deleting a project
  //   deletes its chats through `conversations::delete` first, which also reports the files to remove.
  // - `folders.project_id`: chat folders inside a project (sidebar tree of the project). The v1
  //   column constraint `name_key UNIQUE` cannot be relaxed without rebuilding `folders` (a rebuild
  //   would SET NULL every `conversations.folder_id` through the foreign key), so project folders
  //   namespace their key instead: `<project id>\u{1f}<lower-case name>` (see `store::folders`).
  "
  CREATE TABLE projects (
    id             TEXT PRIMARY KEY,
    slug           TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    root_path      TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    last_opened_at TEXT
  );
  ALTER TABLE conversations ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;
  ALTER TABLE folders ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;
  CREATE INDEX conversations_project ON conversations(project_id, updated_at DESC);
  CREATE INDEX folders_project ON folders(project_id, position);
  ",
  // v4: snapshots of the user's files taken by `apply_file` before replacing them
  // (docs/piano-sandbox-agente.md, Fase 2; `documents/`).
  //
  // - `backup_file` is the name of the copy inside `sessions/<session_dir>/.backups/`: the copy
  //   lives in the chat folder, so deleting the chat deletes it too (a known limit of the plan).
  // - No foreign key to `conversations`: the first turn of a chat can run before its row exists,
  //   and a backup must never be lost to a failed constraint. Rows of a deleted chat are dropped by
  //   `conversations::delete`; a stale row only points to a file that is gone, which restore reports.
  // - `original_path` is the canonical path that was replaced, where a restore writes back.
  // - `restored_at` is set once the user clicked "Ripristina originale".
  "
  CREATE TABLE file_backups (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    session_dir     TEXT NOT NULL,
    original_path   TEXT NOT NULL,
    backup_file     TEXT NOT NULL,
    size            INTEGER NOT NULL,
    summary         TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    restored_at     TEXT
  );
  CREATE INDEX file_backups_conversation ON file_backups(conversation_id, created_at);
  ",
  // v5: every document `apply_file` wrote (created, replaced or saved as a copy), for the card at
  // the end of the turn that lets the user download it (`documents/commands.rs`). The WebView may
  // only save a copy of a file listed here, never of an arbitrary path.
  //
  // - `id` is the one the tool result carries (`Document id:`); for a replacement it is also the id
  //   of its row in `file_backups`.
  // - `path` is the canonical file written; `mode` is `created`, `replaced` or `copy`.
  // - Same deletion rule as `file_backups`: dropped by `conversations::delete`.
  "
  CREATE TABLE applied_documents (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    session_dir     TEXT NOT NULL,
    path            TEXT NOT NULL,
    mode            TEXT NOT NULL,
    summary         TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL
  );
  CREATE INDEX applied_documents_conversation ON applied_documents(conversation_id, created_at);
  ",
  // v6: automations (scheduled prompts) and their run history (docs/architettura.md, § Automazioni).
  //
  // - `automations` is the desktop port of AION Agents' `scheduled_jobs`; there is no tenant or
  //   user column because the desktop has a single user.
  // - `cron_expression` is a 5-field cron evaluated in the IANA zone `timezone`; `next_run_at` is
  //   the next fire time as ISO-8601 UTC text, so `due` is a plain text comparison
  //   (`enabled = 1 AND next_run_at <= now`), served by the `(enabled, next_run_at)` index.
  // - `session_mode = 'fixed'` reuses one chat (`session_id`, created on the first run); `'new'`
  //   opens a chat per run. `session_id` is deliberately NOT a foreign key: the chat may be deleted
  //   by the user and the runner then simply starts a new one.
  // - `project_id` is fixed at creation, like for chats. CASCADE: deleting a project deletes its
  //   automations (and, through the second table, their run history).
  // - `pause_reason` is NULL for an active or manually paused automation and names why the shell
  //   paused it otherwise (`profile_missing`, `project_access_lost`, ...).
  // - `automation_runs.conversation_id` is not a foreign key either: the history outlives the chat.
  //   `assistant_preview` is the first characters of the reply, for the history list.
  "
  CREATE TABLE automations (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    cron_expression TEXT NOT NULL,
    timezone        TEXT NOT NULL,
    profile_slug    TEXT NOT NULL,
    prompt          TEXT NOT NULL,
    session_mode    TEXT NOT NULL DEFAULT 'fixed' CHECK (session_mode IN ('fixed', 'new')),
    session_id      TEXT,
    project_id      TEXT REFERENCES projects(id) ON DELETE CASCADE,
    permission_mode TEXT NOT NULL DEFAULT 'auto' CHECK (permission_mode IN ('ask', 'auto', 'full')),
    enabled         INTEGER NOT NULL DEFAULT 1,
    pause_reason    TEXT,
    next_run_at     TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  );
  CREATE INDEX automations_due ON automations(enabled, next_run_at);
  CREATE INDEX automations_project ON automations(project_id);
  CREATE TABLE automation_runs (
    id                TEXT PRIMARY KEY,
    automation_id     TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    trigger           TEXT NOT NULL CHECK (trigger IN ('scheduler', 'manual', 'catchup')),
    started_at        TEXT NOT NULL,
    finished_at       TEXT,
    status            TEXT NOT NULL CHECK (status IN ('running', 'success', 'error', 'skipped', 'needs_confirmation')),
    conversation_id   TEXT,
    error_message     TEXT,
    assistant_preview TEXT
  );
  CREATE INDEX automation_runs_history ON automation_runs(automation_id, started_at DESC);
  ",
  // v7: side threads (`store/side_threads.rs`).
  //
  // A thread is a conversation opened from a passage of another one: `parent_message_id` is the
  // answer it comes from (no foreign key: the thread survives a regenerated or deleted answer) and
  // `anchor_json` the passage (`{quote, prefix, suffix}`). The cascade is the backstop of
  // `conversations::delete`, which also collects the files to remove.
  "
  ALTER TABLE conversations ADD COLUMN parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE;
  ALTER TABLE conversations ADD COLUMN parent_message_id TEXT;
  ALTER TABLE conversations ADD COLUMN anchor_json TEXT;
  CREATE INDEX conversations_side_threads ON conversations(parent_conversation_id, created_at);
  ",
  // v8: the colour the user picked for a project or an automation (presentation only).
  //
  // - A short id from `profiles::COLORS`, checked by the two stores and never CSS. No CHECK here: a
  //   colour added later would need a table rebuild.
  // - NULL = never chosen (every row older than v8): the UI derives a stable colour from the name.
  "
  ALTER TABLE projects ADD COLUMN color TEXT;
  ALTER TABLE automations ADD COLUMN color TEXT;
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

  /// Scenario: v3 adds the projects table and the project columns, and a project chat and a project
  /// folder whose name equals a classic folder's can coexist (namespaced key).
  #[test]
  fn v3_adds_projects() {
    let conn = super::super::open_in_memory().unwrap();
    conn
      .execute_batch(
        "INSERT INTO projects (id, slug, name, root_path, created_at, updated_at) VALUES ('p1','demo','Demo','/tmp/demo','t','t');
         INSERT INTO conversations (id, profile_slug, created_at, updated_at, session_dir, project_id) VALUES ('c1','p','t','t','c1','p1');
         INSERT INTO folders (id, name, name_key, position, created_at, updated_at) VALUES ('f1','Work','work',0,'t','t');
         INSERT INTO folders (id, name, name_key, position, created_at, updated_at, project_id) VALUES ('f2','Work','p1\u{1f}work',0,'t','t','p1');",
      )
      .unwrap();
    // Deleting the project row cascades to its chats and folders (backstop of `projects::store::delete`).
    conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();
    let left: i64 = conn
      .query_row(
        "SELECT (SELECT count(*) FROM conversations) + (SELECT count(*) FROM folders)",
        [],
        |r| r.get(0),
      )
      .unwrap();
    assert_eq!(left, 1);
  }

  /// Scenario: v4 adds the backup table, which accepts a row for a chat not stored yet.
  #[test]
  fn v4_adds_file_backups() {
    let conn = super::super::open_in_memory().unwrap();
    conn
      .execute(
        "INSERT INTO file_backups (id, conversation_id, session_dir, original_path, backup_file, size, created_at) VALUES ('b1','not-stored','c1','/x/a.docx','b1.docx',3,'t')",
        [],
      )
      .unwrap();
    let restored: Option<String> =
      conn.query_row("SELECT restored_at FROM file_backups", [], |r| r.get(0)).unwrap();
    assert_eq!(restored, None);
  }

  /// Scenario: v5 adds the record of the documents `apply_file` wrote.
  #[test]
  fn v5_adds_applied_documents() {
    let conn = super::super::open_in_memory().unwrap();
    conn
      .execute(
        "INSERT INTO applied_documents (id, conversation_id, session_dir, path, mode, created_at) VALUES ('d1','c1','c1','/x/a.docx','created','t')",
        [],
      )
      .unwrap();
  }

  /// Scenario: v6 adds automations and runs; deleting a project cascades to its automations and
  /// their runs, deleting an automation cascades to its runs, and enum columns reject bad values.
  #[test]
  fn v6_adds_automations_with_cascades() {
    let conn = super::super::open_in_memory().unwrap();
    conn
      .execute_batch(
        "INSERT INTO projects (id, slug, name, root_path, created_at, updated_at) VALUES ('p1','demo','Demo','/tmp/demo','t','t');
         INSERT INTO automations (id, name, cron_expression, timezone, profile_slug, prompt, project_id, created_at, updated_at)
           VALUES ('a1','Daily','0 9 * * *','UTC','aion_std','hi','p1','t','t'),
                  ('a2','Personal','0 9 * * *','UTC','aion_std','hi',NULL,'t','t');
         INSERT INTO automation_runs (id, automation_id, trigger, started_at, status) VALUES
           ('r1','a1','scheduler','t','running'), ('r2','a2','manual','t','success');",
      )
      .unwrap();
    let count = |table: &str| -> i64 {
      conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    };
    // Project -> its automation -> that automation's run; the personal automation is untouched.
    conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();
    assert_eq!((count("automations"), count("automation_runs")), (1, 1));
    // Automation -> runs.
    conn.execute("DELETE FROM automations WHERE id = 'a2'", []).unwrap();
    assert_eq!((count("automations"), count("automation_runs")), (0, 0));
    // CHECK constraints guard the enum-like columns.
    let bad = conn.execute(
      "INSERT INTO automations (id, name, cron_expression, timezone, profile_slug, prompt, permission_mode, created_at, updated_at)
       VALUES ('a3','x','* * * * *','UTC','p','x','root','t','t')",
      [],
    );
    assert!(bad.is_err());
  }

  /// Scenario: a v7 database keeps its projects and automations; their colour starts as "never chosen".
  #[test]
  fn v8_adds_an_empty_color() {
    let conn = Connection::open_in_memory().unwrap();
    for sql in &MIGRATIONS[..7] {
      conn.execute_batch(sql).unwrap();
    }
    conn
      .execute_batch(
        "PRAGMA user_version = 7;
         INSERT INTO projects (id, slug, name, root_path, created_at, updated_at) VALUES ('p1','demo','Demo','/tmp/demo','t','t');
         INSERT INTO automations (id, name, cron_expression, timezone, profile_slug, prompt, created_at, updated_at)
           VALUES ('a1','Daily','0 9 * * *','UTC','aion_std','hi','t','t');",
      )
      .unwrap();
    assert_eq!(migrate(&conn).unwrap(), 7);
    for table in ["projects", "automations"] {
      let color: Option<String> =
        conn.query_row(&format!("SELECT color FROM {table}"), [], |r| r.get(0)).unwrap();
      assert_eq!(color, None);
    }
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
