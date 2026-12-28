//! Plugins and skills: the Claude-format packages the user's agents can draw skills from.
//!
//! Role: persistent implementation of the UI port `plugins` (step 4 of the plugin plan), reached
//! through the `plugin_*` / `skill_*` Tauri commands, plus [`InstalledSkills`], which
//! `profiles.rs` uses to tell pi which skills the current agent may use. The unit is a *plugin*: a
//! folder in Claude's layout (`.claude-plugin/plugin.json`, `skills/<name>/SKILL.md`, `.mcp.json`).
//! A plugin brings skills and MCP servers; the servers are started inside pi by the `aion-mcp`
//! extension, which asks the shell for them through `mcp_bridge.rs`.
//!
//! ```text
//! manifest.rs  reads a plugin folder (manifest, skills, MCP servers, ignored parts)
//! mcp.rs       MCP declarations (Claude format) and their conversion to pi's server config
//! launch.rs    the user's own command or address for a plugin's server
//! config.rs    values the user entered for a plugin's servers (secrets in the keychain)
//! skill.rs     SKILL.md frontmatter: parse, validate, write keeping unknown fields
//! store.rs     registry, listing, personal skills CRUD, uninstall, active skills and servers
//! import.rs    two-step import (stage + preview, then install) with the safety checks
//! download.rs  a plugin from GitHub at an exact commit, handed to the import (marketplace)
//! marketplace.rs  followed marketplaces, cached catalogs, install of a catalog entry
//! icons.rs     plugin icons for the catalog, downloaded and cached by the shell
//! ```
//!
//! Wire format: every struct is serialized in `camelCase`. Errors are
//! [`StoreError`](crate::store::StoreError) with a stable `code` (`plugin_not_found`,
//! `plugin_invalid`, `plugin_reserved_id`, `plugin_too_large`, `plugin_unsafe_path`,
//! `plugin_unsafe_mcp`, `plugin_builtin`, `config_unknown_field`, `config_invalid`, `keychain`, `launch_invalid`,
//! `launch_unknown_variable`, `skill_invalid`, `skill_name_invalid`,
//! `skill_description_required`, `skill_too_long`, `skill_exists`, `skill_not_found`, `invalid_id`,
//! `source_invalid`, `download_failed`, `download_too_large`, `marketplace_invalid`,
//! `marketplace_exists`, `marketplace_not_found`, `marketplace_builtin`, `source_unsupported`)
//! that the UI translates (`PluginErrorCode` in `ui/src/data/plugins.ts`: keep the two lists aligned).
//!
//! Which agents use which plugin is stored in each agent's `agent.json` (`profiles.rs`), not here:
//! the commands here call it to enable an import for the chosen agents and to clean up on uninstall.

pub(crate) mod config;
mod download;
mod excluded;
mod icons;
mod import;
mod launch;
pub(crate) mod manifest;
mod marketplace;
pub mod mcp;
mod skill;
pub mod store;

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::profiles::{self, ActiveSkill, PluginSelection, ServerRef, SkillSource};
use crate::secrets::{Chunked, MCP_OAUTH_SERVICE, PLUGIN_SECRETS_SERVICE, ServiceKeychain};
use crate::store::{IndexState, Result, StoreError, conversations};
use crate::{layout, plugins_builtin};
pub use skill::SkillInput;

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

/// What a stored "plugin" really is for the user.
///
/// Storage keeps one container (a folder under `plugins/`) for everything, so the personal skills and a
/// lone MCP server typed in by the user are folders too. The UI must not present them as plugins:
/// it files `Skills` under skills and `Server` under services, and only `Plugin` is a plugin. This
/// is derived from the folder on every listing (see `store::kind_of`): it is never saved, so no
/// `agent.json` or registry migration is involved.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
  /// A real plugin: the built-in one, or an import that brings a manifest, skills or several parts.
  Plugin,
  /// The `personal` container: skills the user wrote or imported one by one.
  Skills,
  /// A container that exists only to hold MCP servers added one by one (no manifest, no skills).
  Server,
}

/// Name, title and description of a skill, as listed in the UI.
#[derive(Debug, Clone, Serialize)]
pub struct SkillSummary {
  pub name: String,
  /// First `# ` heading of the instructions, or the name: the label the UI shows in the tree.
  pub title: String,
  pub description: String,
}

/// One skill's full content, as the reader of the plugins page shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillContent {
  pub name: String,
  pub title: String,
  pub description: String,
  /// Instructions (the file without its frontmatter), trailing whitespace trimmed.
  pub body: String,
  /// The whole `SKILL.md` as stored, for the "source" view.
  pub source: String,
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
  /// Whether this is a real plugin or a container for lone skills / a lone server (see [`Kind`]).
  pub kind: Kind,
  pub skills: Vec<SkillSummary>,
  /// MCP servers the plugin declares, with what they run or call and whether this app supports them.
  pub mcp_servers: Vec<mcp::ServerInfo>,
  /// Values the user has to provide for those servers (API keys, folders…).
  pub config_fields: Vec<mcp::ConfigField>,
  /// Parts of the Claude format found in the folder that this app ignores.
  pub unsupported: Vec<String>,
  /// The folder holds files that look like scripts (the model could run them): the UI notes it.
  pub has_scripts: bool,
  /// GitHub repository, commit and marketplace a downloaded plugin came from (see `store::Installed`).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub source: Option<store::PluginSource>,
  /// When the plugin's tools ask before running.
  pub permission: crate::permissions::PluginRule,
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
  /// Stable codes: `single_skill`, `replaces:<id>`, `scripts`, `mcp_local` (a server runs a program on
  /// this computer), `mcp_secrets_reset` (a replaced plugin's servers changed: saved secrets are deleted).
  pub warnings: Vec<String>,
}

/// Outcome of an install: the plugin now present, and the agents the user chose for it, which
/// [`plugin_import_install`] then enables through `profiles.rs` (the owner of `agent.json`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
  pub plugin: PluginInfo,
  pub agents: Vec<String>,
  /// Name of the skill when a lone skill was added to the personal ones: only that skill is then
  /// switched on for `agents`, not the whole collection.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub skill: Option<String>,
}

/// The skills of the plugins present on disk, as [`profiles`] needs them to activate an agent.
pub struct InstalledSkills;

impl SkillSource for InstalledSkills {
  fn active_skills(&self, data: &Path, selection: &PluginSelection) -> Result<Vec<ActiveSkill>> {
    Ok(store::active_skills(data, selection))
  }

  fn active_servers(&self, data: &Path, selection: &PluginSelection) -> Result<Vec<ServerRef>> {
    Ok(store::active_servers(data, selection))
  }
}

/// Keychain store of the values users enter for plugins' MCP servers.
pub fn secrets_store() -> Chunked<ServiceKeychain> {
  Chunked(ServiceKeychain(PLUGIN_SECRETS_SERVICE))
}

/// Keychain store of the OAuth tokens of MCP servers.
pub fn oauth_store() -> Chunked<ServiceKeychain> {
  Chunked(ServiceKeychain(MCP_OAUTH_SERVICE))
}

/// App data folder, or an `internal` error the UI can show.
fn data_dir(app: &AppHandle) -> Result<PathBuf> {
  app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))
}

/// Removes imports left pending by the previous run and refreshes the bundled `aion` plugin. Called
/// once at startup (`lib.rs`). A failed refresh is only logged: the app works without those skills.
pub fn prepare_at_startup(data: &Path) {
  import::cleanup_staging(data);
  if let Err(e) = plugins_builtin::write_builtin(&layout::plugins_root(data)) {
    log::error!("bundled plugin not written: {e}");
  }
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
/// path. `None` when the user closes the dialog without choosing.
#[tauri::command]
pub async fn plugin_import_inspect(
  app: AppHandle,
  kind: Option<String>,
) -> Result<Option<Inspection>> {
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
      .map(|path| path.into_path().map_err(|e| StoreError::new("plugin_invalid", e.to_string())))
      .transpose()
  })
  .await?;
  // Closing the dialog is a normal choice, not a failure: the UI then shows nothing.
  let Some(picked) = picked else { return Ok(None) };
  blocking(move || import::inspect(&data, &picked).map(Some)).await
}

/// Downloads the plugin at a pasted GitHub link and stages it; the UI then shows the usual
/// preview and calls `plugin_import_install` / `plugin_import_discard`.
///
/// `link` is `owner/repo`, a repository URL or a folder URL (`.../tree/<branch>/<folder>`); the
/// branch (or the default one) is turned into its current commit, which is what gets installed
/// and recorded. Errors: `source_invalid`, `download_failed`, `download_too_large`, plus those of
/// [`import::inspect`].
#[tauri::command]
pub async fn plugin_link_inspect(app: AppHandle, link: String) -> Result<Inspection> {
  let data = data_dir(&app)?;
  let client = download::client()?;
  let ep = download::Endpoints::github();
  let source = download::resolve_link(&client, &ep.api, &link).await?;
  download::inspect_github(data, &client, &ep.codeload, source, None, None).await
}

/// Downloads entry `name` of marketplace `marketplace` and stages it (preview as for any
/// import). See [`marketplace::inspect`]. Errors: `marketplace_not_found`, `plugin_not_found`,
/// `source_unsupported`, plus the download and import ones.
#[tauri::command]
pub async fn plugin_market_inspect(
  app: AppHandle,
  marketplace: String,
  name: String,
) -> Result<Inspection> {
  let data = data_dir(&app)?;
  let client = download::client()?;
  marketplace::inspect(&data, &client, &download::Endpoints::github(), &marketplace, &name).await
}

/// The followed marketplaces with their cached catalogs (no network): the "Discover" section
/// shows them at once, then asks for [`marketplace_refresh`] when one is missing or old.
#[tauri::command]
pub async fn marketplace_list(app: AppHandle) -> Result<Vec<marketplace::MarketView>> {
  let data = data_dir(&app)?;
  blocking(move || Ok(marketplace::list(&data))).await
}

/// Reads again the catalogs from GitHub (all, or only `id`). Never fails as a whole: each
/// marketplace carries its own `error` code and keeps its previous catalog.
#[tauri::command]
pub async fn marketplace_refresh(
  app: AppHandle,
  id: Option<String>,
) -> Result<Vec<marketplace::MarketView>> {
  let data = data_dir(&app)?;
  let client = download::client()?;
  Ok(marketplace::refresh(&data, &client, &download::Endpoints::github(), id.as_deref()).await)
}

/// Starts following the marketplace in GitHub repository `repo`. Errors: `marketplace_exists`,
/// `marketplace_invalid`, `source_invalid`, `download_failed`.
#[tauri::command]
pub async fn marketplace_add(app: AppHandle, repo: String) -> Result<marketplace::MarketView> {
  let data = data_dir(&app)?;
  let client = download::client()?;
  marketplace::add(&data, &client, &download::Endpoints::github(), &repo).await
}

/// Stops following marketplace `id` (installed plugins stay). Errors: `marketplace_builtin` for the
/// official marketplace, which is always followed.
#[tauri::command]
pub async fn marketplace_remove(app: AppHandle, id: String) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || marketplace::remove(&data, &id)).await
}

/// Icons of entries `names` of marketplace `marketplace`, as `name → data: URL` (entries without
/// one are left out). Downloads only what is not cached; see `icons.rs`.
#[tauri::command]
pub async fn marketplace_icons(
  app: AppHandle,
  marketplace: String,
  names: Vec<String>,
) -> Result<std::collections::BTreeMap<String, String>> {
  let data = data_dir(&app)?;
  let Some(catalog) = marketplace::cached(&data, &marketplace) else {
    return Ok(Default::default());
  };
  let client = icons::client()?;
  Ok(icons::for_entries(&data, &client, &catalog, &names).await)
}

/// Icons of the imported plugins that no catalog knows (a typed server, a GitHub link), as
/// `plugin id → data: URL`. Contacts only GitHub and the sites of servers the user installed.
#[tauri::command]
pub async fn plugin_icons(app: AppHandle) -> Result<std::collections::BTreeMap<String, String>> {
  let data = data_dir(&app)?;
  let folder = data.clone();
  let jobs = blocking(move || {
    let plugins = store::list(&folder)?;
    let own = plugins.iter().filter(|p| {
      matches!(p.origin, Origin::Import)
        && p.source.as_ref().is_none_or(|s| s.marketplace.is_none())
    });
    Ok(
      own
        .map(|p| {
          let urls: Vec<&str> = p.mcp_servers.iter().map(|s| s.target.as_str()).collect();
          let repo = p.source.as_ref().map(|s| s.repo.as_str());
          (p.id.clone(), icons::installed_candidates(repo, &urls))
        })
        .collect::<Vec<_>>(),
    )
  })
  .await?;
  Ok(icons::resolve(&data, &icons::client()?, jobs).await)
}

/// Stages one MCP server given by the user as a plugin with only an `.mcp.json`; the UI then
/// shows the usual preview and calls `plugin_import_install` / `plugin_import_discard`.
/// See [`import::inspect_mcp`] for the accepted `config` shapes.
#[tauri::command]
pub async fn plugin_import_mcp(app: AppHandle, name: String, config: String) -> Result<Inspection> {
  let data = data_dir(&app)?;
  blocking(move || import::inspect_mcp(&data, &name, &config)).await
}

/// Installs a staged import and switches it on for `agents` (slugs). Errors: `plugin_not_found`
/// (expired), `invalid_id`.
#[tauri::command]
pub async fn plugin_import_install(
  app: AppHandle,
  state: State<'_, IndexState>,
  staging_id: String,
  agents: Vec<String>,
) -> Result<InstallResult> {
  let data = data_dir(&app)?;
  // The index is only used as a clock, like in the `profile_*` commands.
  let now = state.with(conversations::now)?;
  blocking(move || {
    let done = import::install(&data, &staging_id, agents, &secrets_store(), &oauth_store())?;
    match &done.skill {
      // A lone skill joins the user's own: it goes to the chosen agents only, and brings none of the
      // other personal skills along.
      Some(skill) => {
        let all: Vec<String> = done.plugin.skills.iter().map(|s| s.name.clone()).collect();
        profiles::assign_skill(&data, &done.agents, &done.plugin.id, skill, &all, &now)?;
      }
      None => profiles::enable_plugin(&data, &done.agents, &done.plugin.id, &now)?,
    }
    Ok(done)
  })
  .await
}

/// Discards a staged import.
#[tauri::command]
pub async fn plugin_import_discard(app: AppHandle, staging_id: String) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || import::discard(&data, &staging_id)).await
}

/// Removes an imported plugin and the agents' references to it. The built-in and personal
/// plugins cannot be removed.
#[tauri::command]
pub async fn plugin_uninstall(app: AppHandle, id: String) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || store::uninstall(&data, &secrets_store(), &oauth_store(), &id)).await
}

/// The fields a plugin asks the user to fill in, read from the installed files. The built-in and
/// personal plugins have none. Errors: `plugin_not_found`, `invalid_id`.
fn plugin_fields(data: &Path, id: &str) -> Result<Vec<mcp::ConfigField>> {
  let root = layout::plugin_dir(data, id)?;
  if !root.is_dir() {
    return Ok(Vec::new());
  }
  Ok(manifest::load(&root)?.config_fields)
}

/// What is saved for the plugin's fields, for the configuration form. A secret is reported only
/// as "set" (see [`config::FieldView`]): its value never leaves the keychain towards the WebView.
/// Errors: `invalid_id`, `plugin_not_found`.
#[tauri::command]
pub async fn plugin_config_get(
  app: AppHandle,
  id: String,
) -> Result<std::collections::BTreeMap<String, config::FieldView>> {
  let data = data_dir(&app)?;
  blocking(move || config::view(&data, &id, &plugin_fields(&data, &id)?)).await
}

/// Saves the values typed in the configuration form: normal ones in a file, secrets in the
/// keychain. `None` clears a field, a missing key leaves it as it is. Side effects: servers use
/// the new values from the next message (they are restarted when the chat changes or the agent
/// is activated again). Errors: `config_unknown_field`, `config_invalid`, `keychain`, and for a
/// connector `connector_command_invalid`, `connector_scopes_invalid`.
#[tauri::command]
pub async fn plugin_config_set(
  app: AppHandle,
  id: String,
  values: std::collections::BTreeMap<String, Option<String>>,
) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || {
    crate::connectors::check_settings(&id, &values)?;
    config::set(&data, &secrets_store(), &id, &plugin_fields(&data, &id)?, &values)
  })
  .await
}

/// Changes what server `server` of plugin `id` runs or calls, or goes back to the plugin's own
/// (`text` null). The plugin's files are not touched; counts from the next message. See
/// [`launch::set`] for the checks. Errors: `plugin_not_found`, `plugin_builtin`, `server_not_found`,
/// `launch_invalid`, `launch_unknown_variable`.
#[tauri::command]
pub async fn plugin_launch_set(
  app: AppHandle,
  id: String,
  server: String,
  text: Option<String>,
) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || {
    store::get(&data, &id)?;
    let loaded = manifest::load(&layout::plugin_dir(&data, &id)?)?;
    launch::set(&data, &id, &loaded.mcp_servers, &loaded.config_fields, &server, text.as_deref())
  })
  .await
}

/// Chooses when the tools of plugin `id` ask before running, for every chat and agent. Counts from
/// the next tool call. Errors: `invalid_id`, `plugin_not_found`, `plugin_builtin`.
#[tauri::command]
pub async fn plugin_permission_set(
  app: AppHandle,
  id: String,
  rule: crate::permissions::PluginRule,
) -> Result<()> {
  let data = data_dir(&app)?;
  blocking(move || {
    store::get(&data, &id)?;
    config::set_rule(&data, &id, rule)
  })
  .await
}

/// One skill of any plugin, read-only, for the plugins page reader. Both arguments are validated
/// (never used as a path), see [`store::plugin_skill_get`]. Errors: `invalid_id`,
/// `skill_name_invalid`, `plugin_not_found`, `skill_not_found`.
#[tauri::command]
pub async fn plugin_skill_get(
  app: AppHandle,
  plugin_id: String,
  name: String,
) -> Result<SkillContent> {
  let data = data_dir(&app)?;
  blocking(move || store::plugin_skill_get(&data, &plugin_id, &name)).await
}

/// One skill of a staged import (a plugin previewed but not installed yet), read-only, so the
/// catalog can show a skill before the user installs it. See [`import::staged_skill_get`].
/// Errors: `skill_name_invalid`, `invalid_id`, `plugin_not_found`, `skill_not_found`.
#[tauri::command]
pub async fn plugin_staged_skill_get(
  app: AppHandle,
  staging_id: String,
  name: String,
) -> Result<SkillContent> {
  let data = data_dir(&app)?;
  blocking(move || import::staged_skill_get(&data, &staging_id, &name)).await
}

/// A personal skill, for the editor. Errors: `skill_not_found`.
#[tauri::command]
pub async fn skill_get(app: AppHandle, name: String) -> Result<SkillInput> {
  let data = data_dir(&app)?;
  blocking(move || store::skill_get(&data, &name)).await
}

/// Creates a personal skill. Errors: `skill_name_invalid`, `skill_description_required`,
/// `skill_too_long`, `skill_exists`.
#[tauri::command]
pub async fn skill_create(app: AppHandle, input: SkillInput) -> Result<SkillInput> {
  let data = data_dir(&app)?;
  blocking(move || store::skill_create(&data, &input)).await
}

/// Saves a personal skill (its name cannot change). Errors: as `skill_create`, but
/// `skill_not_found` instead of `skill_exists`.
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
