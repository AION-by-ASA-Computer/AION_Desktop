//! Sidebar folders of the index (the `folders` port of the UI).
//!
//! Role: Rust port of the folder half of `ui/src/data/adapters/store/memory.ts`, with the limits
//! and error codes of the AION server (`FolderErrorCode` in `ui/src/data/folders.ts`).
//! Folders are purely organisational: deleting one never deletes chats (the schema's
//! `ON DELETE SET NULL` returns them to "Recent").
//! Projects have folders of their own (`folders.project_id`, schema v3): every function that
//! lists, creates or checks names takes the scope (`None` = the classic sidebar, `Some(project id)`
//! = the tree of one project), so the two never mix.
//! Called by: [`super::commands`] (classic folders) and `crate::projects::commands` (project folders).

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use super::conversations::now;
use super::{Result, StoreError};

/// Max folder name length and folder count: the limits the AION server enforces.
pub const FOLDER_NAME_MAX: usize = 128;
pub const MAX_FOLDERS: i64 = 200;

/// Separator between the project id and the name in the key of a project folder: a control
/// character, so no folder name (whitespace is collapsed, control characters never typed) can
/// produce a key that collides with another scope.
const SCOPE_SEPARATOR: char = '\u{1f}';

/// Case-insensitive uniqueness key of a folder name in `project` (see schema v3): the bare
/// lower-case name for the classic sidebar, prefixed by the project id inside a project, because
/// the v1 column constraint makes `name_key` unique across ALL folders.
fn name_key(project: Option<&str>, name: &str) -> String {
  let lower = name.to_lowercase();
  match project {
    Some(id) => format!("{id}{SCOPE_SEPARATOR}{lower}"),
    None => lower,
  }
}

/// Trims, collapses inner whitespace and validates a folder name; returns the clean name and its
/// case-insensitive key in scope `project`. `exclude_id` is the folder being renamed (it may keep
/// its own name).
fn clean_name(
  conn: &Connection,
  raw: &str,
  exclude_id: Option<&str>,
  project: Option<&str>,
) -> Result<(String, String)> {
  let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
  if name.is_empty() {
    return Err(StoreError::folder("folder_name_required"));
  }
  if name.chars().count() > FOLDER_NAME_MAX {
    return Err(StoreError::folder("folder_name_too_long"));
  }
  let key = name_key(project, &name);
  // Case-insensitive uniqueness, checked here for a precise error code (the UNIQUE index is the backstop).
  let taken: i64 = conn.query_row(
    "SELECT count(*) FROM folders WHERE name_key = ?1 AND (?2 IS NULL OR id <> ?2)",
    params![key, exclude_id],
    |r| r.get(0),
  )?;
  if taken > 0 {
    return Err(StoreError::folder("folder_name_taken"));
  }
  Ok((name, key))
}

/// Folder row (the UI's `ChatFolder`) with its live chat count; branches, side threads and empty chats are not counted.
fn folder_of(conn: &Connection, id: &str) -> Result<Option<Value>> {
  let row = conn
    .query_row(
      "SELECT f.id, f.name, f.position, f.created_at, f.updated_at,
              (SELECT count(*) FROM conversations c
                WHERE c.folder_id = f.id AND c.forked_from_id IS NULL AND c.parent_conversation_id IS NULL
                  AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id))
       FROM folders f WHERE f.id = ?1",
      [id],
      |r| {
        Ok((
          r.get::<_, String>(0)?,
          r.get::<_, String>(1)?,
          r.get::<_, i64>(2)?,
          r.get::<_, String>(3)?,
          r.get::<_, String>(4)?,
          r.get::<_, i64>(5)?,
        ))
      },
    )
    .optional()?;
  Ok(row.map(|(id, name, position, created, updated, count)| {
    json!({ "id": id, "name": name, "position": position, "conversation_count": count, "created_at": created, "updated_at": updated })
  }))
}

/// Project of a folder (`None` for a classic folder), or `folder_not_found`.
pub fn scope_of(conn: &Connection, folder_id: &str) -> Result<Option<String>> {
  conn
    .query_row("SELECT project_id FROM folders WHERE id = ?1", [folder_id], |r| r.get(0))
    .optional()?
    .ok_or_else(|| StoreError::folder("folder_not_found"))
}

/// All classic folders in sidebar order.
pub fn list(conn: &Connection) -> Result<Vec<Value>> {
  list_in(conn, None)
}

/// Folders of scope `project` (`None` = classic sidebar) in sidebar order.
pub fn list_in(conn: &Connection, project: Option<&str>) -> Result<Vec<Value>> {
  // `IS` matches NULL to NULL, so one query serves both scopes.
  let mut stmt =
    conn.prepare("SELECT id FROM folders WHERE project_id IS ?1 ORDER BY position, rowid")?;
  let ids = stmt
    .query_map([project], |r| r.get::<_, String>(0))?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  let mut out = Vec::with_capacity(ids.len());
  for id in ids {
    out.extend(folder_of(conn, &id)?);
  }
  Ok(out)
}

/// Creates a classic folder at the end of the list.
pub fn create(conn: &Connection, name: &str) -> Result<Value> {
  create_in(conn, name, None)
}

/// Creates a folder at the end of the list of scope `project`. The 200-folder limit applies to
/// each scope on its own, like the AION server does for project folders.
pub fn create_in(conn: &Connection, name: &str, project: Option<&str>) -> Result<Value> {
  let (name, key) = clean_name(conn, name, None, project)?;
  let count: i64 =
    conn
      .query_row("SELECT count(*) FROM folders WHERE project_id IS ?1", [project], |r| r.get(0))?;
  if count >= MAX_FOLDERS {
    return Err(StoreError::folder("folder_limit_reached"));
  }
  let id = uuid::Uuid::new_v4().to_string();
  let stamp = now(conn)?;
  conn.execute(
    "INSERT INTO folders (id, name, name_key, position, created_at, updated_at, project_id)
     VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(position), -1) + 1 FROM folders WHERE project_id IS ?5), ?4, ?4, ?5)",
    params![id, name, key, stamp, project],
  )?;
  folder_of(conn, &id)?.ok_or_else(|| StoreError::new("internal", "folder vanished after insert"))
}

/// Renames and/or repositions a folder.
pub fn update(
  conn: &Connection,
  folder_id: &str,
  name: Option<&str>,
  position: Option<i64>,
) -> Result<Value> {
  // The scope decides the key, so a project folder is checked against its own project only.
  let project = scope_of(conn, folder_id)?;
  if let Some(raw) = name {
    let (name, key) = clean_name(conn, raw, Some(folder_id), project.as_deref())?;
    conn.execute(
      "UPDATE folders SET name = ?2, name_key = ?3 WHERE id = ?1",
      params![folder_id, name, key],
    )?;
  }
  if let Some(position) = position {
    conn.execute("UPDATE folders SET position = ?2 WHERE id = ?1", params![folder_id, position])?;
  }
  conn
    .execute("UPDATE folders SET updated_at = ?2 WHERE id = ?1", params![folder_id, now(conn)?])?;
  folder_of(conn, folder_id)?.ok_or_else(|| StoreError::folder("folder_not_found"))
}

/// Deletes a folder; its chats return to "Recent" (FK `ON DELETE SET NULL`). Unknown ids are a no-op.
pub fn delete(conn: &Connection, folder_id: &str) -> Result<()> {
  conn.execute("DELETE FROM folders WHERE id = ?1", [folder_id])?;
  Ok(())
}

/// Moves a chat into a folder, or back to "Recent" with `None`. Does not touch `updated_at`
/// (organising chats must not reorder the recency list).
///
/// The folder must belong to the chat's own scope: a project chat goes only into a folder of its
/// project and a classic chat only into a classic folder (anything else is `folder_not_found`,
/// as if the folder did not exist for that chat).
pub fn move_conversation(
  conn: &Connection,
  conversation_id: &str,
  folder_id: Option<&str>,
) -> Result<()> {
  if let Some(folder_id) = folder_id {
    let folder_scope = scope_of(conn, folder_id)?;
    let chat_scope: Option<String> = conn
      .query_row("SELECT project_id FROM conversations WHERE id = ?1", [conversation_id], |r| {
        r.get(0)
      })
      .optional()?
      .flatten();
    if folder_scope != chat_scope {
      return Err(StoreError::folder("folder_not_found"));
    }
  }
  conn.execute(
    "UPDATE conversations SET folder_id = ?2 WHERE id = ?1",
    params![conversation_id, folder_id],
  )?;
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::conversations::{get, list as list_chats, upsert_message};
  use crate::store::open_in_memory;

  /// Scenario: names are normalised and duplicates (case-insensitive), empties and over-long names are rejected.
  #[test]
  fn normalises_and_rejects_duplicates_empties_and_over_long_names() {
    let conn = open_in_memory().unwrap();
    assert_eq!(create(&conn, "  Work   stuff ").unwrap()["name"], "Work stuff");
    assert_eq!(create(&conn, "WORK stuff").unwrap_err().code, "folder_name_taken");
    assert_eq!(create(&conn, "   ").unwrap_err().code, "folder_name_required");
    assert_eq!(
      create(&conn, &"x".repeat(FOLDER_NAME_MAX + 1)).unwrap_err().code,
      "folder_name_too_long"
    );
  }

  /// Scenario: no more than 200 folders.
  #[test]
  fn refuses_more_than_200_folders() {
    let conn = open_in_memory().unwrap();
    for i in 0..MAX_FOLDERS {
      create(&conn, &format!("f{i}")).unwrap();
    }
    assert_eq!(create(&conn, "one more").unwrap_err().code, "folder_limit_reached");
  }

  /// Scenario: counts and filters chats per folder; deleting the folder returns its chats to Recent.
  #[test]
  fn counts_filters_and_returns_chats_to_recent_on_delete() {
    let conn = open_in_memory().unwrap();
    let f = create(&conn, "Work").unwrap();
    let fid = f["id"].as_str().unwrap();
    upsert_message(&conn, "a", &json!({ "id": "m1", "role": "user", "content": "x" })).unwrap();
    upsert_message(&conn, "b", &json!({ "id": "m2", "role": "user", "content": "y" })).unwrap();
    move_conversation(&conn, "a", Some(fid)).unwrap();
    assert_eq!(list(&conn).unwrap()[0]["conversation_count"], 1);
    let in_folder = list_chats(&conn, Some(fid)).unwrap();
    assert_eq!(in_folder.len(), 1);
    assert_eq!(in_folder[0]["id"], "a");

    delete(&conn, fid).unwrap();
    assert!(list(&conn).unwrap().is_empty());
    assert_eq!(get(&conn, "a").unwrap().unwrap()["folder_id"], Value::Null);
    assert_eq!(list_chats(&conn, None).unwrap().len(), 2);
  }

  /// Scenario: unknown folders raise `folder_not_found` on update and on move.
  #[test]
  fn folder_not_found() {
    let conn = open_in_memory().unwrap();
    upsert_message(&conn, "a", &json!({ "id": "m1", "role": "user", "content": "x" })).unwrap();
    assert_eq!(update(&conn, "nope", Some("x"), None).unwrap_err().code, "folder_not_found");
    assert_eq!(move_conversation(&conn, "a", Some("nope")).unwrap_err().code, "folder_not_found");
  }

  /// Scenario: a project folder may reuse a classic folder's name, is listed only in its project,
  /// and a classic chat cannot be filed in it.
  #[test]
  fn project_folders_are_scoped() {
    let conn = open_in_memory().unwrap();
    conn
      .execute(
        "INSERT INTO projects (id, slug, name, root_path, created_at, updated_at) VALUES ('p1','p','P','/x','t','t')",
        [],
      )
      .unwrap();
    create(&conn, "Work").unwrap();
    let pf = create_in(&conn, "work", Some("p1")).unwrap();
    assert_eq!(create_in(&conn, "WORK", Some("p1")).unwrap_err().code, "folder_name_taken");
    assert_eq!(list(&conn).unwrap().len(), 1);
    assert_eq!(list_in(&conn, Some("p1")).unwrap().len(), 1);
    upsert_message(&conn, "a", &json!({ "id": "m1", "role": "user", "content": "x" })).unwrap();
    let pid = pf["id"].as_str().unwrap();
    assert_eq!(move_conversation(&conn, "a", Some(pid)).unwrap_err().code, "folder_not_found");
    // Renaming inside the project keeps the namespaced key: the classic "Work" stays untouched.
    update(&conn, pid, Some("Work"), None).unwrap();
    assert_eq!(create(&conn, "work").unwrap_err().code, "folder_name_taken");
  }

  /// Scenario: folders are listed by position; a rename may keep its own name; positions can be changed.
  #[test]
  fn lists_folders_by_position() {
    let conn = open_in_memory().unwrap();
    let a = create(&conn, "A").unwrap();
    let b = create(&conn, "B").unwrap();
    assert_eq!((a["position"].as_i64(), b["position"].as_i64()), (Some(0), Some(1)));
    update(&conn, a["id"].as_str().unwrap(), Some("a"), Some(5)).unwrap();
    let names: Vec<_> =
      list(&conn).unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect();
    assert_eq!(names, ["B", "a"]);
  }
}
