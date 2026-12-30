//! Projects in `index.db`: the `projects` table and the project side of `conversations` (schema v3).
//!
//! Role: the SQL half of the projects (the folder half is [`super::disk`]). Names, descriptions and
//! slugs follow AION's rules (`src/projects/` of AION Agents): a slug is derived from the name and
//! made unique, a chat belongs to the project it was created in and never moves.
//! Called by [`super::commands`], [`super::active`], `crate::files` and `crate::session` (to know
//! whether a chat works in a project folder). Every function takes a `&Connection`, so the tests use
//! an in-memory database.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use serde_json::Value;

use crate::permissions;
use crate::store::conversations::{self, DeleteOutcome, now};
use crate::store::{Result, StoreError};

/// Longest project name and description (AION's limits on the same fields).
pub const NAME_MAX: usize = 120;
pub const DESCRIPTION_MAX: usize = 2_000;
/// Longest slug: it appears in the URL of the project page.
const SLUG_MAX: usize = 48;

/// One row of `projects`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ProjectRow {
  pub id: String,
  pub slug: String,
  pub name: String,
  pub description: String,
  /// Canonical absolute path of the project folder.
  pub root_path: String,
  pub created_at: String,
  pub updated_at: String,
  pub last_opened_at: Option<String>,
  /// Colour id from `profiles::COLORS`; `None` until the user picks one (the UI then derives it).
  pub color: Option<String>,
}

impl ProjectRow {
  /// The project folder.
  pub fn root(&self) -> PathBuf {
    PathBuf::from(&self.root_path)
  }
}

/// Columns of [`ProjectRow`], in the order [`row_of`] reads them.
const COLUMNS: &str =
  "id, slug, name, description, root_path, created_at, updated_at, last_opened_at, color";

fn row_of(r: &Row) -> rusqlite::Result<ProjectRow> {
  Ok(ProjectRow {
    id: r.get(0)?,
    slug: r.get(1)?,
    name: r.get(2)?,
    description: r.get(3)?,
    root_path: r.get(4)?,
    created_at: r.get(5)?,
    updated_at: r.get(6)?,
    last_opened_at: r.get(7)?,
    color: r.get(8)?,
  })
}

/// Trims and collapses the blanks of a project name. Errors `project_name_required`, `project_name_too_long`.
pub fn clean_name(raw: &str) -> Result<String> {
  let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
  if name.is_empty() {
    return Err(StoreError::new("project_name_required", "the project needs a name"));
  }
  if name.chars().count() > NAME_MAX {
    return Err(StoreError::new("project_name_too_long", "project name too long"));
  }
  Ok(name)
}

/// Trims a description. Error `project_description_too_long`.
pub fn clean_description(raw: &str) -> Result<String> {
  let text = raw.trim();
  if text.chars().count() > DESCRIPTION_MAX {
    return Err(StoreError::new("project_description_too_long", "description too long"));
  }
  Ok(text.to_string())
}

/// URL-safe base of a slug: lower-case ASCII letters and digits joined by `-`. Accented letters
/// lose their accent (common Latin ones), any other character is a separator; "project" when
/// nothing is left (a name in another script).
fn slug_base(name: &str) -> String {
  let mut out = String::new();
  for c in name.to_lowercase().chars() {
    let mapped = match c {
      'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
      'è' | 'é' | 'ê' | 'ë' => 'e',
      'ì' | 'í' | 'î' | 'ï' => 'i',
      'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
      'ù' | 'ú' | 'û' | 'ü' => 'u',
      'ç' => 'c',
      'ñ' => 'n',
      c if c.is_ascii_alphanumeric() => c,
      _ => '-',
    };
    if mapped == '-' && (out.is_empty() || out.ends_with('-')) {
      continue;
    }
    out.push(mapped);
  }
  let mut slug: String = out.trim_end_matches('-').chars().take(SLUG_MAX).collect();
  slug = slug.trim_end_matches('-').to_string();
  if slug.is_empty() { "project".to_string() } else { slug }
}

/// A slug for `name` not used by any project: `name`, `name-2`, `name-3`...
fn unique_slug(conn: &Connection, name: &str) -> Result<String> {
  let base = slug_base(name);
  let mut candidate = base.clone();
  let mut n = 2;
  loop {
    let taken: i64 =
      conn
        .query_row("SELECT count(*) FROM projects WHERE slug = ?1", [&candidate], |r| r.get(0))?;
    if taken == 0 {
      return Ok(candidate);
    }
    candidate = format!("{base}-{n}");
    n += 1;
  }
}

/// Inserts a project (name, description and colour already cleaned, root canonical) with a fresh slug.
pub fn insert(
  conn: &Connection,
  id: &str,
  name: &str,
  description: &str,
  root: &Path,
  color: Option<&str>,
) -> Result<ProjectRow> {
  let slug = unique_slug(conn, name)?;
  let stamp = now(conn)?;
  conn.execute(
    "INSERT INTO projects (id, slug, name, description, root_path, created_at, updated_at, last_opened_at, color)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6, ?7)",
    params![id, slug, name, description, root.to_string_lossy(), stamp, color],
  )?;
  by_id(conn, id)?.ok_or_else(|| StoreError::new("internal", "project vanished after insert"))
}

/// Project by slug, or `None`.
pub fn by_slug(conn: &Connection, slug: &str) -> Result<Option<ProjectRow>> {
  let sql = format!("SELECT {COLUMNS} FROM projects WHERE slug = ?1");
  Ok(conn.query_row(&sql, [slug], row_of).optional()?)
}

/// Project by slug, or `project_not_found`.
pub fn require(conn: &Connection, slug: &str) -> Result<ProjectRow> {
  by_slug(conn, slug)?.ok_or_else(|| StoreError::new("project_not_found", "unknown project"))
}

/// Project by id, or `None`.
pub fn by_id(conn: &Connection, id: &str) -> Result<Option<ProjectRow>> {
  let sql = format!("SELECT {COLUMNS} FROM projects WHERE id = ?1");
  Ok(conn.query_row(&sql, [id], row_of).optional()?)
}

/// A project (other than `except`) whose folder is `root`, contains it or sits inside it.
///
/// Nested project folders would make one project's chats write into the other's documents and
/// scan them twice, so they are refused like the same folder. Stored roots are canonical, so the
/// comparison is a path prefix test.
pub fn overlapping(
  conn: &Connection,
  root: &Path,
  except: Option<&str>,
) -> Result<Option<ProjectRow>> {
  let sql = format!("SELECT {COLUMNS} FROM projects");
  let mut stmt = conn.prepare(&sql)?;
  let rows = stmt.query_map([], row_of)?.collect::<std::result::Result<Vec<_>, _>>()?;
  Ok(rows.into_iter().find(|p| {
    let other = p.root();
    Some(p.id.as_str()) != except && (other.starts_with(root) || root.starts_with(&other))
  }))
}

/// Activity of a project for the list: own chats and the last time anything happened.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Activity {
  /// Root chats with at least one message (branches and side threads are part of their chat).
  pub chats_count: i64,
  /// Later of the project's own change, its last opening and its latest chat.
  pub last_activity_at: String,
}

/// Every project with its activity, most recently used first (the sidebar shows the first three).
pub fn list(conn: &Connection) -> Result<Vec<(ProjectRow, Activity)>> {
  let sql = format!(
    "SELECT {COLUMNS},
            (SELECT count(*) FROM conversations c WHERE c.project_id = p.id AND c.forked_from_id IS NULL AND c.parent_conversation_id IS NULL
               AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)),
            MAX(p.updated_at, COALESCE(p.last_opened_at, ''),
                COALESCE((SELECT MAX(c.updated_at) FROM conversations c WHERE c.project_id = p.id), '')) AS activity
     FROM projects p ORDER BY activity DESC, p.rowid DESC"
  );
  let mut stmt = conn.prepare(&sql)?;
  let rows = stmt
    .query_map([], |r| {
      Ok((row_of(r)?, Activity { chats_count: r.get(9)?, last_activity_at: r.get(10)? }))
    })?
    .collect::<std::result::Result<Vec<_>, _>>()?;
  Ok(rows)
}

/// Renames, re-describes and/or recolours a project (values already cleaned, `None` = unchanged). The folder is NOT renamed:
/// paths already written in the chats and in the user's own shortcuts would break.
pub fn update(
  conn: &Connection,
  id: &str,
  name: Option<&str>,
  description: Option<&str>,
  color: Option<&str>,
) -> Result<()> {
  let stamp = now(conn)?;
  conn.execute(
    "UPDATE projects SET name = COALESCE(?2, name), description = COALESCE(?3, description), color = COALESCE(?4, color), updated_at = ?5 WHERE id = ?1",
    params![id, name, description, color, stamp],
  )?;
  Ok(())
}

/// Points a project at another folder (canonical), after the user re-linked a moved folder.
pub fn set_root(conn: &Connection, id: &str, root: &Path) -> Result<()> {
  let stamp = now(conn)?;
  conn.execute(
    "UPDATE projects SET root_path = ?2, updated_at = ?3 WHERE id = ?1",
    params![id, root.to_string_lossy(), stamp],
  )?;
  Ok(())
}

/// Records that the project page was opened (it moves up in the sidebar's recent projects).
pub fn touch_opened(conn: &Connection, id: &str) -> Result<()> {
  let stamp = now(conn)?;
  conn.execute("UPDATE projects SET last_opened_at = ?2 WHERE id = ?1", params![id, stamp])?;
  Ok(())
}

/// Deletes a project with its chats and folders and reports the chat files to remove from
/// `sessions/`. The project folder is not touched here (the caller removes `.aion/` only).
///
/// Chats go through [`conversations::delete`] one root at a time, so every pi session file and
/// chat folder is reported exactly as when the user deletes a chat; the `ON DELETE CASCADE` of the
/// schema is only the backstop.
pub fn delete(conn: &Connection, id: &str) -> Result<DeleteOutcome> {
  let mut stmt = conn.prepare(
    "SELECT id FROM conversations WHERE project_id = ?1 AND forked_from_id IS NULL AND parent_conversation_id IS NULL ORDER BY rowid",
  )?;
  let roots =
    stmt.query_map([id], |r| r.get::<_, String>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
  drop(stmt);
  let mut outcome = DeleteOutcome::default();
  for root in roots {
    let one = conversations::delete(conn, &root)?;
    outcome.ids.extend(one.ids);
    outcome.pi_sessions.extend(one.pi_sessions);
    outcome.orphan_dirs.extend(one.orphan_dirs);
  }
  conn.execute("DELETE FROM projects WHERE id = ?1", [id])?;
  Ok(outcome)
}

/// Project of a conversation (also for a branch, which inherits it), or `None`.
pub fn of_conversation(conn: &Connection, conversation_id: &str) -> Result<Option<ProjectRow>> {
  let sql = format!(
    "SELECT {} FROM projects p JOIN conversations c ON c.project_id = p.id WHERE c.id = ?1",
    COLUMNS.split(", ").map(|c| format!("p.{c}")).collect::<Vec<_>>().join(", ")
  );
  Ok(conn.query_row(&sql, [conversation_id], row_of).optional()?)
}

/// Folder of the project of a conversation, or `None` for a classic chat.
pub fn root_of_conversation(conn: &Connection, conversation_id: &str) -> Result<Option<PathBuf>> {
  Ok(of_conversation(conn, conversation_id)?.map(|p| p.root()))
}

/// Chats of a project with at least one message, newest first (same shape as the sidebar list),
/// optionally only those of one of its chat folders.
pub fn conversations(
  conn: &Connection,
  project_id: &str,
  folder_id: Option<&str>,
) -> Result<Vec<Value>> {
  conversations::list_in(conn, folder_id, Some(project_id))
}

/// Opens chat `id` (chosen by the client) inside `project`, optionally with a starting agent.
///
/// Idempotent, like AION's `createProjectConversation`: the composer calls it before the first
/// upload and again at send. A chat that already belongs to the project is left as is; a new or
/// still empty classic chat joins the project; anything else (a chat with messages outside the
/// project, a branch, a chat of another project) is `conversation_not_in_project`, because a chat
/// never changes project.
pub fn create_conversation(
  conn: &Connection,
  project: &ProjectRow,
  id: &str,
  profile: Option<&str>,
) -> Result<()> {
  conversations::ensure(conn, id)?;
  let (current, forked, messages): (Option<String>, Option<String>, i64) = conn.query_row(
    "SELECT project_id, forked_from_id, (SELECT count(*) FROM messages m WHERE m.conversation_id = c.id)
     FROM conversations c WHERE c.id = ?1",
    [id],
    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
  )?;
  match current {
    Some(p) if p == project.id => {}
    None if forked.is_none() && messages == 0 => {
      conn.execute(
        "UPDATE conversations SET project_id = ?2 WHERE id = ?1",
        params![id, project.id],
      )?;
      // A chat starting in a project begins in "auto" (workspace writes pass without asking). It is
      // also the global default, but saved here so it does not depend on it. Only done when the chat
      // joins the project, so a mode the user picks later is never overwritten by the idempotent
      // calls that follow; and only when the chat has no saved permissions yet, so a mode chosen
      // before the first message is respected.
      let chosen = conversations::get(conn, id)?
        .is_some_and(|c| !c["metadata"][permissions::store::KEY].is_null());
      if !chosen {
        permissions::store::set_mode(conn, id, permissions::Mode::Auto)?;
      }
    }
    _ => {
      return Err(StoreError::new(
        "conversation_not_in_project",
        "this chat cannot be moved into the project",
      ));
    }
  }
  // The starting agent only matters before the first message; later the chat's own choice wins.
  if let Some(profile) = profile
    && messages == 0
  {
    conversations::set_profile(conn, id, profile)?;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::{branches, open_in_memory};
  use serde_json::json;

  /// Inserts a project rooted at `/projects/<slug>` for the tests.
  fn project(conn: &Connection, name: &str) -> ProjectRow {
    let id = uuid::Uuid::new_v4().to_string();
    insert(conn, &id, name, "", Path::new(&format!("/projects/{}", slug_base(name))), None).unwrap()
  }

  /// Scenario: slugs are ASCII, accents are folded, and a repeated name gets `-2`.
  #[test]
  fn slugs_are_readable_and_unique() {
    let conn = open_in_memory().unwrap();
    assert_eq!(slug_base("Gara d'appalto — Città 2026"), "gara-d-appalto-citta-2026");
    assert_eq!(slug_base("日本"), "project");
    assert_eq!(project(&conn, "Bilancio").slug, "bilancio");
    assert_eq!(project(&conn, "bilancio").slug, "bilancio-2");
  }

  /// Scenario: names are required and capped; descriptions are trimmed and capped.
  #[test]
  fn names_and_descriptions_are_validated() {
    assert_eq!(clean_name("  Due   parole ").unwrap(), "Due parole");
    assert_eq!(clean_name("  ").unwrap_err().code, "project_name_required");
    assert_eq!(clean_name(&"x".repeat(NAME_MAX + 1)).unwrap_err().code, "project_name_too_long");
    assert_eq!(
      clean_description(&"x".repeat(DESCRIPTION_MAX + 1)).unwrap_err().code,
      "project_description_too_long"
    );
  }

  /// Scenario: a project has no colour until one is picked; renaming it later keeps the colour, and
  /// the chat -> project lookup reads the new column too.
  #[test]
  fn color_is_kept_by_other_changes() {
    let conn = open_in_memory().unwrap();
    let p = project(&conn, "P");
    assert_eq!(p.color, None);
    update(&conn, &p.id, None, None, Some("teal")).unwrap();
    update(&conn, &p.id, Some("Renamed"), None, None).unwrap();
    create_conversation(&conn, &p, "c1", None).unwrap();
    let got = of_conversation(&conn, "c1").unwrap().unwrap();
    assert_eq!((got.name.as_str(), got.color.as_deref()), ("Renamed", Some("teal")));
    assert_eq!(list(&conn).unwrap()[0].0.color.as_deref(), Some("teal"));
    // The badge in the chat header takes the colour from the chat summary.
    let chat = conversations::get(&conn, "c1").unwrap().unwrap();
    assert_eq!(chat["project_color"], "teal");
  }

  /// Scenario: the same, an inner or an outer folder of an existing project overlaps it; a sibling does not.
  #[test]
  fn overlapping_folders_are_detected() {
    let conn = open_in_memory().unwrap();
    let p = project(&conn, "A");
    assert!(overlapping(&conn, Path::new("/projects/a"), None).unwrap().is_some());
    assert!(overlapping(&conn, Path::new("/projects/a/sub"), None).unwrap().is_some());
    assert!(overlapping(&conn, Path::new("/projects"), None).unwrap().is_some());
    assert!(overlapping(&conn, Path::new("/projects/ab"), None).unwrap().is_none());
    assert!(overlapping(&conn, Path::new("/projects/a"), Some(&p.id)).unwrap().is_none());
  }

  /// Scenario: a chat created inside a project starts in "auto"; the call is idempotent and never
  /// resets a mode the user changed afterwards. The mode is saved with the chat, while a classic
  /// chat has nothing saved and follows the global default (also "auto").
  #[test]
  fn project_chats_start_in_auto_mode() {
    use crate::permissions::{Mode, store as perms};
    let conn = open_in_memory().unwrap();
    let p = project(&conn, "P");
    create_conversation(&conn, &p, "c1", None).unwrap();
    assert_eq!(perms::load(&conn, "c1").unwrap().mode, Mode::Auto);
    // Both chats load as "auto", so only the saved metadata tells the two cases apart.
    let saved = |id: &str| {
      conversations::get(&conn, id).unwrap().unwrap()["metadata"][perms::KEY]["mode"].clone()
    };
    assert_eq!(saved("c1"), "auto");
    perms::set_mode(&conn, "c1", Mode::Full).unwrap();
    create_conversation(&conn, &p, "c1", None).unwrap();
    assert_eq!(perms::load(&conn, "c1").unwrap().mode, Mode::Full);
    conversations::ensure(&conn, "classic").unwrap();
    assert!(saved("classic").is_null());
    assert_eq!(perms::load(&conn, "classic").unwrap().mode, Mode::Auto);
  }

  /// Scenario: a project chat is listed only in its project, not in the classic list; its branch
  /// inherits the project; the chat cannot join another project; deleting the project reports the
  /// chat files and removes the chats.
  #[test]
  fn project_chats_are_scoped_inherited_and_deleted_with_the_project() {
    let conn = open_in_memory().unwrap();
    let p = project(&conn, "P");
    let other = project(&conn, "Other");
    create_conversation(&conn, &p, "c1", Some("writer")).unwrap();
    // Idempotent on the same project.
    create_conversation(&conn, &p, "c1", None).unwrap();
    conversations::upsert_message(
      &conn,
      "c1",
      &json!({ "id": "m1", "role": "user", "content": "hi" }),
    )
    .unwrap();
    conversations::upsert_message(
      &conn,
      "classic",
      &json!({ "id": "m2", "role": "user", "content": "x" }),
    )
    .unwrap();

    assert_eq!(conversations(&conn, &p.id, None).unwrap().len(), 1);
    let classic: Vec<_> =
      conversations::list(&conn, None).unwrap().iter().map(|c| c["id"].clone()).collect();
    assert_eq!(classic, [json!("classic")]);
    assert_eq!(conversations::get(&conn, "c1").unwrap().unwrap()["profile_slug"], "writer");
    assert_eq!(conversations::get(&conn, "c1").unwrap().unwrap()["project_slug"], "p");

    let fork = branches::fork(&conn, "c1", "m1", "edited").unwrap();
    let branch = fork["conversation_id"].as_str().unwrap();
    assert_eq!(of_conversation(&conn, branch).unwrap().unwrap().id, p.id);

    assert_eq!(
      create_conversation(&conn, &other, "c1", None).unwrap_err().code,
      "conversation_not_in_project"
    );
    assert_eq!(
      create_conversation(&conn, &p, "classic", None).unwrap_err().code,
      "conversation_not_in_project"
    );

    let outcome = delete(&conn, &p.id).unwrap();
    assert_eq!(outcome.ids.len(), 2);
    assert_eq!(outcome.orphan_dirs, ["c1"]);
    assert!(by_id(&conn, &p.id).unwrap().is_none());
    assert!(conversations::get(&conn, "c1").unwrap().is_none());
    assert_eq!(conversations::list(&conn, None).unwrap().len(), 1);
  }

  /// Scenario: the list counts root chats with messages and puts the most recently used project first.
  #[test]
  fn list_orders_by_activity() {
    let conn = open_in_memory().unwrap();
    let a = project(&conn, "A");
    let _b = project(&conn, "B");
    create_conversation(&conn, &a, "c1", None).unwrap();
    conversations::upsert_message(
      &conn,
      "c1",
      &json!({ "id": "m1", "role": "user", "content": "hi" }),
    )
    .unwrap();
    // Same-millisecond timestamps would make the order depend on the tie-break: make the chat newest.
    conn.execute("UPDATE conversations SET updated_at = '9999' WHERE id = 'c1'", []).unwrap();
    let rows = list(&conn).unwrap();
    assert_eq!(rows[0].0.slug, "a");
    assert_eq!(rows[0].1.chats_count, 1);
    assert_eq!(rows[1].1.chats_count, 0);
  }
}
