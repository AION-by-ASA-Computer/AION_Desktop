//! Automations and their run history in `index.db` (schema v6).
//!
//! Role: the SQL half of the automations feature. Rules follow AION Agents' `scheduled_jobs`
//! (`src/runtime/cron_*.py`, `src/projects/automations.py`): a bounded number of automations,
//! a `next_run_at` kept in UTC, `pause_reason` to tell a shell-made pause from a manual one, and
//! a capped run history per automation.
//! Called by the future runner, scheduler and Tauri commands, always through
//! `IndexState::with`; every function takes a `&Connection` so the tests use an in-memory database.

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter};
use serde::Serialize;

use super::cron;
use crate::profiles::clean_color;
use crate::store::conversations::now;
use crate::store::{Result, StoreError};

/// Most automations the app keeps. Each one wakes pi on a schedule, so the cap bounds the load.
pub const MAX_AUTOMATIONS: i64 = 50;
/// Run history kept per automation; older rows are pruned when a new run starts.
pub const RUNS_KEPT: i64 = 50;
/// Longest stored `assistant_preview` (characters), the same cap as AION Agents.
pub const PREVIEW_MAX: usize = 4_000;
pub const NAME_MAX: usize = 120;
pub const DESCRIPTION_MAX: usize = 2_000;
/// Longest prompt: the whole text is sent to the model on every run.
pub const PROMPT_MAX: usize = 20_000;

/// Message stored on runs that were still `running` when the app started (the app crashed or was
/// killed mid-run, so nobody will ever finish them).
pub const ORPHAN_MESSAGE: &str = "interrupted: the app stopped while this run was in progress";

/// Run states that end a run.
const FINAL_STATUSES: [&str; 4] = ["success", "error", "skipped", "needs_confirmation"];

/// One row of `automations`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AutomationRow {
  pub id: String,
  pub name: String,
  pub description: String,
  pub cron_expression: String,
  /// IANA zone name the cron expression is evaluated in.
  pub timezone: String,
  pub profile_slug: String,
  pub prompt: String,
  /// `fixed` (one chat reused) or `new` (a chat per run).
  pub session_mode: String,
  /// Chat reused by `fixed`; `None` until the first run creates it.
  pub session_id: Option<String>,
  pub project_id: Option<String>,
  /// `ask`, `auto` or `full`: the permission mode of the run (nobody is there to confirm).
  pub permission_mode: String,
  pub enabled: bool,
  /// Why the shell paused it (`profile_missing`, `project_access_lost`...); `None` when active or
  /// paused by the user.
  pub pause_reason: Option<String>,
  /// Next fire time (ISO-8601 UTC); `None` while paused.
  pub next_run_at: Option<String>,
  pub created_at: String,
  pub updated_at: String,
  /// Colour id from `profiles::COLORS`; `None` until the user picks one (the UI then derives it).
  pub color: Option<String>,
}

/// One row of `automation_runs`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RunRow {
  pub id: String,
  pub automation_id: String,
  /// `scheduler`, `manual` or `catchup`.
  pub trigger: String,
  pub started_at: String,
  pub finished_at: Option<String>,
  /// `running`, `success`, `error`, `skipped` or `needs_confirmation`.
  pub status: String,
  pub conversation_id: Option<String>,
  pub error_message: Option<String>,
  pub assistant_preview: Option<String>,
}

/// Fields of a new automation. The cron expression is validated by [`insert`].
#[derive(Debug, Clone)]
pub struct NewAutomation {
  pub name: String,
  pub description: String,
  pub cron_expression: String,
  pub timezone: String,
  pub profile_slug: String,
  pub prompt: String,
  pub session_mode: String,
  /// Fixed at creation, like the project of a chat.
  pub project_id: Option<String>,
  pub permission_mode: String,
  pub color: Option<String>,
}

/// Fields [`update`] may change; `None` leaves a field as it is. The project never changes.
#[derive(Debug, Clone, Default)]
pub struct AutomationPatch {
  pub name: Option<String>,
  pub description: Option<String>,
  pub cron_expression: Option<String>,
  pub timezone: Option<String>,
  pub profile_slug: Option<String>,
  pub prompt: Option<String>,
  pub session_mode: Option<String>,
  pub permission_mode: Option<String>,
  pub color: Option<String>,
}

/// Which automations [`pause_for`] pauses.
#[derive(Debug, Clone, Copy)]
pub enum PauseTarget<'a> {
  /// Every automation that runs this agent profile (the profile was deleted).
  Profile(&'a str),
  /// Every automation of this project (its folder is missing).
  Project(&'a str),
}

const COLUMNS: &str = "id, name, description, cron_expression, timezone, profile_slug, prompt, \
  session_mode, session_id, project_id, permission_mode, enabled, pause_reason, next_run_at, \
  created_at, updated_at, color";

fn row_of(r: &Row) -> rusqlite::Result<AutomationRow> {
  Ok(AutomationRow {
    id: r.get(0)?,
    name: r.get(1)?,
    description: r.get(2)?,
    cron_expression: r.get(3)?,
    timezone: r.get(4)?,
    profile_slug: r.get(5)?,
    prompt: r.get(6)?,
    session_mode: r.get(7)?,
    session_id: r.get(8)?,
    project_id: r.get(9)?,
    permission_mode: r.get(10)?,
    enabled: r.get::<_, i64>(11)? != 0,
    pause_reason: r.get(12)?,
    next_run_at: r.get(13)?,
    created_at: r.get(14)?,
    updated_at: r.get(15)?,
    color: r.get(16)?,
  })
}

const RUN_COLUMNS: &str = "id, automation_id, trigger, started_at, finished_at, status, \
  conversation_id, error_message, assistant_preview";

fn run_of(r: &Row) -> rusqlite::Result<RunRow> {
  Ok(RunRow {
    id: r.get(0)?,
    automation_id: r.get(1)?,
    trigger: r.get(2)?,
    started_at: r.get(3)?,
    finished_at: r.get(4)?,
    status: r.get(5)?,
    conversation_id: r.get(6)?,
    error_message: r.get(7)?,
    assistant_preview: r.get(8)?,
  })
}

/// Formats an instant exactly like `conversations::now` (millisecond ISO-8601 UTC), so stored
/// times compare correctly as text.
pub fn iso(at: DateTime<Utc>) -> String {
  at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Trims and collapses blanks of a name. Errors `automation_name_required`, `automation_name_too_long`.
fn clean_name(raw: &str) -> Result<String> {
  let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
  if name.is_empty() {
    return Err(StoreError::new("automation_name_required", "the automation needs a name"));
  }
  if name.chars().count() > NAME_MAX {
    return Err(StoreError::new("automation_name_too_long", "automation name too long"));
  }
  Ok(name)
}

fn clean_description(raw: &str) -> Result<String> {
  let text = raw.trim();
  if text.chars().count() > DESCRIPTION_MAX {
    return Err(StoreError::new("automation_description_too_long", "description too long"));
  }
  Ok(text.to_string())
}

/// Errors `automation_prompt_required`, `automation_prompt_too_long`.
fn clean_prompt(raw: &str) -> Result<String> {
  let text = raw.trim();
  if text.is_empty() {
    return Err(StoreError::new("automation_prompt_required", "the automation needs a prompt"));
  }
  if text.chars().count() > PROMPT_MAX {
    return Err(StoreError::new("automation_prompt_too_long", "prompt too long"));
  }
  Ok(text.to_string())
}

fn clean_profile(raw: &str) -> Result<String> {
  let slug = raw.trim();
  if slug.is_empty() {
    return Err(StoreError::new("invalid_input", "the automation needs an agent profile"));
  }
  Ok(slug.to_string())
}

/// Checks a value against the allowed words of an enum-like column (the schema also has a CHECK,
/// but this gives a clear error code instead of a constraint failure).
fn one_of(value: &str, allowed: &[&str], what: &str) -> Result<String> {
  let v = value.trim().to_lowercase();
  if allowed.contains(&v.as_str()) {
    Ok(v)
  } else {
    Err(StoreError::new("invalid_input", format!("invalid {what}: {value:?}")))
  }
}

fn session_mode_of(raw: &str) -> Result<String> {
  one_of(raw, &["fixed", "new"], "session_mode")
}

fn permission_mode_of(raw: &str) -> Result<String> {
  one_of(raw, &["ask", "auto", "full"], "permission_mode")
}

/// Inserts an automation (enabled, active) and computes its first `next_run_at`.
/// Errors: `automation_limit_reached`, the `clean_*` codes, `invalid_cron`, `invalid_timezone`,
/// `invalid_input` (bad enum value, unknown colour).
pub fn insert(conn: &Connection, id: &str, new: &NewAutomation) -> Result<AutomationRow> {
  let count: i64 = conn.query_row("SELECT count(*) FROM automations", [], |r| r.get(0))?;
  if count >= MAX_AUTOMATIONS {
    return Err(StoreError::new("automation_limit_reached", "too many automations"));
  }
  let name = clean_name(&new.name)?;
  let description = clean_description(&new.description)?;
  let prompt = clean_prompt(&new.prompt)?;
  let profile = clean_profile(&new.profile_slug)?;
  let session_mode = session_mode_of(&new.session_mode)?;
  let permission_mode = permission_mode_of(&new.permission_mode)?;
  let color = new.color.as_deref().map(clean_color).transpose()?;
  let expr = cron::validate(&new.cron_expression, &new.timezone)?;
  let tz = new.timezone.trim();
  let next = cron::next_after(&expr, tz, Utc::now())?;
  let stamp = now(conn)?;
  // The project must exist: report it as bad input instead of a raw foreign-key failure.
  if let Some(project) = &new.project_id {
    let known: i64 =
      conn.query_row("SELECT count(*) FROM projects WHERE id = ?1", [project], |r| r.get(0))?;
    if known == 0 {
      return Err(StoreError::new("not_found", "project not found"));
    }
  }
  conn.execute(
    "INSERT INTO automations (id, name, description, cron_expression, timezone, profile_slug, prompt,
       session_mode, project_id, permission_mode, enabled, next_run_at, created_at, updated_at, color)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, ?12, ?12, ?13)",
    params![
      id,
      name,
      description,
      expr,
      tz,
      profile,
      prompt,
      session_mode,
      new.project_id,
      permission_mode,
      iso(next),
      stamp,
      color
    ],
  )?;
  get(conn, id)?.ok_or_else(|| StoreError::new("internal", "automation vanished after insert"))
}

/// Automation by id, or `None`.
pub fn get(conn: &Connection, id: &str) -> Result<Option<AutomationRow>> {
  let sql = format!("SELECT {COLUMNS} FROM automations WHERE id = ?1");
  Ok(conn.query_row(&sql, [id], row_of).optional()?)
}

/// Automations of one scope, oldest first: a project's (`Some(project id)`) or the personal ones
/// that belong to no project (`None`), matching the two places the UI lists them.
pub fn list(conn: &Connection, project_id: Option<&str>) -> Result<Vec<AutomationRow>> {
  let (clause, args): (&str, Vec<&str>) = match project_id {
    Some(p) => ("project_id = ?1", vec![p]),
    None => ("project_id IS NULL", vec![]),
  };
  let sql = format!("SELECT {COLUMNS} FROM automations WHERE {clause} ORDER BY created_at, id");
  let mut stmt = conn.prepare(&sql)?;
  let rows = stmt.query_map(params_from_iter(args), row_of)?;
  Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Every automation of every scope (used by the scheduler and the tray menu).
pub fn list_all(conn: &Connection) -> Result<Vec<AutomationRow>> {
  let sql = format!("SELECT {COLUMNS} FROM automations ORDER BY created_at, id");
  let mut stmt = conn.prepare(&sql)?;
  let rows = stmt.query_map([], row_of)?;
  Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Number of enabled automations (the tray and autostart only matter when there is one).
pub fn count_enabled(conn: &Connection) -> Result<i64> {
  Ok(conn.query_row("SELECT count(*) FROM automations WHERE enabled = 1", [], |r| r.get(0))?)
}

/// Applies a patch. When the schedule (expression or zone) changes and the automation is active,
/// `next_run_at` is recomputed from now. Errors as [`insert`], plus `not_found`.
pub fn update(conn: &Connection, id: &str, patch: &AutomationPatch) -> Result<AutomationRow> {
  let cur = get(conn, id)?.ok_or_else(|| StoreError::new("not_found", "automation not found"))?;
  let name = patch.name.as_deref().map(clean_name).transpose()?.unwrap_or(cur.name);
  let description =
    patch.description.as_deref().map(clean_description).transpose()?.unwrap_or(cur.description);
  let prompt = patch.prompt.as_deref().map(clean_prompt).transpose()?.unwrap_or(cur.prompt);
  let profile =
    patch.profile_slug.as_deref().map(clean_profile).transpose()?.unwrap_or(cur.profile_slug);
  let session_mode =
    patch.session_mode.as_deref().map(session_mode_of).transpose()?.unwrap_or(cur.session_mode);
  let permission_mode = patch
    .permission_mode
    .as_deref()
    .map(permission_mode_of)
    .transpose()?
    .unwrap_or(cur.permission_mode);
  let color = patch.color.as_deref().map(clean_color).transpose()?.or(cur.color);
  let tz = patch.timezone.as_deref().map(str::trim).unwrap_or(&cur.timezone).to_string();
  let expr = cron::validate(patch.cron_expression.as_deref().unwrap_or(&cur.cron_expression), &tz)?;
  let schedule_changed = expr != cur.cron_expression || tz != cur.timezone;
  // A paused automation has no next run; resuming computes one.
  let next = if schedule_changed && cur.enabled {
    Some(iso(cron::next_after(&expr, &tz, Utc::now())?))
  } else {
    cur.next_run_at
  };
  conn.execute(
    "UPDATE automations SET name = ?2, description = ?3, cron_expression = ?4, timezone = ?5,
       profile_slug = ?6, prompt = ?7, session_mode = ?8, permission_mode = ?9, next_run_at = ?10,
       updated_at = ?11, color = ?12 WHERE id = ?1",
    params![
      id,
      name,
      description,
      expr,
      tz,
      profile,
      prompt,
      session_mode,
      permission_mode,
      next,
      now(conn)?,
      color
    ],
  )?;
  get(conn, id)?.ok_or_else(|| StoreError::new("internal", "automation vanished after update"))
}

/// Deletes an automation; its runs go with it (CASCADE). Returns false when it did not exist.
pub fn delete(conn: &Connection, id: &str) -> Result<bool> {
  Ok(conn.execute("DELETE FROM automations WHERE id = ?1", [id])? > 0)
}

/// Binds the chat a `fixed` automation reuses (set by the runner on the first run).
pub fn set_session_id(conn: &Connection, id: &str, session_id: &str) -> Result<()> {
  conn.execute(
    "UPDATE automations SET session_id = ?2, updated_at = ?3 WHERE id = ?1",
    params![id, session_id, now(conn)?],
  )?;
  Ok(())
}

/// Pauses (`enabled = false`) or resumes an automation by the user's choice.
///
/// Both directions clear `pause_reason`: a manual pause is "disabled, no reason" and a resume
/// takes responsibility for whatever the shell had paused it for (the caller re-checks that the
/// agent/project are valid first). Resuming recomputes `next_run_at` from now, so missed slots
/// while it was paused are not replayed; pausing clears it.
pub fn set_enabled(conn: &Connection, id: &str, enabled: bool) -> Result<AutomationRow> {
  let cur = get(conn, id)?.ok_or_else(|| StoreError::new("not_found", "automation not found"))?;
  let next = if enabled {
    Some(iso(cron::next_after(&cur.cron_expression, &cur.timezone, Utc::now())?))
  } else {
    None
  };
  conn.execute(
    "UPDATE automations SET enabled = ?2, pause_reason = NULL, next_run_at = ?3, updated_at = ?4 WHERE id = ?1",
    params![id, enabled, next, now(conn)?],
  )?;
  get(conn, id)?.ok_or_else(|| StoreError::new("internal", "automation vanished after update"))
}

/// Pauses every enabled automation matching `target`, recording `reason` so the UI can explain
/// why (e.g. `profile_missing`, `project_access_lost`). Returns the number paused.
pub fn pause_for(conn: &Connection, target: PauseTarget<'_>, reason: &str) -> Result<usize> {
  let (column, value) = match target {
    PauseTarget::Profile(slug) => ("profile_slug", slug),
    PauseTarget::Project(id) => ("project_id", id),
  };
  // `column` comes from the closed enum above, never from input.
  let sql = format!(
    "UPDATE automations SET enabled = 0, pause_reason = ?2, next_run_at = NULL, updated_at = ?3
     WHERE {column} = ?1 AND enabled = 1"
  );
  Ok(conn.execute(&sql, params![value, reason, now(conn)?])?)
}

/// Enabled automations whose `next_run_at` is at or before `at`, most overdue first.
pub fn due(conn: &Connection, at: DateTime<Utc>) -> Result<Vec<AutomationRow>> {
  let sql = format!(
    "SELECT {COLUMNS} FROM automations WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1
     ORDER BY next_run_at, id"
  );
  let mut stmt = conn.prepare(&sql)?;
  let rows = stmt.query_map([iso(at)], row_of)?;
  Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Moves `next_run_at` to the first fire time strictly after `after` and returns it. Called when
/// a run starts (or a missed slot is skipped): using the real clock as `after` makes several
/// missed slots collapse into one run (coalescing) instead of a burst.
pub fn mark_fired(conn: &Connection, id: &str, after: DateTime<Utc>) -> Result<DateTime<Utc>> {
  let cur = get(conn, id)?.ok_or_else(|| StoreError::new("not_found", "automation not found"))?;
  let next = cron::next_after(&cur.cron_expression, &cur.timezone, after)?;
  conn.execute(
    "UPDATE automations SET next_run_at = ?2, updated_at = ?3 WHERE id = ?1",
    params![id, iso(next), now(conn)?],
  )?;
  Ok(next)
}

/// Starts a run in state `running` and prunes the history to the last [`RUNS_KEPT`] runs of the
/// automation (the new one included).
pub fn insert_run(
  conn: &Connection,
  run_id: &str,
  automation_id: &str,
  trigger: &str,
) -> Result<RunRow> {
  let trigger = one_of(trigger, &["scheduler", "manual", "catchup"], "trigger")?;
  conn.execute(
    "INSERT INTO automation_runs (id, automation_id, trigger, started_at, status)
     VALUES (?1, ?2, ?3, ?4, 'running')",
    params![run_id, automation_id, trigger, now(conn)?],
  )?;
  // Keep the newest RUNS_KEPT by start time (rowid breaks ties between runs in one millisecond).
  conn.execute(
    "DELETE FROM automation_runs WHERE automation_id = ?1 AND id NOT IN (
       SELECT id FROM automation_runs WHERE automation_id = ?1
       ORDER BY started_at DESC, rowid DESC LIMIT ?2)",
    params![automation_id, RUNS_KEPT],
  )?;
  run(conn, run_id)?.ok_or_else(|| StoreError::new("internal", "run vanished after insert"))
}

/// Run by id, or `None`.
pub fn run(conn: &Connection, run_id: &str) -> Result<Option<RunRow>> {
  let sql = format!("SELECT {RUN_COLUMNS} FROM automation_runs WHERE id = ?1");
  Ok(conn.query_row(&sql, [run_id], run_of).optional()?)
}

/// Ends a run with a final `status`, stamping `finished_at`. The preview is cut to
/// [`PREVIEW_MAX`] characters. Error `invalid_input` for a non-final status, `not_found`.
pub fn finish_run(
  conn: &Connection,
  run_id: &str,
  status: &str,
  conversation_id: Option<&str>,
  error_message: Option<&str>,
  assistant_preview: Option<&str>,
) -> Result<RunRow> {
  let status = one_of(status, &FINAL_STATUSES, "run status")?;
  let preview: Option<String> = assistant_preview.map(|p| p.chars().take(PREVIEW_MAX).collect());
  let changed = conn.execute(
    "UPDATE automation_runs SET status = ?2, finished_at = ?3, conversation_id = ?4,
       error_message = ?5, assistant_preview = ?6 WHERE id = ?1",
    params![run_id, status, now(conn)?, conversation_id, error_message, preview],
  )?;
  if changed == 0 {
    return Err(StoreError::new("not_found", "run not found"));
  }
  run(conn, run_id)?.ok_or_else(|| StoreError::new("internal", "run vanished after update"))
}

/// History of an automation, newest first, at most `limit` rows.
pub fn list_runs(conn: &Connection, automation_id: &str, limit: i64) -> Result<Vec<RunRow>> {
  let sql = format!(
    "SELECT {RUN_COLUMNS} FROM automation_runs WHERE automation_id = ?1
     ORDER BY started_at DESC, rowid DESC LIMIT ?2"
  );
  let mut stmt = conn.prepare(&sql)?;
  let rows = stmt.query_map(params![automation_id, limit], run_of)?;
  Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Turns every run still `running` into `error`. Called once at startup, before the scheduler:
/// no run can legitimately be in progress then, so those are leftovers of a crash. Returns how many.
pub fn cleanup_orphaned_runs(conn: &Connection) -> Result<usize> {
  Ok(conn.execute(
    "UPDATE automation_runs SET status = 'error', finished_at = ?1, error_message = ?2
     WHERE status = 'running'",
    params![now(conn)?, ORPHAN_MESSAGE],
  )?)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::open_in_memory;
  use chrono::Duration;

  fn new_auto(name: &str) -> NewAutomation {
    NewAutomation {
      name: name.into(),
      description: String::new(),
      cron_expression: "0 9 * * *".into(),
      timezone: "Europe/Rome".into(),
      profile_slug: "aion_std".into(),
      prompt: "Summarize my day".into(),
      session_mode: "fixed".into(),
      project_id: None,
      permission_mode: "auto".into(),
      color: None,
    }
  }

  fn add_project(conn: &Connection, id: &str) {
    conn
      .execute(
        "INSERT INTO projects (id, slug, name, root_path, created_at, updated_at) VALUES (?1, ?1, ?1, '/tmp/x', 't', 't')",
        [id],
      )
      .unwrap();
  }

  /// Scenario: creating an automation cleans the fields, enables it and schedules the next run in
  /// the future; get and list return it, and the scope filter separates personal from project.
  #[test]
  fn insert_get_and_list_by_scope() {
    let conn = open_in_memory().unwrap();
    add_project(&conn, "p1");
    let a = insert(&conn, "a1", &new_auto("  Daily   report ")).unwrap();
    assert_eq!(a.name, "Daily report");
    assert!(a.enabled && a.pause_reason.is_none() && a.session_id.is_none());
    assert!(a.next_run_at.unwrap() > iso(Utc::now()));
    let mut in_project = new_auto("Project job");
    in_project.project_id = Some("p1".into());
    insert(&conn, "a2", &in_project).unwrap();
    assert_eq!(list(&conn, None).unwrap().len(), 1);
    assert_eq!(list(&conn, Some("p1")).unwrap()[0].id, "a2");
    assert_eq!(list_all(&conn).unwrap().len(), 2);
    assert_eq!(get(&conn, "a1").unwrap().unwrap().id, "a1");
    assert!(get(&conn, "zzz").unwrap().is_none());
  }

  /// Scenario: the colour picked at creation survives other edits, can be changed, and an unknown id
  /// is refused.
  #[test]
  fn color_is_stored_and_checked() {
    let conn = open_in_memory().unwrap();
    let mut new = new_auto("x");
    new.color = Some("plum".into());
    assert_eq!(insert(&conn, "a1", &new).unwrap().color.as_deref(), Some("plum"));
    let patch = AutomationPatch { name: Some("y".into()), ..Default::default() };
    assert_eq!(update(&conn, "a1", &patch).unwrap().color.as_deref(), Some("plum"));
    let patch = AutomationPatch { color: Some("teal".into()), ..Default::default() };
    assert_eq!(update(&conn, "a1", &patch).unwrap().color.as_deref(), Some("teal"));
    let bad = AutomationPatch { color: Some("#fff".into()), ..Default::default() };
    assert_eq!(update(&conn, "a1", &bad).unwrap_err().code, "invalid_input");
  }

  /// Scenario: invalid input is refused with stable codes and nothing is stored.
  #[test]
  fn insert_validates_input() {
    let conn = open_in_memory().unwrap();
    let code = |f: &dyn Fn(&mut NewAutomation)| {
      let mut n = new_auto("x");
      f(&mut n);
      insert(&conn, "a", &n).unwrap_err().code
    };
    assert_eq!(code(&|n| n.name = "  ".into()), "automation_name_required");
    assert_eq!(code(&|n| n.prompt = "".into()), "automation_prompt_required");
    assert_eq!(code(&|n| n.cron_expression = "nope".into()), "invalid_cron");
    assert_eq!(code(&|n| n.timezone = "Mars/Base".into()), "invalid_timezone");
    assert_eq!(code(&|n| n.session_mode = "rolling".into()), "invalid_input");
    assert_eq!(code(&|n| n.permission_mode = "root".into()), "invalid_input");
    assert_eq!(code(&|n| n.project_id = Some("ghost".into())), "not_found");
    assert!(list_all(&conn).unwrap().is_empty());
  }

  /// Scenario: the 51st automation is refused.
  #[test]
  fn enforces_the_automation_limit() {
    let conn = open_in_memory().unwrap();
    for i in 0..MAX_AUTOMATIONS {
      insert(&conn, &format!("a{i}"), &new_auto("job")).unwrap();
    }
    let err = insert(&conn, "extra", &new_auto("job")).unwrap_err();
    assert_eq!(err.code, "automation_limit_reached");
  }

  /// Scenario: update changes fields; changing the schedule recomputes `next_run_at`, changing
  /// only the prompt keeps it; the project is untouched.
  #[test]
  fn update_recomputes_next_run_only_when_schedule_changes() {
    let conn = open_in_memory().unwrap();
    let a = insert(&conn, "a1", &new_auto("job")).unwrap();
    let b = update(
      &conn,
      "a1",
      &AutomationPatch { prompt: Some("New prompt".into()), ..Default::default() },
    )
    .unwrap();
    assert_eq!((b.prompt.as_str(), &b.next_run_at), ("New prompt", &a.next_run_at));
    let c = update(
      &conn,
      "a1",
      &AutomationPatch { cron_expression: Some("30 3 1 1 *".into()), ..Default::default() },
    )
    .unwrap();
    // Jan 1st 03:30 can never coincide with the daily 09:00 of `new_auto` (a `*/5` schedule could,
    // right before 09:00), so the comparison does not depend on when the test runs.
    assert_ne!(c.next_run_at, a.next_run_at);
    assert_eq!(c.cron_expression, "30 3 1 1 *");
    let err = update(&conn, "nope", &AutomationPatch::default()).unwrap_err();
    assert_eq!(err.code, "not_found");
  }

  /// Scenario: manual pause clears the next run and has no reason; resume restores a future one.
  #[test]
  fn set_enabled_pauses_and_resumes() {
    let conn = open_in_memory().unwrap();
    insert(&conn, "a1", &new_auto("job")).unwrap();
    let p = set_enabled(&conn, "a1", false).unwrap();
    assert!(!p.enabled && p.next_run_at.is_none() && p.pause_reason.is_none());
    assert_eq!(count_enabled(&conn).unwrap(), 0);
    let r = set_enabled(&conn, "a1", true).unwrap();
    assert!(r.enabled && r.next_run_at.unwrap() > iso(Utc::now()));
    assert_eq!(count_enabled(&conn).unwrap(), 1);
  }

  /// Scenario: `pause_for` pauses only the matching, enabled automations and records the reason;
  /// resuming clears the reason.
  #[test]
  fn pause_for_profile_and_project() {
    let conn = open_in_memory().unwrap();
    add_project(&conn, "p1");
    insert(&conn, "a1", &new_auto("one")).unwrap();
    let mut other = new_auto("two");
    other.profile_slug = "writer".into();
    other.project_id = Some("p1".into());
    insert(&conn, "a2", &other).unwrap();
    assert_eq!(pause_for(&conn, PauseTarget::Profile("writer"), "profile_missing").unwrap(), 1);
    let a2 = get(&conn, "a2").unwrap().unwrap();
    assert_eq!(a2.pause_reason.as_deref(), Some("profile_missing"));
    assert!(!a2.enabled && a2.next_run_at.is_none());
    assert!(get(&conn, "a1").unwrap().unwrap().enabled);
    // Already paused ones are not counted again; the project target hits the remaining one only
    // when it is enabled.
    assert_eq!(pause_for(&conn, PauseTarget::Project("p1"), "project_access_lost").unwrap(), 0);
    assert_eq!(get(&conn, "a2").unwrap().unwrap().pause_reason.as_deref(), Some("profile_missing"));
    assert_eq!(set_enabled(&conn, "a2", true).unwrap().pause_reason, None);
  }

  /// Scenario: `due` returns only enabled automations at or past their time, most overdue first;
  /// `mark_fired` moves the next run strictly after the given instant, so two missed slots
  /// collapse into one run.
  #[test]
  fn due_and_mark_fired_coalesce_missed_slots() {
    let conn = open_in_memory().unwrap();
    insert(&conn, "a1", &new_auto("job")).unwrap();
    insert(&conn, "a2", &new_auto("job2")).unwrap();
    let past = iso(Utc::now() - Duration::days(2));
    let earlier = iso(Utc::now() - Duration::days(3));
    conn.execute("UPDATE automations SET next_run_at = ?1 WHERE id = 'a1'", [&past]).unwrap();
    conn.execute("UPDATE automations SET next_run_at = ?1 WHERE id = 'a2'", [&earlier]).unwrap();
    let now = Utc::now();
    let ids: Vec<String> = due(&conn, now).unwrap().into_iter().map(|a| a.id).collect();
    assert_eq!(ids, ["a2", "a1"]);
    // Several days missed: after firing, the next slot is in the future, not the day after the
    // missed one, so the scheduler does not replay each missed slot.
    let next = mark_fired(&conn, "a1", now).unwrap();
    assert!(next > now);
    assert!(due(&conn, now).unwrap().iter().all(|a| a.id != "a1"));
    // A disabled automation is never due.
    set_enabled(&conn, "a2", false).unwrap();
    assert!(due(&conn, now + Duration::days(400)).unwrap().iter().all(|a| a.id != "a2"));
  }

  /// Scenario: run lifecycle. A run starts `running`, finishes with a status, conversation and
  /// preview (cut to PREVIEW_MAX); a non-final status and a bad trigger are refused.
  #[test]
  fn run_lifecycle_and_preview_cap() {
    let conn = open_in_memory().unwrap();
    insert(&conn, "a1", &new_auto("job")).unwrap();
    let r = insert_run(&conn, "r1", "a1", "scheduler").unwrap();
    assert_eq!((r.status.as_str(), r.finished_at.is_none()), ("running", true));
    let long = "é".repeat(PREVIEW_MAX + 100);
    let done = finish_run(&conn, "r1", "success", Some("c1"), None, Some(&long)).unwrap();
    assert_eq!(done.status, "success");
    assert_eq!(done.conversation_id.as_deref(), Some("c1"));
    assert_eq!(done.assistant_preview.unwrap().chars().count(), PREVIEW_MAX);
    assert!(done.finished_at.is_some());
    assert_eq!(
      finish_run(&conn, "r1", "running", None, None, None).unwrap_err().code,
      "invalid_input"
    );
    assert_eq!(insert_run(&conn, "r2", "a1", "cosmic").unwrap_err().code, "invalid_input");
    assert_eq!(
      finish_run(&conn, "ghost", "error", None, None, None).unwrap_err().code,
      "not_found"
    );
  }

  /// Scenario: retention. After 55 runs only the newest 50 remain (newest first in the list), and
  /// another automation's history is untouched.
  #[test]
  fn keeps_only_the_last_runs_per_automation() {
    let conn = open_in_memory().unwrap();
    insert(&conn, "a1", &new_auto("job")).unwrap();
    insert(&conn, "a2", &new_auto("other")).unwrap();
    insert_run(&conn, "other-run", "a2", "manual").unwrap();
    for i in 0..55 {
      insert_run(&conn, &format!("r{i:02}"), "a1", "scheduler").unwrap();
    }
    let runs = list_runs(&conn, "a1", 100).unwrap();
    assert_eq!(runs.len() as i64, RUNS_KEPT);
    assert_eq!(runs[0].id, "r54");
    assert_eq!(runs.last().unwrap().id, "r05");
    assert_eq!(list_runs(&conn, "a2", 100).unwrap().len(), 1);
    assert_eq!(list_runs(&conn, "a1", 3).unwrap().len(), 3);
  }

  /// Scenario: orphans. Runs left `running` by a crash become `error` with a message; finished
  /// runs are untouched.
  #[test]
  fn cleanup_orphaned_runs_marks_running_as_error() {
    let conn = open_in_memory().unwrap();
    insert(&conn, "a1", &new_auto("job")).unwrap();
    insert_run(&conn, "r1", "a1", "scheduler").unwrap();
    insert_run(&conn, "r2", "a1", "manual").unwrap();
    finish_run(&conn, "r2", "success", None, None, None).unwrap();
    assert_eq!(cleanup_orphaned_runs(&conn).unwrap(), 1);
    let r1 = run(&conn, "r1").unwrap().unwrap();
    assert_eq!(r1.status, "error");
    assert_eq!(r1.error_message.as_deref(), Some(ORPHAN_MESSAGE));
    assert!(r1.finished_at.is_some());
    assert_eq!(run(&conn, "r2").unwrap().unwrap().status, "success");
    assert_eq!(cleanup_orphaned_runs(&conn).unwrap(), 0);
  }

  /// Scenario: cascades. Deleting an automation removes its runs; deleting a project removes its
  /// automations and their runs; `session_id` can be bound for a fixed-session automation.
  #[test]
  fn delete_and_project_cascade_remove_runs() {
    let conn = open_in_memory().unwrap();
    add_project(&conn, "p1");
    let mut n = new_auto("proj");
    n.project_id = Some("p1".into());
    insert(&conn, "a1", &n).unwrap();
    insert(&conn, "a2", &new_auto("personal")).unwrap();
    insert_run(&conn, "r1", "a1", "manual").unwrap();
    insert_run(&conn, "r2", "a2", "manual").unwrap();
    set_session_id(&conn, "a2", "chat-1").unwrap();
    assert_eq!(get(&conn, "a2").unwrap().unwrap().session_id.as_deref(), Some("chat-1"));
    conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();
    assert!(get(&conn, "a1").unwrap().is_none() && run(&conn, "r1").unwrap().is_none());
    assert!(delete(&conn, "a2").unwrap());
    assert!(run(&conn, "r2").unwrap().is_none());
    assert!(!delete(&conn, "a2").unwrap());
  }
}
