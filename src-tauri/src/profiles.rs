//! Agent profiles: the agents the user creates in the "Agents" section.
//!
//! Role: persistent implementation of the UI port `profiles` (`ui/src/data/profiles.ts`), reached
//! through the `profile_*` Tauri commands, plus [`profile_activate`], which hands the instructions
//! of a chat's agent to pi right before each prompt. The UI calls them "agents"; code and database
//! keep AION's name, "profiles" (`conversations.profile_slug`).
//!
//! ```text
//! <data>/agents/<slug>/
//!   agent.json    name, description, timestamps (room for skills and MCP servers later)
//!   SOUL.md       the agent's instructions (its prompt), same file name as in AION Agents
//! ```
//!
//! Plain files rather than rows of `index.db`: an agent will also own files (skills, MCP config),
//! and a folder per agent is the layout described in `docs/architettura.md` ("Profili").
//!
//! The built-in agent ([`DEFAULT_PROFILE`]) always exists, even without a folder: its defaults are in
//! code and the folder appears at the first edit. It can be edited but not deleted, because every chat
//! whose agent no longer exists falls back to it.
//!
//! Every function takes the app data folder (and the current time when it writes), so the tests run
//! without Tauri. Slugs come from the WebView or the database: [`layout::agent_dir`] validates them.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, State};

use crate::lane::Lane;
use crate::layout;
use crate::pi::PiState;
use crate::store::{DEFAULT_PROFILE, IndexState, Result, StoreError, conversations, sessions};

/// File with the agent's card. Its presence is what makes a folder an agent.
const META_FILE: &str = "agent.json";
/// File with the agent's instructions.
const INSTRUCTIONS_FILE: &str = "SOUL.md";
/// Format version written to `agent.json`, for future incompatible changes.
const META_VERSION: u32 = 1;

/// Name and description of the built-in agent until the user edits it.
const BUILTIN_NAME: &str = "AION";
const BUILTIN_DESCRIPTION: &str = "AION Desktop";

// Limits of AION Agents, so an agent can move between the two products. Counted in characters.
// Mirrored by `AGENT_LIMITS` in `ui/src/data/profiles.ts`.
pub(crate) const NAME_MAX: usize = 128;
pub(crate) const DESCRIPTION_MAX: usize = 1_000;
pub(crate) const INSTRUCTIONS_MAX: usize = 20_000;

/// How much of the name goes into the slug: with the random suffix it stays well under the 64
/// characters `is_safe_id` allows.
const SLUG_NAME_MAX: usize = 40;

/// Id of the plugin shipped with the app; the only one an agent uses until the user chooses otherwise.
pub const BUILTIN_PLUGIN: &str = "aion";

/// What one agent decided about one plugin.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginChoice {
  /// Master switch of the plugin for this agent.
  pub enabled: bool,
  /// Skills switched off one by one. Storing the "off" ones (not the "on" ones) means a skill added
  /// by a plugin update is active right away, as the user would expect from an enabled plugin.
  #[serde(default)]
  pub disabled_skills: Vec<String>,
  /// MCP servers of the plugin switched off one by one (same "store the off ones" logic as skills).
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub disabled_servers: Vec<String>,
  /// Tools of the plugin's servers this agent may call without asking again (the user chose
  /// "always"), as `<server>/<tool>` with the server's name in the plugin's `.mcp.json`.
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub allowed_tools: Vec<String>,
}

impl PluginChoice {
  /// A choice with the plugin switched `enabled` and nothing else customised.
  pub fn new(enabled: bool) -> Self {
    PluginChoice {
      enabled,
      disabled_skills: Vec::new(),
      disabled_servers: Vec::new(),
      allowed_tools: Vec::new(),
    }
  }
}

/// The plugins of an agent, by plugin id.
pub type PluginSelection = BTreeMap<String, PluginChoice>;

/// Selection of an agent that never chose: only the built-in plugin, with all its skills.
pub fn default_plugins() -> PluginSelection {
  PluginSelection::from([(BUILTIN_PLUGIN.to_string(), PluginChoice::new(true))])
}

/// One skill handed to pi: what the model sees in the prompt, plus where to read the full text.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSkill {
  /// Name shown to the model (`<plugin>:<skill>`, bare for personal skills).
  pub name: String,
  pub description: String,
  /// Absolute path of the `SKILL.md` the model opens with `read`.
  pub file_path: String,
}

/// An MCP server an agent may use, by reference: which plugin declares it and under what name.
///
/// Only references go into `active-plugins.json`; the config (command, URL) and the secrets are
/// resolved by the shell when pi asks for them (`mcp_bridge.rs`), so no secret ever touches that file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRef {
  /// Plugin id.
  pub plugin: String,
  /// Server name in the plugin's `.mcp.json`.
  pub server: String,
}

/// Where the skills of an agent come from.
///
/// Implemented by [`InstalledSkills`](crate::plugins::InstalledSkills), which knows what is installed.
/// Kept behind a trait so the tests can use a fake instead of plugin folders on disk.
pub trait SkillSource {
  /// Skills that are enabled by `selection` among the installed plugins. Unknown plugins and
  /// damaged ones are skipped, not errors: a broken plugin must not block the chat.
  fn active_skills(&self, data: &Path, selection: &PluginSelection) -> Result<Vec<ActiveSkill>>;

  /// MCP servers that are enabled by `selection`, by reference. The default is "none", which is what
  /// a skill-only fake in a test wants.
  fn active_servers(&self, _data: &Path, _selection: &PluginSelection) -> Result<Vec<ServerRef>> {
    Ok(Vec::new())
  }
}

/// Colours an agent can wear, as short ids. The UI maps each id to a tuned shade; the file never holds CSS.
/// Mirrored by `AGENT_COLORS` in `ui/src/data/profiles.ts`.
pub const COLORS: [&str; 9] =
  ["red", "orange", "ochre", "green", "teal", "blue", "violet", "plum", "graphite"];

/// Checks a colour picked for a project or an automation, which wear the same [`COLORS`] as the agents.
/// Called by `projects::store` and `automations::store`. Error `invalid_input` for an unknown id.
pub fn clean_color(raw: &str) -> Result<String> {
  if COLORS.contains(&raw) {
    Ok(raw.to_string())
  } else {
    Err(StoreError::new("invalid_input", format!("unknown color {raw:?}")))
  }
}

/// Symbols an agent can wear, as short ids (names of the icons the UI draws). The file never holds SVG.
/// Mirrored by `AGENT_SYMBOLS` in `ui/src/data/profiles.ts`.
pub const SYMBOLS: [&str; 25] = [
  "sparkles",
  "bot",
  "calculator",
  "mail",
  "languages",
  "graduation-cap",
  "users",
  "file-text",
  "lightbulb",
  "chart-column",
  "calendar",
  "scale",
  "pen-line",
  "book-open",
  "briefcase",
  "house",
  "heart-pulse",
  "shopping-cart",
  "megaphone",
  "plane",
  "leaf",
  "camera",
  "music",
  "wrench",
  "code",
];

/// Content of `agent.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Meta {
  #[serde(default)]
  version: u32,
  name: String,
  #[serde(default)]
  description: String,
  #[serde(default)]
  created_at: String,
  #[serde(default)]
  updated_at: String,
  /// Plugins chosen for this agent; `None` until the user chooses (then [`default_plugins`] applies),
  /// so cards written before plugins existed stay byte-for-byte the same.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  plugins: Option<PluginSelection>,
  /// Colour id from [`COLORS`]; `None` until the user picks one (the UI then shows a stable default).
  /// Presentation only: it never reaches the model.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  color: Option<String>,
  /// Symbol id from [`SYMBOLS`]; same rules as `color`.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  symbol: Option<String>,
  /// Fields this version does not know (e.g. skills written by a newer release): kept on save, so
  /// opening an agent with an older app does not lose them.
  #[serde(flatten)]
  extra: Map<String, Value>,
}

/// A full agent, as the UI receives it (`AgentProfile` in `ui/src/domain/entities.ts`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Profile {
  pub slug: String,
  pub name: String,
  pub description: String,
  pub instructions: String,
  /// True for the AION agent: the UI hides "delete" for it.
  pub builtin: bool,
  /// Empty for the built-in agent until its first edit.
  pub updated_at: String,
  /// Plugins the agent uses; always resolved (see [`default_plugins`]).
  pub plugins: PluginSelection,
  /// Colour id, or `None` when never chosen or not known to this version (the UI resolves a default).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub color: Option<String>,
  /// Symbol id, or `None` like `color`.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub symbol: Option<String>,
}

/// Editable fields, as sent by the editor dialog for both create and update.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProfileInput {
  pub name: String,
  #[serde(default)]
  pub description: String,
  #[serde(default)]
  pub instructions: String,
  /// `None` = leave the stored choice alone (an older UI or a plain text edit); `Some` replaces it.
  #[serde(default)]
  pub plugins: Option<PluginSelection>,
  /// `None` = leave the stored colour alone; `Some` must be one of [`COLORS`].
  #[serde(default)]
  pub color: Option<String>,
  /// `None` = leave the stored symbol alone; `Some` must be one of [`SYMBOLS`].
  #[serde(default)]
  pub symbol: Option<String>,
}

impl ProfileInput {
  /// Normalizes and checks the fields. The UI applies the same limits while typing; they are
  /// enforced here too because the shell is the one that owns the files.
  fn validated(self) -> Result<Self> {
    // The name is shown on one line everywhere, so line breaks and runs of spaces collapse.
    let name = self.name.split_whitespace().collect::<Vec<_>>().join(" ");
    let description = self.description.trim().to_string();
    if name.is_empty() {
      return Err(StoreError::new("profile_name_required", "the agent needs a name"));
    }
    for (what, text, max) in [
      ("name", &name, NAME_MAX),
      ("description", &description, DESCRIPTION_MAX),
      ("instructions", &self.instructions, INSTRUCTIONS_MAX),
    ] {
      if text.chars().count() > max {
        return Err(StoreError::new("profile_too_long", format!("{what} over {max} characters")));
      }
    }
    // Plugin ids become folder names later, so they get the same check as every id from the WebView.
    if let Some(plugins) = &self.plugins
      && let Some(bad) = plugins.keys().find(|id| !crate::store::is_safe_id(id))
    {
      return Err(StoreError::new("invalid_id", format!("invalid plugin id {bad:?}")));
    }
    // Closed lists: the file only ever holds ids this version can draw, never raw CSS or SVG.
    for (what, value, allowed) in
      [("color", &self.color, &COLORS[..]), ("symbol", &self.symbol, &SYMBOLS[..])]
    {
      if let Some(v) = value
        && !allowed.contains(&v.as_str())
      {
        return Err(StoreError::new("profile_invalid_look", format!("unknown {what} {v:?}")));
      }
    }
    Ok(Self {
      name,
      description,
      instructions: self.instructions,
      plugins: self.plugins,
      color: self.color,
      symbol: self.symbol,
    })
  }
}

/// Error for a slug with no agent behind it.
fn not_found(slug: &str) -> StoreError {
  StoreError::new("profile_not_found", format!("no agent {slug:?}"))
}

/// Folder name of a new agent: the readable part of its name plus a random suffix.
///
/// The suffix makes slugs unique forever, not only among existing agents: chats remember the slug, so
/// reusing one would silently attach the chats of a deleted agent to a new one with the same name.
fn new_slug(name: &str) -> String {
  let mut base = String::new();
  for c in name.to_ascii_lowercase().chars() {
    if c.is_ascii_alphanumeric() {
      base.push(c);
    } else if !base.is_empty() && !base.ends_with('-') {
      base.push('-');
    }
    if base.len() >= SLUG_NAME_MAX {
      break;
    }
  }
  let base = base.trim_end_matches('-');
  // A name with no ASCII letters or digits (e.g. Japanese) leaves nothing to show.
  let base = if base.is_empty() { "agent" } else { base };
  let random = uuid::Uuid::new_v4().simple().to_string();
  format!("{base}-{}", &random[..8])
}

/// Writes `text` through a temporary file and a rename, so a crash never leaves a half-written file.
pub(crate) fn write_atomic(path: &Path, text: &str) -> Result<()> {
  let mut tmp = path.as_os_str().to_owned();
  tmp.push(".tmp");
  std::fs::write(&tmp, text)?;
  std::fs::rename(&tmp, path)?;
  Ok(())
}

/// Text of a file, or `None` when it does not exist. Other failures are real errors.
fn read_optional(path: &Path) -> Result<Option<String>> {
  match std::fs::read_to_string(path) {
    Ok(text) => Ok(Some(text)),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
    Err(e) => Err(e.into()),
  }
}

/// Card of the built-in agent before any edit.
fn builtin_meta() -> Meta {
  Meta {
    version: META_VERSION,
    name: BUILTIN_NAME.into(),
    description: BUILTIN_DESCRIPTION.into(),
    created_at: String::new(),
    updated_at: String::new(),
    plugins: None,
    color: None,
    symbol: None,
    extra: Map::new(),
  }
}

/// Reads an agent's card. The built-in one always has a card; for it an unreadable file falls back to
/// the defaults, so the agent every chat relies on can neither vanish nor become impossible to edit.
fn read_meta(data: &Path, slug: &str) -> Result<Meta> {
  let parsed = read_optional(&layout::agent_dir(data, slug)?.join(META_FILE))
    .and_then(|text| text.map(|t| Ok(serde_json::from_str::<Meta>(&t)?)).transpose());
  match parsed {
    Ok(Some(meta)) => Ok(meta),
    Ok(None) if slug == DEFAULT_PROFILE => Ok(builtin_meta()),
    Ok(None) => Err(not_found(slug)),
    Err(e) if slug == DEFAULT_PROFILE => {
      log::warn!("built-in agent card unreadable, using the defaults: {}", e.message);
      Ok(builtin_meta())
    }
    Err(e) => Err(e),
  }
}

/// Instructions of an agent; empty when it has none.
fn read_instructions(data: &Path, slug: &str) -> Result<String> {
  Ok(read_optional(&layout::agent_dir(data, slug)?.join(INSTRUCTIONS_FILE))?.unwrap_or_default())
}

/// One full agent. Fails with `profile_not_found` (or `invalid_id` for a malformed slug).
pub fn get(data: &Path, slug: &str) -> Result<Profile> {
  let meta = read_meta(data, slug)?;
  Ok(Profile {
    slug: slug.to_string(),
    name: meta.name,
    description: meta.description,
    instructions: read_instructions(data, slug)?,
    builtin: slug == DEFAULT_PROFILE,
    updated_at: meta.updated_at,
    plugins: meta.plugins.unwrap_or_else(default_plugins),
    // A value this version does not know (written by a newer release) reads as "never chosen".
    color: meta.color.filter(|c| COLORS.contains(&c.as_str())),
    symbol: meta.symbol.filter(|s| SYMBOLS.contains(&s.as_str())),
  })
}

/// Every agent: the built-in one first, then the user's by name.
///
/// A folder that cannot be read is skipped with a log line: one damaged agent must not hide the others.
pub fn list(data: &Path) -> Result<Vec<Profile>> {
  let mut own = Vec::new();
  match std::fs::read_dir(layout::agents_root(data)) {
    Ok(entries) => {
      for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(slug) = name.to_str().filter(|s| *s != DEFAULT_PROFILE) else { continue };
        // Stray files (`.DS_Store`) and folders that are not agents are not worth a warning.
        if !entry.path().join(META_FILE).is_file() {
          continue;
        }
        match get(data, slug) {
          Ok(profile) => own.push(profile),
          Err(e) => log::warn!("agent {slug} skipped: {}", e.message),
        }
      }
    }
    // No agent was ever saved.
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
    Err(e) => return Err(e.into()),
  }
  own.sort_by_cached_key(|p| (p.name.to_lowercase(), p.slug.clone()));
  let mut all = vec![get(data, DEFAULT_PROFILE)?];
  all.extend(own);
  Ok(all)
}

/// Saves card and instructions. The instructions go first: the card is what makes the folder an
/// agent, so a crash in between while creating leaves nothing visible.
fn save(data: &Path, slug: &str, meta: &Meta, instructions: &str) -> Result<()> {
  let dir = layout::agent_dir(data, slug)?;
  std::fs::create_dir_all(&dir)?;
  write_atomic(&dir.join(INSTRUCTIONS_FILE), instructions)?;
  write_atomic(&dir.join(META_FILE), &serde_json::to_string_pretty(meta)?)
}

/// Creates an agent and returns it with its new slug.
pub fn create(data: &Path, input: ProfileInput, now: &str) -> Result<Profile> {
  let input = input.validated()?;
  let slug = new_slug(&input.name);
  let meta = Meta {
    version: META_VERSION,
    name: input.name,
    description: input.description,
    created_at: now.to_string(),
    updated_at: now.to_string(),
    plugins: input.plugins,
    color: input.color,
    symbol: input.symbol,
    extra: Map::new(),
  };
  save(data, &slug, &meta, &input.instructions)?;
  get(data, &slug)
}

/// Replaces the editable fields of an agent. The slug never changes, so renaming keeps its chats.
pub fn update(data: &Path, slug: &str, input: ProfileInput, now: &str) -> Result<Profile> {
  let input = input.validated()?;
  let mut meta = read_meta(data, slug)?;
  meta.name = input.name;
  meta.description = input.description;
  // An input without the field keeps what is stored.
  if input.plugins.is_some() {
    meta.plugins = input.plugins;
  }
  if input.color.is_some() {
    meta.color = input.color;
  }
  if input.symbol.is_some() {
    meta.symbol = input.symbol;
  }
  meta.updated_at = now.to_string();
  if meta.created_at.is_empty() {
    // First edit of the built-in agent: this is when its folder is born.
    meta.created_at = now.to_string();
  }
  save(data, slug, &meta, &input.instructions)?;
  get(data, slug)
}

/// Deletes an agent and its folder. Its chats are kept and continue with the built-in agent
/// (see [`activate`]).
pub fn delete(data: &Path, slug: &str) -> Result<()> {
  if slug == DEFAULT_PROFILE {
    return Err(StoreError::new("profile_builtin", "the built-in agent cannot be deleted"));
  }
  let dir = layout::agent_dir(data, slug)?;
  if !dir.join(META_FILE).is_file() {
    return Err(not_found(slug));
  }
  std::fs::remove_dir_all(dir)?;
  Ok(())
}

/// True when agent `slug` can still run: the built-in agent always, a custom one while its card is
/// on disk. Used by the automation runner to pause automations whose agent was deleted.
pub fn exists(data: &Path, slug: &str) -> bool {
  slug == DEFAULT_PROFILE
    || layout::agent_dir(data, slug).is_ok_and(|dir| dir.join(META_FILE).is_file())
}

/// Test shortcut: [`activate_with`] with the installed plugins. The app always names the folder of
/// the pi process it prepares ([`activate_with_in`]).
#[cfg(test)]
pub fn activate(data: &Path, slug: &str) -> Result<()> {
  activate_with(data, slug, &crate::plugins::InstalledSkills)
}

/// Test shortcut: [`activate_with_in`] on the main pi's folder.
#[cfg(test)]
pub fn activate_with(data: &Path, slug: &str, skills: &dyn SkillSource) -> Result<()> {
  activate_with_in(data, &layout::pi_aion_dir(data), slug, skills)
}

/// Writes what pi needs for agent `slug` into `dir`, the folder of the pi process about to answer
/// (one per lane, see `lane.rs`, or one per automation run, `layout::aion_run_dir`, so they never
/// disturb each other): its instructions (read by the `aion-prompt` extension), its active skills
/// and its MCP server references (read by `aion-plugins` and `aion-mcp`).
///
/// An unknown slug (deleted agent) means the built-in agent. Only the instructions and the plugin
/// choice are read, not the rest of the card, so a damaged card does not block the chat; unreadable
/// instructions do, because answering as a different agent would be worse than a visible error.
/// The skills file is written last and always (an empty list when there are none), so skills of the
/// previous chat's agent never leak into this one.
pub fn activate_with_in(
  data: &Path,
  dir: &Path,
  slug: &str,
  skills: &dyn SkillSource,
) -> Result<()> {
  let exists = layout::agent_dir(data, slug).is_ok_and(|dir| dir.join(META_FILE).is_file());
  let slug = if exists { slug } else { DEFAULT_PROFILE };
  let instructions = read_instructions(data, slug)?;
  // A damaged card means the default plugins rather than an error, for the same reason as above.
  let selection =
    read_meta(data, slug).ok().and_then(|m| m.plugins).unwrap_or_else(default_plugins);
  let active = skills.active_skills(data, &selection)?;
  let servers = skills.active_servers(data, &selection)?;

  let file = layout::active_instructions_file_in(dir);
  if let Some(parent) = file.parent() {
    std::fs::create_dir_all(parent)?;
  }
  write_atomic(&file, &instructions)?;
  // `agent` lets the shell find this agent's "always allow" list when pi asks for the servers;
  // `servers` are references only (see [`ServerRef`]).
  let json =
    serde_json::json!({ "version": 1, "agent": slug, "skills": active, "servers": servers });
  write_atomic(&layout::active_plugins_file_in(dir), &serde_json::to_string_pretty(&json)?)
}

/// Test shortcut: [`write_attached_folders_in`] on the main pi's folder.
#[cfg(test)]
pub fn write_attached_folders(
  data: &Path,
  perms: &crate::permissions::ChatPermissions,
) -> Result<()> {
  write_attached_folders_in(&layout::pi_aion_dir(data), perms)
}

/// Writes the folders attached to the chat about to answer into `dir`, where `aion-prompt` reads
/// them: a JSON list of absolute paths, written before EVERY prompt and also when empty, so the
/// folders of the previous chat never leak into this one. Only the attached folders go in: files and
/// folders enabled by an answer on a card are not something the user pointed the agent at.
pub fn write_attached_folders_in(
  dir: &Path,
  perms: &crate::permissions::ChatPermissions,
) -> Result<()> {
  let folders: Vec<&str> = perms
    .grants
    .iter()
    .filter_map(|g| match &g.kind {
      crate::permissions::GrantKind::Folder { path } => Some(path.as_str()),
      _ => None,
    })
    .collect();
  let file = layout::attached_folders_file_in(dir);
  if let Some(parent) = file.parent() {
    std::fs::create_dir_all(parent)?;
  }
  write_atomic(&file, &serde_json::to_string(&folders)?)
}

/// Switches plugin `plugin_id` on for the agents in `slugs`, keeping everything else they chose.
/// Called after an import, with the agents the user picked in the preview.
pub fn enable_plugin(data: &Path, slugs: &[String], plugin_id: &str, now: &str) -> Result<()> {
  edit_agents(data, slugs, now, |plugins| {
    plugins.entry(plugin_id.to_string()).or_insert_with(|| PluginChoice::new(true)).enabled = true;
  })
}

/// Gives skill `skill` of plugin `plugin_id` to the agents in `slugs` and to no other agent.
///
/// Called after a lone skill was imported among the user's own (`personal`). Unlike
/// [`enable_plugin`] it never brings the other skills of the plugin (`all`) along: an agent that did
/// not use the plugin starts with all of them off. An agent that uses it but was not chosen gets the
/// new skill listed as off, because a skill nobody mentions counts as on.
pub fn assign_skill(
  data: &Path,
  slugs: &[String],
  plugin_id: &str,
  skill: &str,
  all: &[String],
  now: &str,
) -> Result<()> {
  edit_agents(data, slugs, now, |plugins| {
    let choice = plugins.entry(plugin_id.to_string()).or_insert_with(|| PluginChoice::new(false));
    if !choice.enabled {
      choice.enabled = true;
      choice.disabled_skills = all.to_vec();
    }
    choice.disabled_skills.retain(|s| s != skill);
  })?;
  let others: Vec<String> =
    list(data)?.into_iter().map(|p| p.slug).filter(|s| !slugs.contains(s)).collect();
  edit_agents(data, &others, now, |plugins| {
    if let Some(choice) = plugins.get_mut(plugin_id).filter(|c| c.enabled)
      && !choice.disabled_skills.iter().any(|s| s == skill)
    {
      choice.disabled_skills.push(skill.to_string());
    }
  })
}

/// Runs `edit` on the plugins of the agents in `slugs` and saves those it changed. An agent deleted
/// in the meantime is skipped with a log line: what was installed is already there, so failing would
/// be misleading.
fn edit_agents(
  data: &Path,
  slugs: &[String],
  now: &str,
  edit: impl Fn(&mut PluginSelection),
) -> Result<()> {
  for slug in slugs {
    let profile = match get(data, slug) {
      Ok(profile) => profile,
      Err(e) if e.code == "profile_not_found" => {
        log::warn!("plugins of missing agent {slug} not changed");
        continue;
      }
      Err(e) => return Err(e),
    };
    // `profile.plugins` is already resolved, so an agent that never chose keeps the built-in plugin.
    let mut plugins = profile.plugins.clone();
    edit(&mut plugins);
    if plugins == profile.plugins {
      continue;
    }
    let input = ProfileInput {
      name: profile.name,
      description: profile.description,
      instructions: profile.instructions,
      plugins: Some(plugins),
      // Omitted on purpose: the stored colour and symbol stay as they are.
      ..Default::default()
    };
    update(data, slug, input, now)?;
  }
  Ok(())
}

/// Runs `edit` on the plugin choices of every agent card that has any and saves the cards it
/// reports as changed. Agents without a stored choice are untouched (for the built-in plugin the
/// implicit default stays) and an unreadable card is skipped with a log line mentioning `why`.
fn edit_plugin_choices(
  data: &Path,
  why: &str,
  mut edit: impl FnMut(&mut PluginSelection) -> bool,
) -> Result<()> {
  let mut slugs = vec![DEFAULT_PROFILE.to_string()];
  match std::fs::read_dir(layout::agents_root(data)) {
    Ok(entries) => {
      slugs.extend(entries.flatten().filter_map(|e| e.file_name().to_str().map(String::from)));
    }
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
    Err(e) => return Err(e.into()),
  }
  slugs.sort();
  slugs.dedup();
  for slug in slugs {
    let Ok(dir) = layout::agent_dir(data, &slug) else { continue };
    // Only real cards: the built-in agent has none until its first edit, and stray files are ignored.
    if !dir.join(META_FILE).is_file() {
      continue;
    }
    let mut meta = match read_meta(data, &slug) {
      Ok(meta) => meta,
      Err(e) => {
        log::warn!("agent {slug} skipped while {why}: {}", e.message);
        continue;
      }
    };
    if meta.plugins.as_mut().is_some_and(&mut edit) {
      write_atomic(&dir.join(META_FILE), &serde_json::to_string_pretty(&meta)?)?;
    }
  }
  Ok(())
}

/// Drops every reference to plugin `plugin_id` from the agents' cards.
///
/// Called when a plugin is uninstalled: a later reinstall must not silently re-enable third-party
/// code for agents that used it before.
pub fn remove_plugin_references(data: &Path, plugin_id: &str) -> Result<()> {
  edit_plugin_choices(data, &format!("removing plugin {plugin_id}"), |p| {
    p.remove(plugin_id).is_some()
  })
}

/// Forgets the "always allow" tool choices of every agent for plugin `plugin_id`.
///
/// Called when an update changes what the plugin's servers run or call: an approval was given to
/// the old target and must be asked again for the new one.
pub fn revoke_allowed_tools(data: &Path, plugin_id: &str) -> Result<()> {
  edit_plugin_choices(data, &format!("revoking tools of plugin {plugin_id}"), |p| {
    p.get_mut(plugin_id).is_some_and(|c| !std::mem::take(&mut c.allowed_tools).is_empty())
  })
}

/// The plugin choices of agent `slug`, resolved like [`activate_with`] does (an unknown agent or an
/// agent that never chose gets the built-in default).
///
/// Only the tests read it now: permissions no longer look at the agent's saved choices.
#[cfg(test)]
pub fn plugin_choices(data: &Path, slug: &str) -> PluginSelection {
  read_meta(data, slug).ok().and_then(|m| m.plugins).unwrap_or_else(default_plugins)
}

/// App data folder, or an `internal` error the UI can show.
fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf> {
  app.path().app_data_dir().map_err(|e| StoreError::new("internal", e.to_string()))
}

/// All agents, with their instructions (they are small and the page needs them to duplicate).
#[tauri::command]
pub async fn profile_list(app: AppHandle) -> Result<Vec<Profile>> {
  list(&data_dir(&app)?)
}

/// One agent, for the editor.
#[tauri::command]
pub async fn profile_get(app: AppHandle, slug: String) -> Result<Profile> {
  get(&data_dir(&app)?, &slug)
}

/// Creates an agent from the editor dialog (also used by "duplicate").
#[tauri::command]
pub async fn profile_create(
  app: AppHandle,
  state: State<'_, IndexState>,
  input: ProfileInput,
) -> Result<Profile> {
  // The index is only used as a clock, to keep one timestamp format in the app.
  let now = state.with(conversations::now)?;
  create(&data_dir(&app)?, input, &now)
}

/// Saves the editor dialog. Chats already using the agent follow the new text from their next message.
#[tauri::command]
pub async fn profile_update(
  app: AppHandle,
  state: State<'_, IndexState>,
  slug: String,
  input: ProfileInput,
) -> Result<Profile> {
  let now = state.with(conversations::now)?;
  update(&data_dir(&app)?, &slug, input, &now)
}

/// Deletes an agent after the user confirmed in the dialog.
#[tauri::command]
pub async fn profile_delete(app: AppHandle, slug: String) -> Result<()> {
  delete(&data_dir(&app)?, &slug)
}

/// Makes the agent of a chat the active one for the pi of `lane` (`main` when missing). Called by the
/// chat adapter before EVERY prompt (`ui/src/data/adapters/pi/session-sync.ts`): a lane is shared by
/// many chats but runs one turn at a time, so one set of "active" files per lane is enough.
///
/// It also makes the chat the one whose permissions apply, and fails with `permissions_unavailable`
/// when pi runs without the extension that asks for them: no prompt may be sent then.
/// For a project chat it rescans the project folder and writes `active-project.json` (see
/// `projects::active`); it fails with `project_folder_missing` when that folder is gone.
#[tauri::command]
pub async fn profile_activate(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
  lane: Option<Lane>,
) -> Result<()> {
  let lane = lane.unwrap_or(Lane::MAIN);
  let chat = state.with(|c| conversations::get(c, &conversation_id))?;
  // A chat not stored yet has no agent of its own: it starts with the built-in one.
  let slug = chat.as_ref().and_then(|c| c["profile_slug"].as_str()).unwrap_or(DEFAULT_PROFILE);
  let data = data_dir(&app)?;
  let dir = lane.aion_dir(&data);
  activate_with_in(&data, &dir, slug, &crate::plugins::InstalledSkills)?;
  // The folders attached to this chat, so the model is told where they are (see `aion-prompt`).
  let perms = state.with(|c| crate::permissions::store::load(c, &conversation_id))?;
  write_attached_folders_in(&dir, &perms)?;
  // The chat's project (instructions and document list for `aion-prompt`), rescanned now since the
  // folder has no watcher; `null` for a classic chat. Fails when the project folder is gone.
  let project = state.with(|c| crate::projects::store::of_conversation(c, &conversation_id))?;
  let queue = app.state::<crate::projects::extraction::ExtractQueue>();
  let env = crate::projects::extraction::ExtractEnv::from_app(&app);
  crate::projects::active::write_active_project_in(&dir, project.as_ref(), &queue, env.as_ref())?;
  let project_root = project.map(|p| p.root());
  // What a side thread was opened from; empty for any other chat, so it never leaks into the next.
  let thread = state.with(|c| crate::store::side_threads::context(c, &data, &conversation_id))?;
  write_atomic(&layout::active_side_thread_file_in(&dir), &thread)?;
  // The browser tools this lane calls from now on work on the tabs of this chat.
  let session = crate::browser::commands::session_of(&app, &conversation_id);
  app
    .state::<crate::browser::commands::BrowserState>()
    .tabs
    .begin_turn(crate::lane::Caller::Lane(lane), &session);

  // With no pi process there is nothing to guard: sending the prompt reports that by itself.
  let Some(gate) = app.state::<PiState>().running_gate(lane) else { return Ok(()) };
  let row = state.with(|c| sessions::get_row(c, &conversation_id))?;
  let session_dir = row.map_or_else(|| conversation_id.clone(), |r| r.session_dir);
  // Off the async runtime: right after a start it waits for pi to load its extensions.
  tauri::async_runtime::spawn_blocking(move || {
    gate.activate(&conversation_id, &session_dir, project_root.as_deref())?;
    gate.wait_ready()
  })
  .await
  .map_err(|e| StoreError::new("internal", e.to_string()))?
}

#[cfg(test)]
mod tests {
  use std::path::PathBuf;

  use super::*;

  /// Temporary app data folder, removed when the test ends (also on failure).
  struct Data(PathBuf);

  impl Data {
    fn new() -> Self {
      let dir = std::env::temp_dir().join(format!("aion-profiles-{}", uuid::Uuid::new_v4()));
      std::fs::create_dir_all(&dir).unwrap();
      Self(dir)
    }
    /// Instructions pi would read right now.
    fn active(&self) -> String {
      std::fs::read_to_string(layout::active_instructions_file(&self.0)).unwrap()
    }
  }

  impl Drop for Data {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  /// Scenario: only attached folders are handed to pi, as a list that is rewritten (empty included)
  /// before every prompt; card answers and commands are not.
  #[test]
  fn attached_folders_are_listed_for_pi() {
    use crate::permissions::{Access, ChatPermissions, Grant, GrantKind};
    let d = Data::new();
    let grant = |id: &str, kind| Grant { id: id.into(), kind };
    let perms = ChatPermissions {
      grants: vec![
        grant("a", GrantKind::Folder { path: "/work/site".into() }),
        grant(
          "b",
          GrantKind::Path { path: "/work/x".into(), directory: true, access: Access::Write },
        ),
        grant("c", GrantKind::Command { command: "ls".into() }),
      ],
      ..Default::default()
    };
    let file = layout::attached_folders_file(&d.0);
    write_attached_folders(&d.0, &perms).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"["/work/site"]"#);
    write_attached_folders(&d.0, &ChatPermissions::default()).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "[]");
  }

  fn input(name: &str, instructions: &str) -> ProfileInput {
    ProfileInput {
      name: name.into(),
      description: " d ".into(),
      instructions: instructions.into(),
      plugins: None,
      ..Default::default()
    }
  }

  /// Scenario: a fresh install lists only the built-in agent, with no folder on disk.
  #[test]
  fn lists_the_builtin_agent_by_default() {
    let d = Data::new();
    let all = list(&d.0).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!((all[0].slug.as_str(), all[0].name.as_str()), (DEFAULT_PROFILE, BUILTIN_NAME));
    assert!(all[0].builtin && all[0].instructions.is_empty());
    assert!(!layout::agents_root(&d.0).exists());
  }

  /// Scenario: created agents are normalized, saved and listed by name after the built-in one.
  #[test]
  fn creates_and_lists_agents() {
    let d = Data::new();
    let z = create(&d.0, input("zeta", "Z"), "t1").unwrap();
    let a = create(&d.0, input("  Alfa \n Uno ", "line 1\nline 2"), "t1").unwrap();
    assert_eq!(a.name, "Alfa Uno");
    assert_eq!(a.description, "d");
    assert_eq!(a.instructions, "line 1\nline 2");
    assert!(!a.builtin);
    let slugs: Vec<_> = list(&d.0).unwrap().into_iter().map(|p| p.slug).collect();
    assert_eq!(slugs, [DEFAULT_PROFILE.to_string(), a.slug, z.slug]);
  }

  /// Scenario: slugs are valid folder names for any name, and never repeat for the same name.
  #[test]
  fn slugs_are_safe_and_unique() {
    for name in ["Analista Vendite", "../../etc", "日本語", &"x".repeat(128), "Perché?"] {
      let slug = new_slug(name);
      assert!(crate::store::is_safe_id(&slug), "{name:?} -> {slug}");
      assert_ne!(slug, new_slug(name));
    }
    assert!(new_slug("Analista Vendite").starts_with("analista-vendite-"));
    assert!(new_slug("日本語").starts_with("agent-"));
  }

  /// Scenario: an edit keeps the slug and the fields this version does not know.
  #[test]
  fn update_keeps_slug_and_unknown_fields() {
    let d = Data::new();
    let p = create(&d.0, input("Uno", "a"), "t1").unwrap();
    let file = layout::agent_dir(&d.0, &p.slug).unwrap().join(META_FILE);
    let mut json: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    json["skills"] = serde_json::json!(["pdf"]);
    std::fs::write(&file, json.to_string()).unwrap();

    let after = update(&d.0, &p.slug, input("Due", "b"), "t2").unwrap();
    assert_eq!((after.slug, after.name.as_str()), (p.slug, "Due"));
    assert_eq!((after.instructions.as_str(), after.updated_at.as_str()), ("b", "t2"));
    let json: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(json["skills"], serde_json::json!(["pdf"]));
    assert_eq!(json["created_at"], "t1");
  }

  /// Scenario: the built-in agent can be edited, even with a damaged card, but never deleted.
  #[test]
  fn builtin_agent_is_editable_but_not_deletable() {
    let d = Data::new();
    update(&d.0, DEFAULT_PROFILE, input("Mio AION", "be brief"), "t1").unwrap();
    assert_eq!(list(&d.0).unwrap()[0].name, "Mio AION");
    assert_eq!(delete(&d.0, DEFAULT_PROFILE).unwrap_err().code, "profile_builtin");

    let file = layout::agent_dir(&d.0, DEFAULT_PROFILE).unwrap().join(META_FILE);
    std::fs::write(&file, "{ broken").unwrap();
    assert_eq!(list(&d.0).unwrap()[0].name, BUILTIN_NAME);
    assert_eq!(update(&d.0, DEFAULT_PROFILE, input("Ok", ""), "t2").unwrap().name, "Ok");
  }

  /// Scenario: deleting removes the folder; unknown and malformed slugs are refused and touch nothing.
  #[test]
  fn deletes_only_existing_agents() {
    let d = Data::new();
    let p = create(&d.0, input("Uno", ""), "t1").unwrap();
    delete(&d.0, &p.slug).unwrap();
    assert!(!layout::agent_dir(&d.0, &p.slug).unwrap().exists());
    assert_eq!(get(&d.0, &p.slug).unwrap_err().code, "profile_not_found");
    assert_eq!(delete(&d.0, &p.slug).unwrap_err().code, "profile_not_found");
    assert_eq!(update(&d.0, "nope", input("x", ""), "t").unwrap_err().code, "profile_not_found");
    for bad in ["", "..", "../sessions", "a/b"] {
      assert_eq!(get(&d.0, bad).unwrap_err().code, "invalid_id", "{bad:?}");
      assert_eq!(delete(&d.0, bad).unwrap_err().code, "invalid_id", "{bad:?}");
    }
  }

  /// Scenario: a blank name and texts over the limits are refused; the limit itself is accepted and
  /// counted in characters, not bytes.
  #[test]
  fn enforces_the_limits() {
    let d = Data::new();
    let code = |i: ProfileInput| create(&d.0, i, "t").map(|_| ()).map_err(|e| e.code);
    assert_eq!(code(input(" \n ", "")), Err("profile_name_required".into()));
    assert_eq!(code(input(&"è".repeat(NAME_MAX), "")), Ok(()));
    assert_eq!(code(input(&"è".repeat(NAME_MAX + 1), "")), Err("profile_too_long".into()));
    assert_eq!(code(input("a", &"è".repeat(INSTRUCTIONS_MAX))), Ok(()));
    assert_eq!(code(input("a", &"x".repeat(INSTRUCTIONS_MAX + 1))), Err("profile_too_long".into()));
    let long = ProfileInput { description: "x".repeat(DESCRIPTION_MAX + 1), ..input("a", "") };
    assert_eq!(code(long), Err("profile_too_long".into()));
  }

  /// Scenario: a damaged agent and stray files do not hide the healthy agents.
  #[test]
  fn list_skips_unreadable_folders() {
    let d = Data::new();
    let ok = create(&d.0, input("Sano", ""), "t").unwrap();
    let broken = create(&d.0, input("Rotto", ""), "t").unwrap();
    std::fs::write(layout::agent_dir(&d.0, &broken.slug).unwrap().join(META_FILE), "{").unwrap();
    std::fs::write(layout::agents_root(&d.0).join(".DS_Store"), "x").unwrap();
    let slugs: Vec<_> = list(&d.0).unwrap().into_iter().map(|p| p.slug).collect();
    assert_eq!(slugs, [DEFAULT_PROFILE.to_string(), ok.slug]);
  }

  /// Scenario: switching chats replaces the active instructions: an agent with none leaves the file
  /// empty, and a deleted or malformed slug means the built-in agent.
  #[test]
  fn activate_writes_the_instructions_of_the_agent() {
    let d = Data::new();
    let rhyme = create(&d.0, input("Rime", "always rhyme"), "t").unwrap();
    let plain = create(&d.0, input("Vuoto", ""), "t").unwrap();
    activate(&d.0, &rhyme.slug).unwrap();
    assert_eq!(d.active(), "always rhyme");
    activate(&d.0, &plain.slug).unwrap();
    assert_eq!(d.active(), "");

    update(&d.0, DEFAULT_PROFILE, input("AION", "built-in text"), "t").unwrap();
    delete(&d.0, &rhyme.slug).unwrap();
    for gone in [rhyme.slug.as_str(), "../x"] {
      activate(&d.0, &plain.slug).unwrap();
      activate(&d.0, gone).unwrap();
      assert_eq!(d.active(), "built-in text", "{gone:?}");
    }
  }

  /// Fake source: one skill per enabled plugin, minus the disabled ones, so the tests see how the
  /// selection of an agent reaches the file without needing the `plugins` module.
  struct FakeSkills;

  impl SkillSource for FakeSkills {
    fn active_skills(&self, _data: &Path, selection: &PluginSelection) -> Result<Vec<ActiveSkill>> {
      Ok(
        selection
          .iter()
          .filter(|(_, c)| c.enabled)
          .flat_map(|(id, c)| {
            ["one", "two"].into_iter().filter(|s| !c.disabled_skills.iter().any(|d| d == s)).map(
              move |s| ActiveSkill {
                name: format!("{id}:{s}"),
                description: "d".into(),
                file_path: format!("/p/{id}/{s}/SKILL.md"),
              },
            )
          })
          .collect(),
      )
    }
  }

  fn choice(enabled: bool, disabled: &[&str]) -> PluginChoice {
    PluginChoice {
      disabled_skills: disabled.iter().map(|s| s.to_string()).collect(),
      ..PluginChoice::new(enabled)
    }
  }

  /// Scenario: a card without `plugins` (written before this feature) resolves to the built-in plugin
  /// only, and is not rewritten with the field until the user chooses.
  #[test]
  fn missing_plugins_means_only_the_builtin_plugin() {
    let d = Data::new();
    let p = create(&d.0, input("Uno", ""), "t").unwrap();
    assert_eq!(p.plugins, default_plugins());
    let json =
      std::fs::read_to_string(layout::agent_dir(&d.0, &p.slug).unwrap().join(META_FILE)).unwrap();
    assert!(!json.contains("plugins"));
    assert_eq!(get(&d.0, DEFAULT_PROFILE).unwrap().plugins, default_plugins());
  }

  /// Scenario: an update without the field keeps the stored choice, one with it replaces it, and the
  /// choice survives a duplicate-style create that carries it.
  #[test]
  fn update_keeps_or_replaces_the_plugin_choice() {
    let d = Data::new();
    let chosen = PluginSelection::from([("pdf-tools".to_string(), choice(true, &["two"]))]);
    let p = create(&d.0, ProfileInput { plugins: Some(chosen.clone()), ..input("Uno", "") }, "t1")
      .unwrap();
    assert_eq!(p.plugins, chosen);

    let kept = update(&d.0, &p.slug, input("Due", "x"), "t2").unwrap();
    assert_eq!(kept.plugins, chosen);

    let other = PluginSelection::from([("aion".to_string(), choice(false, &[]))]);
    let replaced = update(
      &d.0,
      &p.slug,
      ProfileInput { plugins: Some(other.clone()), ..input("Due", "x") },
      "t3",
    )
    .unwrap();
    assert_eq!(replaced.plugins, other);
  }

  /// Scenario: a plugin id that is not a safe folder name is refused and nothing is written.
  #[test]
  fn refuses_unsafe_plugin_ids() {
    let d = Data::new();
    let bad = PluginSelection::from([("../x".to_string(), choice(true, &[]))]);
    let err =
      create(&d.0, ProfileInput { plugins: Some(bad), ..input("Uno", "") }, "t").unwrap_err();
    assert_eq!(err.code, "invalid_id");
    assert!(!layout::agents_root(&d.0).exists());
  }

  /// Scenario: activating writes the skills of that agent only, an empty list for an agent with none,
  /// and the built-in agent's skills for a deleted agent.
  #[test]
  fn activate_writes_the_active_skills() {
    let d = Data::new();
    let read = || -> Value {
      serde_json::from_str(&std::fs::read_to_string(layout::active_plugins_file(&d.0)).unwrap())
        .unwrap()
    };
    let names = |v: &Value| {
      v["skills"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap().to_string())
        .collect::<Vec<_>>()
    };

    let off = PluginSelection::from([("aion".to_string(), choice(false, &[]))]);
    let some = PluginSelection::from([("aion".to_string(), choice(true, &["one"]))]);
    let none =
      create(&d.0, ProfileInput { plugins: Some(off), ..input("Nessuna", "") }, "t").unwrap();
    let part =
      create(&d.0, ProfileInput { plugins: Some(some), ..input("Parziale", "") }, "t").unwrap();

    activate_with(&d.0, &part.slug, &FakeSkills).unwrap();
    assert_eq!(names(&read()), ["aion:two"]);
    assert_eq!(read()["version"], 1);
    assert_eq!(read()["skills"][0]["filePath"], "/p/aion/two/SKILL.md");

    // The previous agent's skills must not stay behind.
    activate_with(&d.0, &none.slug, &FakeSkills).unwrap();
    assert!(names(&read()).is_empty());

    // Deleted agent: the built-in one, i.e. the default `aion` plugin with both skills.
    delete(&d.0, &part.slug).unwrap();
    activate_with(&d.0, &part.slug, &FakeSkills).unwrap();
    assert_eq!(names(&read()), ["aion:one", "aion:two"]);

    // Plain `activate` with nothing installed still writes a valid, empty file.
    activate(&d.0, &none.slug).unwrap();
    assert!(names(&read()).is_empty());
  }

  /// Scenario: an import enabled for some agents turns the plugin on only there (including the built-in
  /// agent, which has no card yet), keeps their other choices and ignores an agent deleted meanwhile.
  #[test]
  fn enabling_a_plugin_touches_only_the_chosen_agents() {
    let d = Data::new();
    let off = PluginSelection::from([("acme".to_string(), choice(false, &["x"]))]);
    let a = create(&d.0, ProfileInput { plugins: Some(off), ..input("A", "keep") }, "t").unwrap();
    let b = create(&d.0, input("B", ""), "t").unwrap();
    let slugs = [a.slug.clone(), "gone-1".to_string(), DEFAULT_PROFILE.to_string()];
    enable_plugin(&d.0, &slugs, "acme", "t2").unwrap();

    let after = get(&d.0, &a.slug).unwrap();
    assert_eq!(after.plugins, PluginSelection::from([("acme".to_string(), choice(true, &["x"]))]));
    assert_eq!(after.instructions, "keep");
    let builtin = get(&d.0, DEFAULT_PROFILE).unwrap().plugins;
    assert!(builtin["aion"].enabled && builtin["acme"].enabled);
    assert_eq!(get(&d.0, &b.slug).unwrap().plugins, default_plugins());
  }

  /// Scenario: a lone skill given to one agent reaches only that one: it brings no other personal
  /// skill along, an agent that already uses personal skills does not get it, and one that does not
  /// use them is left alone.
  #[test]
  fn assigning_a_skill_touches_only_that_skill() {
    let d = Data::new();
    let with = |name: &str, c: PluginChoice| {
      let plugins = PluginSelection::from([("personal".to_string(), c)]);
      create(&d.0, ProfileInput { plugins: Some(plugins), ..input(name, "") }, "t").unwrap().slug
    };
    let user = with("User", choice(true, &["old"]));
    let chosen_user = with("Chosen user", choice(true, &["old", "new"]));
    let chosen = create(&d.0, input("Chosen", ""), "t").unwrap().slug;
    let stranger = create(&d.0, input("Stranger", ""), "t").unwrap().slug;
    let all = ["new".to_string(), "old".to_string(), "other".to_string()];
    let slugs = [chosen_user.clone(), chosen.clone(), "gone-1".to_string()];
    assign_skill(&d.0, &slugs, "personal", "new", &all, "t2").unwrap();
    let personal = |slug: &str| get(&d.0, slug).unwrap().plugins.get("personal").cloned();
    assert_eq!(personal(&chosen), Some(choice(true, &["old", "other"])));
    assert_eq!(personal(&chosen_user), Some(choice(true, &["old"])));
    assert_eq!(personal(&user), Some(choice(true, &["old", "new"])));
    assert_eq!(personal(&stranger), None);
    assert_eq!(personal(DEFAULT_PROFILE), None);
  }

  /// Scenario: end to end with the real plugin store: the bundled plugin and a personal skill enabled
  /// for an agent end up in the file pi reads, pointing at files that exist.
  #[test]
  fn activate_writes_the_installed_skills() {
    let d = Data::new();
    crate::plugins::prepare_at_startup(&d.0);
    let dir = layout::personal_skills_dir(&d.0).join("notes");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), "---\nname: notes\ndescription: d\n---\nx").unwrap();
    let a = create(&d.0, input("A", ""), "t").unwrap();
    enable_plugin(&d.0, std::slice::from_ref(&a.slug), "personal", "t").unwrap();
    activate(&d.0, &a.slug).unwrap();

    let text = std::fs::read_to_string(layout::active_plugins_file(&d.0)).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let skills = doc["skills"].as_array().unwrap();
    let names: Vec<_> = skills.iter().map(|s| s["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"notes") && names.contains(&"aion:charts"), "{names:?}");
    assert!(skills.iter().all(|s| Path::new(s["filePath"].as_str().unwrap()).is_file()));
  }

  /// Scenario: uninstalling a plugin removes it from every agent that chose it and leaves the other
  /// choices, the built-in default and unrelated fields alone.
  #[test]
  fn removing_a_plugin_cleans_the_agents() {
    let d = Data::new();
    let both = PluginSelection::from([
      ("aion".to_string(), choice(true, &[])),
      ("acme".to_string(), choice(true, &["x"])),
    ]);
    let a = create(&d.0, ProfileInput { plugins: Some(both), ..input("A", "keep") }, "t").unwrap();
    let b = create(&d.0, input("B", ""), "t").unwrap();
    update(
      &d.0,
      DEFAULT_PROFILE,
      ProfileInput {
        plugins: Some(PluginSelection::from([("acme".to_string(), choice(true, &[]))])),
        ..input("AION", "")
      },
      "t",
    )
    .unwrap();

    remove_plugin_references(&d.0, "acme").unwrap();

    let after = get(&d.0, &a.slug).unwrap();
    assert_eq!(after.plugins, PluginSelection::from([("aion".to_string(), choice(true, &[]))]));
    assert_eq!(after.instructions, "keep");
    assert_eq!(get(&d.0, &b.slug).unwrap().plugins, default_plugins());
    assert!(get(&d.0, DEFAULT_PROFILE).unwrap().plugins.is_empty());
    // A fresh install without any agent folder is a no-op.
    remove_plugin_references(&Data::new().0, "acme").unwrap();
  }

  /// Source that offers one server per enabled plugin, as references.
  struct FakeServers;

  impl SkillSource for FakeServers {
    fn active_skills(&self, _: &Path, _: &PluginSelection) -> Result<Vec<ActiveSkill>> {
      Ok(Vec::new())
    }
    fn active_servers(&self, _: &Path, selection: &PluginSelection) -> Result<Vec<ServerRef>> {
      Ok(
        selection
          .iter()
          .filter(|(_, c)| c.enabled)
          .map(|(id, _)| ServerRef { plugin: id.clone(), server: "srv".into() })
          .collect(),
      )
    }
  }

  /// Scenario: activating also records which agent is active and the server references (never
  /// anything else), so the shell can find the agent's approvals when pi asks for its servers.
  #[test]
  fn activate_writes_the_agent_and_server_references() {
    let d = Data::new();
    let sel = PluginSelection::from([("acme".to_string(), PluginChoice::new(true))]);
    let p = create(&d.0, ProfileInput { plugins: Some(sel), ..input("Uno", "") }, "t").unwrap();
    activate_with(&d.0, &p.slug, &FakeServers).unwrap();
    let v: Value =
      serde_json::from_str(&std::fs::read_to_string(layout::active_plugins_file(&d.0)).unwrap())
        .unwrap();
    assert_eq!(v["agent"], p.slug.as_str());
    assert_eq!(v["servers"], serde_json::json!([{"plugin": "acme", "server": "srv"}]));
  }

  /// Scenario: cards written before servers existed still load, and the new fields stay out of the
  /// file while they are empty.
  #[test]
  fn old_plugin_choices_load_without_server_fields() {
    let c: PluginChoice =
      serde_json::from_str(r#"{"enabled":true,"disabledSkills":["a"]}"#).unwrap();
    assert!(c.disabled_servers.is_empty() && c.allowed_tools.is_empty());
    let text = serde_json::to_string(&c).unwrap();
    assert!(!text.contains("disabledServers") && !text.contains("allowedTools"));
    let c = PluginChoice { allowed_tools: vec!["web/search".into()], ..PluginChoice::new(true) };
    assert!(serde_json::to_string(&c).unwrap().contains("\"allowedTools\":[\"web/search\"]"));
  }

  /// Scenario: tools allowed for ever by an earlier version stay valid, and a plugin update revokes
  /// them for every agent without touching other choices.
  #[test]
  fn allowed_tools_can_be_revoked_everywhere() {
    let d = Data::new();
    let sel = PluginSelection::from([
      (
        "acme".to_string(),
        PluginChoice { allowed_tools: vec!["web/search".into()], ..choice(true, &["x"]) },
      ),
      (
        "other".to_string(),
        PluginChoice { allowed_tools: vec!["s/t".into()], ..PluginChoice::new(true) },
      ),
    ]);
    let a =
      create(&d.0, ProfileInput { plugins: Some(sel.clone()), ..input("A", "") }, "t").unwrap();
    let b = create(&d.0, ProfileInput { plugins: Some(sel), ..input("B", "") }, "t").unwrap();
    assert_eq!(plugin_choices(&d.0, &a.slug)["acme"].allowed_tools, ["web/search"]);

    revoke_allowed_tools(&d.0, "acme").unwrap();
    let after = plugin_choices(&d.0, &a.slug);
    assert!(after["acme"].allowed_tools.is_empty());
    // Other choices of the same plugin and other plugins are kept.
    assert_eq!(after["acme"].disabled_skills, ["x"]);
    assert_eq!(after["other"].allowed_tools, ["s/t"]);
    assert!(plugin_choices(&d.0, &b.slug)["acme"].allowed_tools.is_empty());
  }
}

#[cfg(test)]
mod look_tests {
  use super::*;

  /// Temporary app data folder, removed when the test ends.
  struct Data(std::path::PathBuf);
  impl Data {
    fn new() -> Self {
      let dir = std::env::temp_dir().join(format!("aion-look-{}", uuid::Uuid::new_v4()));
      std::fs::create_dir_all(&dir).unwrap();
      Self(dir)
    }
  }
  impl Drop for Data {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  fn input(name: &str) -> ProfileInput {
    ProfileInput { name: name.into(), ..Default::default() }
  }

  fn look(color: &str, symbol: &str) -> ProfileInput {
    ProfileInput { color: Some(color.into()), symbol: Some(symbol.into()), ..input("Look") }
  }

  /// Scenario: an agent saved before colours existed loads with neither, and the card stays free of them.
  #[test]
  fn old_cards_have_no_look() {
    let d = Data::new();
    let p = create(&d.0, input("Vecchio"), "t1").unwrap();
    assert_eq!((p.color, p.symbol), (None, None));
    let json =
      std::fs::read_to_string(layout::agent_dir(&d.0, &p.slug).unwrap().join(META_FILE)).unwrap();
    assert!(!json.contains("color") && !json.contains("symbol"));
    let built = get(&d.0, DEFAULT_PROFILE).unwrap();
    assert_eq!((built.color, built.symbol), (None, None));
  }

  /// Scenario: colour and symbol survive a save and a reload, and a later input without them keeps them.
  #[test]
  fn look_round_trips_and_is_kept_when_omitted() {
    let d = Data::new();
    let p = create(&d.0, look("blue", "mail"), "t1").unwrap();
    assert_eq!((p.color.as_deref(), p.symbol.as_deref()), (Some("blue"), Some("mail")));
    let kept = update(&d.0, &p.slug, input("Rinominato"), "t2").unwrap();
    assert_eq!((kept.color.as_deref(), kept.symbol.as_deref()), (Some("blue"), Some("mail")));
    let changed = update(&d.0, &p.slug, look("plum", "code"), "t3").unwrap();
    assert_eq!((changed.color.as_deref(), changed.symbol.as_deref()), (Some("plum"), Some("code")));
    assert_eq!(get(&d.0, &p.slug).unwrap().color.as_deref(), Some("plum"));
  }

  /// Scenario: values outside the closed lists (CSS, SVG, unknown ids) are refused on save.
  #[test]
  fn invalid_look_is_refused() {
    let d = Data::new();
    for (c, s) in [("#ff0000", "bot"), ("red", "<svg/>"), ("pink", "bot"), ("red", "")] {
      let err = create(&d.0, look(c, s), "t").unwrap_err();
      assert_eq!(err.code, "profile_invalid_look", "{c} {s}");
    }
    assert!(list(&d.0).unwrap().len() == 1);
  }

  /// Scenario: an id written by a newer release that this one cannot draw reads as "never chosen"
  /// and is not lost from the file.
  #[test]
  fn unknown_stored_look_reads_as_default() {
    let d = Data::new();
    let p = create(&d.0, look("red", "bot"), "t1").unwrap();
    let file = layout::agent_dir(&d.0, &p.slug).unwrap().join(META_FILE);
    let mut json: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    json["color"] = serde_json::json!("turquoise");
    std::fs::write(&file, json.to_string()).unwrap();
    let got = get(&d.0, &p.slug).unwrap();
    assert_eq!((got.color, got.symbol.as_deref()), (None, Some("bot")));
  }

  /// Scenario: the look is presentation only; it never enters the instructions pi receives.
  #[test]
  fn look_does_not_reach_the_model() {
    let d = Data::new();
    let p =
      create(&d.0, ProfileInput { instructions: "Be brief.".into(), ..look("green", "leaf") }, "t")
        .unwrap();
    assert_eq!(read_instructions(&d.0, &p.slug).unwrap(), "Be brief.");
  }
}
