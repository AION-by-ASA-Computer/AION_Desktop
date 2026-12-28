//! Tauri commands of the projects, one per method of the UI port `ui/src/data/projects.ts`.
//!
//! Role: glue between the WebView and [`super::store`] (the `index.db` half) and [`super::disk`]
//! (the folder half). Every command returns `Result<_, StoreError>`, received by the UI as
//! `{ code, message }`. Projects are addressed by slug, like the routes `/projects/<slug>`.
//!
//! Security: the WebView never hands the shell a folder path. A folder is chosen in the native
//! dialog opened by [`project_pick_folder`], which keeps the path in [`PickState`] and returns an
//! opaque `pick_id`; `project_create` / `project_relink` take that id. So a compromised WebView
//! cannot make an arbitrary folder (say `~/.ssh`) the agent's writable working folder.
//! Paths inside a project come from the WebView as relative paths and go through
//! [`disk::validate_relative`].

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use super::active::{folder_missing, scan_project};
use super::disk::{self, Scan};
use super::extraction::{ExtractEnv, ExtractQueue};
use super::store::{self, Activity, ProjectRow};
use crate::files::{data_dir, header, percent_decode};
use crate::store::commands::remove_artifacts;
use crate::store::{IndexState, Result, StoreError, conversations, folders};

/// Characters of the instructions shown on a project card (AION's `soul_excerpt`).
const SOUL_EXCERPT_CHARS: usize = 220;

/// Folders chosen in the native dialog and not used yet, by `pick_id` (Tauri state).
#[derive(Default)]
pub struct PickState(Mutex<HashMap<String, PathBuf>>);

impl PickState {
  /// Takes (and forgets) the folder of `pick_id`: one pick serves one create or relink.
  fn take(&self, pick_id: &str) -> Result<PathBuf> {
    self
      .0
      .lock()
      .map_err(|_| StoreError::new("internal", "pick state poisoned"))?
      .remove(pick_id)
      .ok_or_else(|| StoreError::new("invalid_input", "unknown folder choice"))
  }
}

/// A project as the UI sees it: the vendor `Project` type (`lib/api/projects.ts`) without the
/// members and roles, plus the folder (`root_path`) and whether it is missing on disk.
#[derive(Debug, Serialize)]
pub struct ProjectView {
  pub id: String,
  pub slug: String,
  pub name: String,
  pub description: String,
  pub root_path: String,
  /// The folder no longer exists (moved or renamed in Finder): the page offers "Relink".
  pub missing: bool,
  pub has_soul: bool,
  pub soul_excerpt: Option<String>,
  pub documents_count: usize,
  pub chats_count: i64,
  pub created_at: String,
  pub updated_at: String,
  pub last_activity_at: String,
  /// Colour id picked by the user; `None` = the UI derives one from the slug.
  pub color: Option<String>,
}

/// Builds the view of `row`: reads the instructions and counts the documents (a scan that never
/// queues an extraction, so listing projects starts no Python process).
fn view(row: ProjectRow, activity: Activity, queue: &ExtractQueue) -> ProjectView {
  let root = row.root();
  let missing = !root.is_dir();
  let soul = if missing { String::new() } else { disk::read_soul(&root).unwrap_or_default() };
  let documents_count = if missing {
    0
  } else {
    disk::scan(&root, &|p| queue.is_busy(p)).map(|s| s.files.len()).unwrap_or(0)
  };
  ProjectView {
    missing,
    has_soul: !soul.trim().is_empty(),
    soul_excerpt: disk::soul_excerpt(&soul, SOUL_EXCERPT_CHARS),
    documents_count,
    chats_count: activity.chats_count,
    last_activity_at: activity.last_activity_at,
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    root_path: row.root_path,
    created_at: row.created_at,
    updated_at: row.updated_at,
    color: row.color,
  }
}

/// View of the project `slug` (with its activity, as in the list).
fn view_of(index: &IndexState, queue: &ExtractQueue, slug: &str) -> Result<ProjectView> {
  let (row, activity) = index.with(|c| {
    store::list(c)?
      .into_iter()
      .find(|(p, _)| p.slug == slug)
      .ok_or_else(|| StoreError::new("project_not_found", "unknown project"))
  })?;
  Ok(view(row, activity, queue))
}

/// Lets the WebView preview the files of the project folder through the asset protocol
/// (`convertFileSrc`), like the chat folders. The static scope in `tauri.conf.json` covers only the
/// app data; project folders are added at runtime, one by one, so the WebView never gets more than
/// the folders the user made projects. The `.aion/` metadata is forbidden (a forbid wins over an
/// allow in Tauri scopes): the UI has no reason to load it as an asset. Called at startup and on
/// create / relink.
pub fn allow_preview(app: &AppHandle, root: &Path) {
  let scope = app.asset_protocol_scope();
  if let Err(e) = scope.allow_directory(root, true) {
    log::warn!("project folder not added to the preview scope: {e}");
  }
  if let Err(e) = scope.forbid_directory(root.join(super::disk::META_DIR), true) {
    log::warn!("project metadata not excluded from the preview scope: {e}");
  }
}

/// Startup step (`lib.rs`): every existing project folder joins the preview scope.
pub fn allow_previews_at_startup(app: &AppHandle) {
  let rows = app.state::<IndexState>().with(store::list).unwrap_or_default();
  for (row, _) in rows {
    if row.root().is_dir() {
      allow_preview(app, &row.root());
    }
  }
}

/// Canonical home and app data folders, the two places a project folder must stay clear of.
fn forbidden_places(app: &AppHandle) -> Result<(PathBuf, PathBuf)> {
  let internal = |e: tauri::Error| StoreError::new("internal", e.to_string());
  let home = crate::permissions::paths::canonical(&app.path().home_dir().map_err(internal)?).path;
  let data = crate::permissions::paths::canonical(&data_dir(app)?).path;
  Ok((home, data))
}

/// Refuses `root` when another project uses it (or a folder around or inside it), or when its
/// `.aion/project.json` belongs to another project that still exists (a copy of a project folder).
/// `except` is the project being relinked. Error `project_folder_in_use`.
fn ensure_free(conn: &rusqlite::Connection, root: &Path, except: Option<&str>) -> Result<()> {
  let in_use =
    || StoreError::new("project_folder_in_use", "this folder belongs to another project");
  if store::overlapping(conn, root, except)?.is_some() {
    return Err(in_use());
  }
  if let Some(id) = disk::read_project_id(root)
    && Some(id.as_str()) != except
    && store::by_id(conn, &id)?.is_some()
  {
    return Err(in_use());
  }
  Ok(())
}

/// Every project, most recently used first (projects page and sidebar).
#[tauri::command]
pub async fn project_list(
  index: State<'_, IndexState>,
  queue: State<'_, ExtractQueue>,
) -> Result<Vec<ProjectView>> {
  let rows = index.with(store::list)?;
  Ok(rows.into_iter().map(|(row, activity)| view(row, activity, &queue)).collect())
}

/// One project, for its page. Records the opening (the project moves up in the sidebar).
#[tauri::command]
pub async fn project_get(
  index: State<'_, IndexState>,
  queue: State<'_, ExtractQueue>,
  slug: String,
) -> Result<ProjectView> {
  index.with(|c| store::touch_opened(c, &store::require(c, &slug)?.id))?;
  view_of(&index, &queue, &slug)
}

/// Folder a new project called `name` would get without a choice, shown in the "New project"
/// dialog: `~/Documents/AION/<name>` (or `<name> (2)` when taken). Nothing is created.
#[tauri::command]
pub async fn project_default_location(app: AppHandle, name: String) -> Result<String> {
  let documents =
    app.path().document_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
  Ok(disk::default_root(&documents, &name).to_string_lossy().into_owned())
}

/// Opens the native folder dialog. Returns `{ pick_id, path }` (the path only to show it), or
/// `null` when the user cancels. The id is then passed to `project_create` / `project_relink`.
#[tauri::command]
pub async fn project_pick_folder(
  app: AppHandle,
  picks: State<'_, PickState>,
) -> Result<Option<Value>> {
  // The dialog blocks until the user answers: run it on a blocking thread, never on the executor.
  let dialog = app.clone();
  let picked =
    tauri::async_runtime::spawn_blocking(move || dialog.dialog().file().blocking_pick_folder())
      .await
      .map_err(|e| StoreError::new("internal", e.to_string()))?;
  let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
    return Ok(None);
  };
  let pick_id = uuid::Uuid::new_v4().to_string();
  picks
    .0
    .lock()
    .map_err(|_| StoreError::new("internal", "pick state poisoned"))?
    .insert(pick_id.clone(), path.clone());
  Ok(Some(json!({ "pick_id": pick_id, "path": path.to_string_lossy() })))
}

/// Creates a project in the folder chosen with `pick_id` (used as is: an existing folder with the
/// user's files becomes the project) or, without it, in a new `~/Documents/AION/<name>` folder.
///
/// A folder that already carries `.aion/project.json` of a project no longer in the index (a
/// project folder from another computer, or one whose project was removed from the index by a
/// reset) keeps its id, so its instructions and extracted texts are reused.
/// Errors: `project_name_required` / `_too_long`, `project_description_too_long`,
/// `project_folder_missing`, `project_folder_not_allowed`, `project_folder_in_use`.
// Half of the arguments are state injected by Tauri; the others are the flat fields the UI sends.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn project_create(
  app: AppHandle,
  index: State<'_, IndexState>,
  queue: State<'_, ExtractQueue>,
  picks: State<'_, PickState>,
  name: String,
  description: Option<String>,
  pick_id: Option<String>,
  color: Option<String>,
) -> Result<ProjectView> {
  let name = store::clean_name(&name)?;
  let description = store::clean_description(description.as_deref().unwrap_or(""))?;
  let color = color.as_deref().map(crate::profiles::clean_color).transpose()?;
  // Resolve the folder: the user's choice, or a fresh default folder created now.
  let chosen = match pick_id.as_deref() {
    Some(id) => picks.take(id)?,
    None => {
      let documents =
        app.path().document_dir().map_err(|e| StoreError::new("internal", e.to_string()))?;
      let root = disk::default_root(&documents, &name);
      std::fs::create_dir_all(&root)?;
      root
    }
  };
  let (home, data) = forbidden_places(&app)?;
  let root = disk::validate_root(&chosen, &home, &data)?;
  let row = index.with(|c| {
    ensure_free(c, &root, None)?;
    let id = disk::read_project_id(&root).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    // The id goes on disk first: a folder marked but not indexed is harmless (the next create
    // adopts it), an indexed project whose folder has no id could not be recognized after a move.
    disk::write_project_id(&root, &id)?;
    store::insert(c, &id, &name, &description, &root, color.as_deref())
  })?;
  allow_preview(&app, &root);
  view_of(&index, &queue, &row.slug)
}

/// Renames, re-describes and/or recolours a project. The folder keeps its name (see `store::update`).
#[tauri::command]
pub async fn project_update(
  index: State<'_, IndexState>,
  queue: State<'_, ExtractQueue>,
  slug: String,
  name: Option<String>,
  description: Option<String>,
  color: Option<String>,
) -> Result<ProjectView> {
  let name = name.as_deref().map(store::clean_name).transpose()?;
  let description = description.as_deref().map(store::clean_description).transpose()?;
  let color = color.as_deref().map(crate::profiles::clean_color).transpose()?;
  index.with(|c| {
    let row = store::require(c, &slug)?;
    store::update(c, &row.id, name.as_deref(), description.as_deref(), color.as_deref())
  })?;
  view_of(&index, &queue, &slug)
}

/// Points the project at the folder chosen with `pick_id`, after the user moved or renamed it in
/// Finder. The chats keep working: their working folder is resolved from the index at each turn.
/// Same folder errors as `project_create`.
#[tauri::command]
pub async fn project_relink(
  app: AppHandle,
  index: State<'_, IndexState>,
  queue: State<'_, ExtractQueue>,
  picks: State<'_, PickState>,
  slug: String,
  pick_id: String,
) -> Result<ProjectView> {
  let chosen = picks.take(&pick_id)?;
  let (home, data) = forbidden_places(&app)?;
  let root = disk::validate_root(&chosen, &home, &data)?;
  index.with(|c| {
    let row = store::require(c, &slug)?;
    ensure_free(c, &root, Some(&row.id))?;
    disk::write_project_id(&root, &row.id)?;
    store::set_root(c, &row.id, &root)
  })?;
  allow_preview(&app, &root);
  view_of(&index, &queue, &slug)
}

/// Deletes a project: its chats (with their session files), its chat folders, its row and the
/// `.aion/` folder (instructions and extracted texts). The user's files in the project folder are
/// NEVER deleted: the UI says so in the confirmation.
#[tauri::command]
pub async fn project_delete(
  app: AppHandle,
  index: State<'_, IndexState>,
  slug: String,
) -> Result<()> {
  let (row, outcome) = index.with(|c| {
    let row = store::require(c, &slug)?;
    let outcome = store::delete(c, &row.id)?;
    Ok((row, outcome))
  })?;
  // The index is consistent already: disk failures only leave garbage, so they are logged.
  if let Ok(data) = data_dir(&app) {
    remove_artifacts(&data, &outcome);
  }
  if row.root().is_dir()
    && let Err(e) = disk::remove_meta(&row.root())
  {
    log::warn!("project metadata not removed: {}", e.message);
  }
  Ok(())
}

/// The project instructions: `{ content, max_chars }` like AION's `getSoul`.
#[tauri::command]
pub async fn project_soul_get(index: State<'_, IndexState>, slug: String) -> Result<Value> {
  let root = existing_root(&index, &slug)?;
  Ok(json!({ "content": disk::read_soul(&root)?, "max_chars": disk::SOUL_MAX_CHARS }))
}

/// Saves the instructions (empty text removes them). Error `project_soul_too_long`.
#[tauri::command]
pub async fn project_soul_put(
  index: State<'_, IndexState>,
  slug: String,
  content: String,
) -> Result<Value> {
  let root = existing_root(&index, &slug)?;
  let stored = disk::write_soul(&root, &content)?;
  Ok(json!({ "content": stored, "max_chars": disk::SOUL_MAX_CHARS }))
}

/// Folder of project `slug`, or `project_folder_missing` when it is gone.
fn existing_root(index: &IndexState, slug: &str) -> Result<PathBuf> {
  let root = index.with(|c| store::require(c, slug))?.root();
  if root.is_dir() { Ok(root) } else { Err(folder_missing()) }
}

/// Reads the project folder now (the "Documents" tab calls it on open and while extractions run)
/// and queues the PDFs whose text is missing or stale.
#[tauri::command]
pub async fn project_scan(
  app: AppHandle,
  index: State<'_, IndexState>,
  queue: State<'_, ExtractQueue>,
  slug: String,
) -> Result<Scan> {
  let row = index.with(|c| store::require(c, &slug))?;
  let env = ExtractEnv::from_app(&app);
  scan_project(&row, &queue, env.as_ref())
}

/// Copies one file into the project folder ("Add files" and drag and drop). Body = raw bytes.
/// Headers: `x-project-slug`, `x-file-name` (percent-encoded), optional `x-project-dir` (a
/// sub-folder relative to the project folder, which must exist). Returns `{ path }`, the relative
/// path written (`name (2).ext` when the name is taken: nothing is overwritten).
#[tauri::command]
pub async fn project_files_upload(
  index: State<'_, IndexState>,
  request: Request<'_>,
) -> Result<Value> {
  let InvokeBody::Raw(bytes) = request.body() else {
    return Err(StoreError::new("invalid_input", "upload body must be raw bytes"));
  };
  let root = existing_root(&index, &header(&request, "x-project-slug"))?;
  let name = percent_decode(&header(&request, "x-file-name"));
  let dir = percent_decode(&header(&request, "x-project-dir"));
  let target = if dir.is_empty() { root } else { root.join(disk::validate_relative(&dir)?) };
  if !target.is_dir() {
    return Err(StoreError::new("invalid_input", "the destination folder does not exist"));
  }
  let written = disk::add_file(&target, &name, bytes)?;
  let path = if dir.is_empty() { written } else { format!("{dir}/{written}") };
  Ok(json!({ "path": path }))
}

/// "Open folder" / "Show in Finder": without `path` opens the project folder in the file manager;
/// with a relative `path` selects that file in its folder.
#[tauri::command]
pub async fn project_reveal(
  app: AppHandle,
  index: State<'_, IndexState>,
  slug: String,
  path: Option<String>,
) -> Result<()> {
  let root = existing_root(&index, &slug)?;
  let opener = app.opener();
  let result = match path.as_deref().filter(|p| !p.is_empty()) {
    Some(rel) => opener.reveal_item_in_dir(root.join(disk::validate_relative(rel)?)),
    None => opener.open_path(root.to_string_lossy(), None::<&str>),
  };
  result.map_err(|e| StoreError::new("internal", e.to_string()))
}

/// Chats of the project (with messages, newest first), optionally of one of its chat folders.
#[tauri::command]
pub async fn project_conversations(
  index: State<'_, IndexState>,
  slug: String,
  folder_id: Option<String>,
) -> Result<Vec<Value>> {
  index.with(|c| {
    let row = store::require(c, &slug)?;
    store::conversations(c, &row.id, folder_id.as_deref())
  })
}

/// Opens chat `id` (chosen by the client) in the project; idempotent. Returns the chat summary.
/// Error `conversation_not_in_project` for a chat that already lives elsewhere.
#[tauri::command]
pub async fn project_conv_create(
  index: State<'_, IndexState>,
  slug: String,
  id: String,
  profile: Option<String>,
) -> Result<Value> {
  index.with(|c| {
    let row = store::require(c, &slug)?;
    store::create_conversation(c, &row, &id, profile.as_deref())?;
    conversations::get(c, &id)?.ok_or_else(|| StoreError::new("internal", "chat vanished"))
  })
}

/// Chat folders of the project. Renaming, deleting and moving chats use the classic folder
/// commands, which keep each folder in its own scope (`store::folders`).
#[tauri::command]
pub async fn project_folder_list(index: State<'_, IndexState>, slug: String) -> Result<Vec<Value>> {
  index.with(|c| folders::list_in(c, Some(&store::require(c, &slug)?.id)))
}

/// Creates a chat folder inside the project.
#[tauri::command]
pub async fn project_folder_create(
  index: State<'_, IndexState>,
  slug: String,
  name: String,
) -> Result<Value> {
  index.with(|c| folders::create_in(c, &name, Some(&store::require(c, &slug)?.id)))
}
