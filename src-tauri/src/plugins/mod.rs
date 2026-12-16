//! Plugins and skills: the Claude-format packages the user's agents can draw skills from.
//!
//! Role: persistent implementation of the UI port `plugins` (step 4 of the plugin plan), reached
//! through the `plugin_*` / `skill_*` Tauri commands, plus [`active_skills`], which `profiles.rs`
//! (step 3) calls to tell pi which skills the current agent may use. The unit is a *plugin*: a
//! folder in Claude's layout (`.claude-plugin/plugin.json`, `skills/<name>/SKILL.md`, `.mcp.json`).
//! This phase uses only the skills; MCP servers are read and listed but never started.
//!
//! ```text
//! manifest.rs  reads a plugin folder (manifest, skills, MCP servers, ignored parts)
//! skill.rs     SKILL.md frontmatter: parse, validate, write keeping unknown fields
//! store.rs     registry, listing, personal skills CRUD, uninstall, active skills
//! import.rs    two-step import (stage + preview, then install) with the safety checks
//! ```
//!
//! Wire format: every struct is serialized in `camelCase`. Errors are
//! [`StoreError`](crate::store::StoreError) with a stable `code` (`plugin_not_found`,
//! `plugin_invalid`, `plugin_reserved_id`, `plugin_too_large`, `plugin_unsafe_path`,
//! `plugin_unsafe_mcp`, `plugin_exists`, `skill_invalid`, `skill_exists`, `skill_not_found`,
//! `cancelled`, `invalid_id`) that the UI translates.
//!
//! Which agents use which plugin is stored in each agent's `agent.json` (`profiles.rs`), not here:
//! `plugin_import_install` only validates and echoes the chosen agents, and the caller applies them.

mod import;
mod manifest;
mod skill;
mod store;

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::store::{Result, StoreError};
pub use skill::SkillInput;
// Used by `profiles.rs` once agents carry their plugin selection (step 3).
#[allow(unused_imports)]
pub use store::{active_skills, default_selection};

/// Id of the plugin shipped with the app.
pub const AION_PLUGIN: &str = "aion";
/// Id of the pseudo plugin that holds the skills the user wrote or imported one by one.
pub const PERSONAL_PLUGIN: &str = "personal";

/// Where a plugin comes from.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
  Builtin,
  Personal,
  Import,
}

/// Name and description of a skill, as listed in the UI.
#[derive(Debug, Clone, Serialize)]
pub struct SkillSummary {
  pub name: String,
  pub description: String,
}

/// A plugin as the UI sees it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
  pub id: String,
  pub name: String,
  pub version: String,
  pub description: String,
  pub origin: Origin,
  pub skills: Vec<SkillSummary>,
  /// MCP servers the plugin declares (listed only: they are not started in this phase).
  pub mcp_servers: Vec<String>,
  /// Parts of the Claude format found in the folder that this app ignores.
  pub unsupported: Vec<String>,
  /// Why the plugin could not be read; the other fields are then empty.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub error: Option<String>,
}

/// Preview of an import waiting for confirmation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
  /// Handle to pass to `plugin_import_install` or `plugin_import_discard`.
  pub staging_id: String,
  pub plugin: PluginInfo,
  /// Stable codes: `single_skill`, `replaces:<id>`, `scripts`, `mcp_not_started`.
  pub warnings: Vec<String>,
}

/// Outcome of an install: the plugin now present, and the agents the user chose for it. Applying
/// the choice to `agent.json` is up to the caller (`profile_update`), which owns that file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
  pub plugin: PluginInfo,
  pub agents: Vec<String>,
}

/// What one agent chose for one plugin (an entry of `agent.json` → `plugins`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSelection {
  /// Missing means on: only the explicit "off" is stored as `false`.
  #[serde(default = "enabled_by_default")]
  pub enabled: bool,
  /// Skills switched off one by one; a skill added later by an update is therefore on.
  #[serde(default)]
  pub disabled_skills: Vec<String>,
}

fn enabled_by_default() -> bool {
  true
}

// Called by the agent steps (profiles / aion-plugins) that wire the per-agent choice; until they
// land in the shell nothing calls it, hence the allow.
#[allow(dead_code)]
/// A skill offered to the model: what the `aion-plugins` extension hands to pi.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSkill {
  /// `plugin:skill`, or the bare name for the user's own skills.
  pub name: String,
  pub description: String,
  /// Absolute path of the `SKILL.md` the model opens with `read`.
  pub file_path: String,
}

/// App data folder, or an `internal` error the UI can show.
fn data_dir(app: &AppHandle) -> Result<PathBuf> {
  app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))
}

/// Removes imports left pending by the previous run. Called once at startup (`lib.rs`).
pub fn cleanup_at_startup(data: &std::path::Path) {
  import::cleanup_staging(data);
}

/// Runs blocking disk work off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
  tauri::async_runtime::spawn_blocking(f)
    .await
    .map_err(|e| StoreError::new("internal", e.to_string()))?
}

/// All plugins, built-in first, with their skills.
#[tauri::command]
pub async fn plugin_list(app: AppHandle) -> Result<Vec<PluginInfo>> {
  let data = data_dir(&app)?;
  blocking(move || store::list(&data)).await
}

/// One plugin. Errors: `plugin_not_found`.
#[tauri::command]
pub async fn plugin_get(app: AppHandle, id: String) -> Result<PluginInfo> {
  let data = data_dir(&app)?;
  blocking(move || store::get(&data, &id)).await
}

/// Opens the native picker and stages the chosen source.
///
/// `kind` is `"folder"` to pick a folder; anything else (or nothing) picks a file (`.zip`,
/// `.skill` or `.md`). The dialog is opened here, in the shell, so the WebView never supplies a
/// path. Cancelling is the error `cancelled`.
#[tauri::command]
pub async fn plugin_import_inspect(app: AppHandle, kind: Option<String>) -> Result<Inspection> {
  let data = data_dir(&app)?;
  let handle = app.clone();
  let picked = blocking(move || {
    let dialog = handle.dialog().file();
    let chosen = if kind.as_deref() == Some("folder") {
      dialog.blocking_pick_folder()
    } else {
      dialog.add_filter("Plugin or skill", &["zip", "skill", "md"]).blocking_pick_file()
    };
    chosen
      .ok_or_else(|| StoreError::new("cancelled", "no file was chosen"))?
      .into_path()
      .map_err(|e| StoreError::new("plugin_invalid", e.to_string()))
  })
  .await?;
  blocking(move || import::inspect(&data, &picked)).await
}

/// Installs a staged import. Errors: `plugin_not_found` (expired), `invalid_id`.
#[tauri::command]
pub async fn plugin_import_install(
  app: AppHandle,
  staging_id: String,
  agents: Vec<String>,
) -> Result<InstallResult> {
  let data = data_dir(&app)?;
  blocking(move || import::install(&data, &staging_id, agents)).await
}

/// Discards a staged import.
#[tauri::command]
pub async fn plugin_import_discard(app: AppHandle, staging_id: String) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || import::discard(&data, &staging_id)).await
}

/// Removes an imported plugin. The built-in and personal plugins cannot be removed.
#[tauri::command]
pub async fn plugin_uninstall(app: AppHandle, id: String) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || store::uninstall(&data, &id)).await
}

/// A personal skill, for the editor. Errors: `skill_not_found`.
#[tauri::command]
pub async fn skill_get(app: AppHandle, name: String) -> Result<SkillInput> {
  let data = data_dir(&app)?;
  blocking(move || store::skill_get(&data, &name)).await
}

/// Creates a personal skill. Errors: `skill_invalid`, `skill_exists`.
#[tauri::command]
pub async fn skill_create(app: AppHandle, input: SkillInput) -> Result<SkillInput> {
  let data = data_dir(&app)?;
  blocking(move || store::skill_create(&data, &input)).await
}

/// Saves a personal skill (its name cannot change). Errors: `skill_invalid`, `skill_not_found`.
#[tauri::command]
pub async fn skill_update(app: AppHandle, input: SkillInput) -> Result<SkillInput> {
  let data = data_dir(&app)?;
  blocking(move || store::skill_update(&data, &input)).await
}

/// Deletes a personal skill. Errors: `skill_not_found`.
#[tauri::command]
pub async fn skill_delete(app: AppHandle, name: String) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || store::skill_delete(&data, &name)).await
}

/// Map of per-agent selections, as stored in `agent.json`.
#[allow(dead_code)]
pub type Selection = BTreeMap<String, PluginSelection>;
