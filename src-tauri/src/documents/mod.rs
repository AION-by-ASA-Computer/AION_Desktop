//! Safe changes to the user's documents: `apply_file` and "Ripristina originale".
//!
//! Role: the agent edits a Word, Excel, PowerPoint, CSV or PDF file of the user by generating the
//! result in its working folder and asking to apply it (`apply_file`, a tool of the
//! `aion-permissions` extension). The permission rule is in `permissions/mod.rs`, the channel in
//! `permissions/gate.rs`; here live the file work ([`apply`]), the record of the backups in
//! `index.db` (this file) and the command that puts an original back ([`commands`]).
//! See `docs/piano-sandbox-agente.md`, Fase 2.
//!
//! Like the rest of the permissions this is a convention guided by the skill and the prompt, not
//! a constraint: an approved script can still write to the Desktop directly.

pub mod apply;
pub mod commands;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::store::Result;

/// A backup taken by `apply_file` before replacing a file (table `file_backups`, schema v4).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
  pub id: String,
  /// The chat whose agent replaced the file.
  pub conversation_id: String,
  /// Its folder below `sessions/`, which holds `.backups/<backup_file>`.
  pub session_dir: String,
  /// Canonical path of the file that was replaced.
  pub original_path: String,
  pub backup_file: String,
  pub size: u64,
  /// What the agent said it changed.
  pub summary: String,
  pub created_at: String,
  pub restored_at: Option<String>,
}

/// A document `apply_file` wrote (table `applied_documents`, schema v5).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedDocument {
  pub id: String,
  pub conversation_id: String,
  pub session_dir: String,
  /// Canonical path of the file written.
  pub path: String,
  /// `created`, `replaced` or `copy`.
  pub mode: String,
  pub summary: String,
}

/// Records a document written by `apply_file`.
pub fn insert_applied(conn: &Connection, d: &AppliedDocument) -> Result<()> {
  let now = crate::store::conversations::now(conn)?;
  conn.execute(
    "INSERT INTO applied_documents (id, conversation_id, session_dir, path, mode, summary, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    params![d.id, d.conversation_id, d.session_dir, d.path, d.mode, d.summary, now],
  )?;
  Ok(())
}

/// The applied document `id`, if it exists.
pub fn get_applied(conn: &Connection, id: &str) -> Result<Option<AppliedDocument>> {
  Ok(
    conn
      .query_row(
        "SELECT id, conversation_id, session_dir, path, mode, summary FROM applied_documents WHERE id = ?1",
        [id],
        |r| {
          Ok(AppliedDocument {
            id: r.get(0)?,
            conversation_id: r.get(1)?,
            session_dir: r.get(2)?,
            path: r.get(3)?,
            mode: r.get(4)?,
            summary: r.get(5)?,
          })
        },
      )
      .optional()?,
  )
}

/// Records a backup. `created_at` is set here.
pub fn insert(conn: &Connection, b: &Backup) -> Result<()> {
  let now = crate::store::conversations::now(conn)?;
  conn.execute(
    "INSERT INTO file_backups (id, conversation_id, session_dir, original_path, backup_file, size, summary, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    params![b.id, b.conversation_id, b.session_dir, b.original_path, b.backup_file, b.size as i64, b.summary, now],
  )?;
  Ok(())
}

/// The backup `id`, if it exists.
pub fn get(conn: &Connection, id: &str) -> Result<Option<Backup>> {
  Ok(
    conn
      .query_row(
        "SELECT id, conversation_id, session_dir, original_path, backup_file, size, summary, created_at, restored_at
         FROM file_backups WHERE id = ?1",
        [id],
        |r| {
          Ok(Backup {
            id: r.get(0)?,
            conversation_id: r.get(1)?,
            session_dir: r.get(2)?,
            original_path: r.get(3)?,
            backup_file: r.get(4)?,
            size: r.get::<_, i64>(5)? as u64,
            summary: r.get(6)?,
            created_at: r.get(7)?,
            restored_at: r.get(8)?,
          })
        },
      )
      .optional()?,
  )
}

/// Marks a backup as restored and returns the time.
pub fn mark_restored(conn: &Connection, id: &str) -> Result<String> {
  let now = crate::store::conversations::now(conn)?;
  conn.execute("UPDATE file_backups SET restored_at = ?2 WHERE id = ?1", params![id, now])?;
  Ok(now)
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: a backup is stored, read back and marked restored; an unknown id reads as none.
  #[test]
  fn backups_are_stored_and_marked_restored() {
    let conn = crate::store::open_in_memory().unwrap();
    let b = Backup {
      id: "b1".into(),
      conversation_id: "c1".into(),
      session_dir: "c1".into(),
      original_path: "/u/Offerta.docx".into(),
      backup_file: "b1.docx".into(),
      size: 42,
      summary: "Aggiunta tabella".into(),
      created_at: String::new(),
      restored_at: None,
    };
    insert(&conn, &b).unwrap();
    let read = get(&conn, "b1").unwrap().unwrap();
    assert_eq!(
      (read.size, read.summary.as_str(), read.restored_at.clone()),
      (42, "Aggiunta tabella", None)
    );
    assert!(!read.created_at.is_empty());
    let when = mark_restored(&conn, "b1").unwrap();
    assert_eq!(get(&conn, "b1").unwrap().unwrap().restored_at, Some(when));
    assert_eq!(get(&conn, "nope").unwrap(), None);
  }

  /// Scenario: an applied document is stored and read back by id.
  #[test]
  fn applied_documents_are_stored() {
    let conn = crate::store::open_in_memory().unwrap();
    let d = AppliedDocument {
      id: "d1".into(),
      conversation_id: "c1".into(),
      session_dir: "c1".into(),
      path: "/u/Nuovo.docx".into(),
      mode: "created".into(),
      summary: "Nuovo".into(),
    };
    insert_applied(&conn, &d).unwrap();
    assert_eq!(get_applied(&conn, "d1").unwrap(), Some(d));
    assert_eq!(get_applied(&conn, "nope").unwrap(), None);
  }
}
