//! Tauri commands of the automations, the glue between the UI and [`super::store`] / [`super::runner`].
//!
//! Role: every rule the UI relies on is enforced here in Rust (the WebView is not trusted): field
//! limits and cron/timezone validity come from the store, this layer adds what needs more than one
//! table or the disk: the agent must exist, the project must be reachable, a reused chat must
//! belong to the same scope as the automation. Each command returns `Result<_, StoreError>`, which
//! the UI receives as `{ code, message }`.
//!
//! The logic lives in plain functions over `&Connection` (`create`, `update`, `resume`...) so the
//! tests need no Tauri app; the `#[tauri::command]` functions only resolve state, call them and
//! emit [`runner::CHANGED_EVENT`] so open lists refresh.

use std::path::Path;

use rusqlite::Connection;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, State};

use super::runner;
use super::store::{self, AutomationPatch, AutomationRow, NewAutomation, RunRow};
use crate::store::{IndexState, Result, StoreError, conversations};
use crate::{profiles, projects};

/// Most runs the history command returns.
const RUNS_LIMIT_MAX: i64 = store::RUNS_KEPT;

/// Fields of a new automation as the UI sends them.
#[derive(Debug, Deserialize)]
pub struct NewInput {
  pub name: String,
  #[serde(default)]
  pub description: String,
  pub cron_expression: String,
  pub timezone: String,
  pub profile_slug: String,
  pub prompt: String,
  /// `fixed` or `new`.
  pub session_mode: String,
  /// Existing chat a `fixed` automation continues; omitted to let the first run create it.
  pub session_id: Option<String>,
  /// Slug of the project the automation belongs to; omitted for a classic (no project) one.
  pub project_slug: Option<String>,
  /// `ask`, `auto` or `full`.
  pub permission_mode: String,
  /// Colour id from `profiles::COLORS`; omitted when never chosen.
  pub color: Option<String>,
}

/// Fields of an automation that may change (`None` = unchanged). The project never changes.
#[derive(Debug, Default, Deserialize)]
pub struct PatchInput {
  pub name: Option<String>,
  pub description: Option<String>,
  pub cron_expression: Option<String>,
  pub timezone: Option<String>,
  pub profile_slug: Option<String>,
  pub prompt: Option<String>,
  pub session_mode: Option<String>,
  pub session_id: Option<String>,
  pub permission_mode: Option<String>,
  pub color: Option<String>,
}

/// Fails with `profile_missing` unless agent `slug` exists.
fn require_profile(data: &Path, slug: &str) -> Result<()> {
  if profiles::exists(data, slug.trim()) {
    Ok(())
  } else {
    Err(StoreError::new("profile_missing", "the agent of this automation does not exist"))
  }
}

/// Fails with `project_access_lost` when the project folder is gone.
fn require_reachable(project: &projects::store::ProjectRow) -> Result<()> {
  if project.root().is_dir() {
    Ok(())
  } else {
    Err(StoreError::new("project_access_lost", "the project folder is missing"))
  }
}

/// A chat a `fixed` automation may reuse: it must exist and live in the same scope as the
/// automation (the same project, or no project at all). Same rule as a branch or a message that
/// cannot cross projects; otherwise an automation could write into a chat of another project.
fn require_same_scope(conn: &Connection, chat: &str, project_id: Option<&str>) -> Result<()> {
  if conversations::get(conn, chat)?.is_none() {
    return Err(StoreError::new("not_found", "the chosen chat does not exist"));
  }
  let chat_project = projects::store::of_conversation(conn, chat)?.map(|p| p.id);
  if chat_project.as_deref() != project_id {
    return Err(StoreError::new(
      "session_project_mismatch",
      "the chosen chat belongs to a different project",
    ));
  }
  Ok(())
}

/// Creates an automation after the cross-table checks. Returns the stored row.
pub fn create(conn: &Connection, data: &Path, id: &str, input: NewInput) -> Result<AutomationRow> {
  require_profile(data, &input.profile_slug)?;
  let project = match input.project_slug.as_deref() {
    Some(slug) => {
      let project = projects::store::require(conn, slug)?;
      require_reachable(&project)?;
      Some(project)
    }
    None => None,
  };
  let project_id = project.as_ref().map(|p| p.id.clone());
  if let Some(chat) = &input.session_id {
    if input.session_mode.trim() != "fixed" {
      return Err(StoreError::new("invalid_input", "only a fixed automation reuses a chat"));
    }
    require_same_scope(conn, chat, project_id.as_deref())?;
  }
  let row = store::insert(
    conn,
    id,
    &NewAutomation {
      name: input.name,
      description: input.description,
      cron_expression: input.cron_expression,
      timezone: input.timezone,
      profile_slug: input.profile_slug,
      prompt: input.prompt,
      session_mode: input.session_mode,
      project_id,
      permission_mode: input.permission_mode,
      color: input.color,
    },
  )?;
  match &input.session_id {
    Some(chat) => {
      store::set_session_id(conn, id, chat)?;
      store::get(conn, id)?.ok_or_else(|| StoreError::new("internal", "automation vanished"))
    }
    None => Ok(row),
  }
}

/// Applies a patch after the cross-table checks.
pub fn update(
  conn: &Connection,
  data: &Path,
  id: &str,
  patch: PatchInput,
) -> Result<AutomationRow> {
  let current =
    store::get(conn, id)?.ok_or_else(|| StoreError::new("not_found", "automation not found"))?;
  if let Some(slug) = &patch.profile_slug {
    require_profile(data, slug)?;
  }
  if let Some(chat) = &patch.session_id {
    let mode = patch.session_mode.as_deref().unwrap_or(&current.session_mode);
    if mode.trim() != "fixed" {
      return Err(StoreError::new("invalid_input", "only a fixed automation reuses a chat"));
    }
    require_same_scope(conn, chat, current.project_id.as_deref())?;
  }
  let row = store::update(
    conn,
    id,
    &AutomationPatch {
      name: patch.name,
      description: patch.description,
      cron_expression: patch.cron_expression,
      timezone: patch.timezone,
      profile_slug: patch.profile_slug,
      prompt: patch.prompt,
      session_mode: patch.session_mode,
      permission_mode: patch.permission_mode,
      color: patch.color,
    },
  )?;
  match &patch.session_id {
    Some(chat) => {
      store::set_session_id(conn, id, chat)?;
      store::get(conn, id)?.ok_or_else(|| StoreError::new("internal", "automation vanished"))
    }
    None => Ok(row),
  }
}

/// Resumes an automation. It is refused while what paused it is still true (the agent is gone, the
/// project folder is missing): resuming would only fire a run that skips itself.
pub fn resume(conn: &Connection, data: &Path, id: &str) -> Result<AutomationRow> {
  let current =
    store::get(conn, id)?.ok_or_else(|| StoreError::new("not_found", "automation not found"))?;
  require_profile(data, &current.profile_slug)?;
  if let Some(project_id) = &current.project_id {
    let project = projects::store::by_id(conn, project_id)?
      .ok_or_else(|| StoreError::new("project_access_lost", "the project no longer exists"))?;
    require_reachable(&project)?;
  }
  store::set_enabled(conn, id, true)
}

/// Lists automations, of one project when `project_slug` is given, else every one.
#[tauri::command]
pub async fn automation_list(
  state: State<'_, IndexState>,
  project_slug: Option<String>,
) -> Result<Vec<AutomationRow>> {
  state.with(|c| {
    let project_id = match project_slug {
      Some(slug) => Some(projects::store::require(c, &slug)?.id),
      None => None,
    };
    match project_id {
      Some(id) => store::list(c, Some(&id)),
      None => store::list_all(c),
    }
  })
}

/// Creates an automation and returns it.
#[tauri::command]
pub async fn automation_create(
  app: AppHandle,
  state: State<'_, IndexState>,
  input: NewInput,
) -> Result<AutomationRow> {
  let data = crate::files::data_dir(&app)?;
  let row = state.with(|c| create(c, &data, &uuid::Uuid::new_v4().to_string(), input))?;
  let _ = app.emit(runner::CHANGED_EVENT, ());
  Ok(row)
}

/// Edits an automation and returns it.
#[tauri::command]
pub async fn automation_update(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
  patch: PatchInput,
) -> Result<AutomationRow> {
  let data = crate::files::data_dir(&app)?;
  let row = state.with(|c| update(c, &data, &id, patch))?;
  let _ = app.emit(runner::CHANGED_EVENT, ());
  Ok(row)
}

/// Deletes an automation and its run history (the chats it produced stay).
#[tauri::command]
pub async fn automation_delete(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
) -> Result<()> {
  state.with(|c| store::delete(c, &id))?;
  let _ = app.emit(runner::CHANGED_EVENT, ());
  Ok(())
}

/// Pauses an automation by the user's choice.
#[tauri::command]
pub async fn automation_pause(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
) -> Result<AutomationRow> {
  let row = state.with(|c| store::set_enabled(c, &id, false))?;
  let _ = app.emit(runner::CHANGED_EVENT, ());
  Ok(row)
}

/// Resumes a paused automation (see [`resume`]).
#[tauri::command]
pub async fn automation_resume(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
) -> Result<AutomationRow> {
  let data = crate::files::data_dir(&app)?;
  let row = state.with(|c| resume(c, &data, &id))?;
  let _ = app.emit(runner::CHANGED_EVENT, ());
  Ok(row)
}

/// Starts a run now and returns its `run_id` at once; the outcome arrives as
/// [`runner::RUN_EVENT`] and in the history. The run happens on a thread of its own because it
/// lasts as long as the agent works.
#[tauri::command]
pub async fn automation_run_now(
  app: AppHandle,
  state: State<'_, IndexState>,
  id: String,
) -> Result<String> {
  if state.with(|c| store::get(c, &id))?.is_none() {
    return Err(StoreError::new("not_found", "automation not found"));
  }
  let run_id = uuid::Uuid::new_v4().to_string();
  let (handle, started) = (app.clone(), run_id.clone());
  std::thread::spawn(move || {
    if let Err(err) = runner::execute_as(&handle, &id, "manual", &started) {
      log::error!("automation {id}: manual run failed to record: {}", err.message);
    }
  });
  Ok(run_id)
}

/// Run history of an automation, newest first.
#[tauri::command]
pub async fn automation_runs(
  state: State<'_, IndexState>,
  id: String,
  limit: Option<i64>,
) -> Result<Vec<RunRow>> {
  let limit = limit.unwrap_or(RUNS_LIMIT_MAX).clamp(1, RUNS_LIMIT_MAX);
  state.with(|c| store::list_runs(c, &id, limit))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::DEFAULT_PROFILE;

  /// In-memory index plus a throw-away data folder (agents live there).
  fn bench() -> (IndexState, std::path::PathBuf) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
      "aion-autocmd-{}-{}",
      std::process::id(),
      N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    (IndexState::open(&dir.join("index.db")), dir)
  }

  fn input() -> NewInput {
    NewInput {
      name: "Daily".into(),
      description: String::new(),
      cron_expression: "0 9 * * *".into(),
      timezone: "Europe/Rome".into(),
      profile_slug: DEFAULT_PROFILE.into(),
      prompt: "say hi".into(),
      session_mode: "new".into(),
      session_id: None,
      project_slug: None,
      permission_mode: "ask".into(),
      color: None,
    }
  }

  /// Scenario: create validates the agent, the enums, the cron and the timezone, and a valid
  /// input yields an active automation with a next run.
  #[test]
  fn create_validates_its_input() {
    let (index, dir) = bench();
    index
      .with(|c| {
        let ok = create(c, &dir, "a1", input())?;
        assert!(ok.enabled && ok.next_run_at.is_some());
        let code = |f: &dyn Fn(&mut NewInput)| {
          let mut i = input();
          f(&mut i);
          create(c, &dir, "x", i).unwrap_err().code
        };
        assert_eq!(code(&|i| i.profile_slug = "ghost".into()), "profile_missing");
        assert_eq!(code(&|i| i.session_mode = "sometimes".into()), "invalid_input");
        assert_eq!(code(&|i| i.permission_mode = "root".into()), "invalid_input");
        assert_eq!(code(&|i| i.cron_expression = "not cron".into()), "invalid_cron");
        assert_eq!(code(&|i| i.timezone = "Mars/Base".into()), "invalid_timezone");
        assert_eq!(code(&|i| i.name = " ".into()), "automation_name_required");
        assert_eq!(
          code(&|i| i.prompt = "x".repeat(store::PROMPT_MAX + 1)),
          "automation_prompt_too_long"
        );
        assert_eq!(code(&|i| i.project_slug = Some("nope".into())), "project_not_found");
        // A chat can only be reused by a `fixed` automation, and it must exist.
        assert_eq!(code(&|i| i.session_id = Some("c".into())), "invalid_input");
        assert_eq!(
          code(&|i| {
            i.session_mode = "fixed".into();
            i.session_id = Some("missing".into());
          }),
          "not_found"
        );
        Ok(())
      })
      .unwrap();
    let _ = std::fs::remove_dir_all(dir);
  }

  /// Scenario: the automation limit is enforced.
  #[test]
  fn the_number_of_automations_is_capped() {
    let (index, dir) = bench();
    index
      .with(|c| {
        for n in 0..store::MAX_AUTOMATIONS {
          create(c, &dir, &format!("a{n}"), input())?;
        }
        assert_eq!(create(c, &dir, "extra", input()).unwrap_err().code, "automation_limit_reached");
        Ok(())
      })
      .unwrap();
    let _ = std::fs::remove_dir_all(dir);
  }

  /// Scenario: a `fixed` automation may reuse an existing classic chat, but not a chat of a
  /// project (scope mismatch); update applies the same rules.
  #[test]
  fn a_reused_chat_must_share_the_scope() {
    let (index, dir) = bench();
    index
      .with(|c| {
        conversations::ensure(c, "chat1")?;
        let mut i = input();
        i.session_mode = "fixed".into();
        i.session_id = Some("chat1".into());
        let row = create(c, &dir, "a1", i)?;
        assert_eq!(row.session_id.as_deref(), Some("chat1"));

        // A chat inside a project is out of scope for a classic automation.
        let root = dir.join("proj");
        std::fs::create_dir_all(&root).unwrap();
        let project = projects::store::insert(c, "p1", "Proj", "", &root, None)?;
        projects::store::create_conversation(c, &project, "pchat", None)?;
        let err = update(
          c,
          &dir,
          "a1",
          PatchInput { session_id: Some("pchat".into()), ..Default::default() },
        )
        .unwrap_err();
        assert_eq!(err.code, "session_project_mismatch");
        let ok =
          update(c, &dir, "a1", PatchInput { name: Some("Renamed".into()), ..Default::default() })?;
        assert_eq!(ok.name, "Renamed");
        assert_eq!(update(c, &dir, "ghost", PatchInput::default()).unwrap_err().code, "not_found");
        Ok(())
      })
      .unwrap();
    let _ = std::fs::remove_dir_all(dir);
  }

  /// Scenario: resume is refused while the agent is gone, and works (recomputing the next run)
  /// once it is valid again; pausing clears the next run.
  #[test]
  fn resume_rechecks_the_agent() {
    let (index, dir) = bench();
    index
      .with(|c| {
        let row = create(c, &dir, "a1", input())?;
        // The agent disappears behind the automation's back.
        c.execute("UPDATE automations SET profile_slug = 'ghost' WHERE id = 'a1'", [])?;
        store::pause_for(c, store::PauseTarget::Profile("ghost"), "profile_missing")?;
        assert_eq!(resume(c, &dir, "a1").unwrap_err().code, "profile_missing");
        c.execute("UPDATE automations SET profile_slug = ?1 WHERE id = 'a1'", [DEFAULT_PROFILE])?;
        let back = resume(c, &dir, "a1")?;
        assert!(back.enabled && back.pause_reason.is_none() && back.next_run_at.is_some());
        assert!(back.next_run_at >= row.next_run_at);
        let paused = store::set_enabled(c, "a1", false)?;
        assert!(!paused.enabled && paused.next_run_at.is_none());
        Ok(())
      })
      .unwrap();
    let _ = std::fs::remove_dir_all(dir);
  }
}
