//! Installed plugins and the user's own skills: registry, listing, skill CRUD, uninstall and the
//! computation of the skills active for an agent.
//!
//! Role: persistent side of the `plugins` module. The registry `<data>/plugins/installed.json`
//! records what was imported (version, origin, hash, date); the plugin folders hold the content.
//! The built-in plugins are written by the shell at startup (`plugins_builtin.rs`) and
//! are listed when their folder exists; `personal` always exists, as the home of the user's skills.
//!
//! Also decides which MCP servers an agent has ([`active_servers`], by reference) and resolves
//! those references into pi's config ([`resolve_refs`]) when pi asks for them.
//!
//! Every function takes the app data folder, so the tests run without Tauri.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::launch;
use super::manifest::{self, FoundSkill, Loaded};
use super::mcp::{self, Problem, ServerDef};
use super::skill::{self, SkillInput};
use super::{
  AION_PLUGIN, Kind, Origin, PERSONAL_PLUGIN, PluginInfo, SkillContent, SkillSummary, config,
};
use crate::layout;
use crate::plugins_builtin::is_builtin;
use crate::profiles::{ActiveSkill, PluginSelection, ServerRef};
use crate::secrets::KeyStore;
use crate::store::{Result, StoreError};

/// One entry of `installed.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
  pub version: String,
  pub origin: String,
  /// Hash of the plugin's files at install time (hex SHA-256); lets a future catalogue verify it.
  pub sha256: String,
  /// Install time, Unix seconds.
  pub installed_at: u64,
  /// Where a downloaded plugin came from (GitHub repository and commit, marketplace); absent for
  /// a folder or zip picked by hand. Phase 4 (updates) compares it with the marketplace.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub source: Option<PluginSource>,
}

/// The GitHub origin of a downloaded plugin, as recorded at install time and shown by the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSource {
  /// Id of the marketplace it was installed from; absent for a pasted GitHub link.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub marketplace: Option<String>,
  /// `owner/name` on GitHub.
  pub repo: String,
  /// Full commit SHA that was downloaded.
  pub commit: String,
  /// Folder of the plugin inside the repository, empty for the root.
  #[serde(default)]
  pub path: String,
}

/// Content of `installed.json`.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Registry {
  #[serde(default)]
  pub plugins: BTreeMap<String, Installed>,
}

/// Writes `text` to `path` through a temporary file, so a crash never leaves half a file.
pub fn write_atomic(path: &Path, text: &str) -> Result<()> {
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent)?;
  }
  let mut tmp = path.as_os_str().to_owned();
  tmp.push(".tmp");
  std::fs::write(&tmp, text)?;
  std::fs::rename(&tmp, path)?;
  Ok(())
}

/// Seconds since the Unix epoch.
pub fn now_secs() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0)
}

/// Reads the registry. A missing or damaged file means "nothing registered": the folders on disk
/// stay the source of truth for what exists, the registry only adds details.
pub fn read_registry(data: &Path) -> Registry {
  std::fs::read_to_string(layout::plugins_installed_file(data))
    .ok()
    .and_then(|t| serde_json::from_str(&t).ok())
    .unwrap_or_default()
}

/// Saves the registry atomically.
pub fn write_registry(data: &Path, registry: &Registry) -> Result<()> {
  write_atomic(&layout::plugins_installed_file(data), &serde_json::to_string_pretty(registry)?)
}

/// Origin of plugin `id`: the reserved ids have fixed origins, everything else was imported.
fn origin_of(id: &str) -> Origin {
  match id {
    id if is_builtin(id) => Origin::Builtin,
    PERSONAL_PLUGIN => Origin::Personal,
    _ => Origin::Import,
  }
}

/// What the folder `id` is for the user (see [`Kind`]).
///
/// `personal` is the home of lone skills. A folder with no manifest name, no skills and at least one
/// server is what `import::inspect_mcp` creates for a server typed in by the user, so it counts as a
/// single service; anything else (including a plugin whose manifest brings only servers) is a plugin.
/// Derived from content so that folders installed before this field existed classify the same way.
fn kind_of(id: &str, loaded: &Loaded) -> Kind {
  if id == PERSONAL_PLUGIN {
    Kind::Skills
  } else if loaded.name.is_none() && loaded.skills.is_empty() && !loaded.mcp_servers.is_empty() {
    Kind::Server
  } else {
    Kind::Plugin
  }
}

/// Ids of the plugins present, in display order: `aion`, `personal`, then the others by name.
fn plugin_ids(data: &Path) -> Vec<String> {
  let mut others: Vec<String> = std::fs::read_dir(layout::plugins_root(data))
    .into_iter()
    .flatten()
    .filter_map(|e| e.ok())
    .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
    .filter_map(|e| e.file_name().into_string().ok())
    // `.staging` is not a valid id; `aion` and `personal` are placed first below.
    .filter(|n| crate::store::is_safe_id(n) && n != AION_PLUGIN && n != PERSONAL_PLUGIN)
    .collect();
  others.sort();
  let mut ids = Vec::new();
  if layout::plugin_dir(data, AION_PLUGIN).is_ok_and(|d| d.is_dir()) {
    ids.push(AION_PLUGIN.to_string());
  }
  ids.push(PERSONAL_PLUGIN.to_string());
  ids.extend(others);
  ids
}

/// Builds the UI description of a loaded plugin.
pub fn info_from(id: &str, loaded: &Loaded, version_fallback: &str) -> PluginInfo {
  let display = loaded.display_name.clone().filter(|_| is_builtin(id));
  PluginInfo {
    id: id.to_string(),
    name: display.or_else(|| loaded.name.clone()).unwrap_or_else(|| id.to_string()),
    version: if loaded.version.is_empty() {
      version_fallback.to_string()
    } else {
      loaded.version.clone()
    },
    description: loaded.description.clone(),
    origin: origin_of(id),
    kind: kind_of(id, loaded),
    skills: loaded
      .skills
      .iter()
      .map(|s| SkillSummary {
        name: s.name.clone(),
        title: s.title.clone(),
        description: s.description.clone(),
      })
      .collect(),
    mcp_servers: loaded.mcp_servers.iter().map(mcp::info_of).collect(),
    config_fields: loaded.config_fields.clone(),
    unsupported: loaded.unsupported.clone(),
    // Needs the folder, which `Loaded` does not carry: the callers that have it set the flag.
    has_scripts: false,
    // Known from the registry, which `Loaded` does not carry: `info` fills it.
    source: None,
    // Saved with the plugin's settings: `info` fills it.
    permission: Default::default(),
    error: None,
  }
}

/// Description of plugin `id`; a damaged plugin yields an entry with `error` set instead of
/// failing, so one broken import never hides the rest of the list.
fn info(data: &Path, id: &str, registry: &Registry) -> Result<PluginInfo> {
  let root = layout::plugin_dir(data, id)?;
  let version = registry.plugins.get(id).map(|i| i.version.as_str()).unwrap_or("");
  let source = registry.plugins.get(id).and_then(|i| i.source.clone());
  match manifest::load(&root) {
    Ok(loaded) => {
      let mut plugin = info_from(id, &loaded, version);
      plugin.has_scripts = super::import::folder_has_scripts(&root);
      plugin.source = source;
      plugin.permission = config::rule(data, id);
      // Installed, so the user may have changed what a server runs or calls.
      plugin.mcp_servers = loaded.mcp_servers.iter().map(|d| launch::info(data, id, d)).collect();
      Ok(plugin)
    }
    Err(e) => Ok(PluginInfo {
      id: id.to_string(),
      name: id.to_string(),
      version: version.to_string(),
      description: String::new(),
      origin: origin_of(id),
      // Unreadable: nothing tells a lone server from a plugin, only the reserved id is known.
      kind: if id == PERSONAL_PLUGIN { Kind::Skills } else { Kind::Plugin },
      skills: Vec::new(),
      mcp_servers: Vec::new(),
      config_fields: Vec::new(),
      unsupported: Vec::new(),
      has_scripts: false,
      source,
      permission: config::rule(data, id),
      error: Some(e.message),
    }),
  }
}

/// All plugins present on disk.
pub fn list(data: &Path) -> Result<Vec<PluginInfo>> {
  let registry = read_registry(data);
  plugin_ids(data).iter().map(|id| info(data, id, &registry)).collect()
}

/// One plugin. Errors: `plugin_not_found`.
pub fn get(data: &Path, id: &str) -> Result<PluginInfo> {
  if !plugin_ids(data).iter().any(|p| p == id) {
    return Err(StoreError::new("plugin_not_found", format!("plugin {id} is not installed")));
  }
  info(data, id, &read_registry(data))
}

/// Deletes the OAuth tokens (keychain) of every server `servers` declares for plugin `id`.
pub fn forget_oauth(oauth: &dyn KeyStore, id: &str, servers: &[ServerDef]) -> Result<()> {
  for def in servers {
    oauth.delete(&mcp::pi_name(id, &def.name)).map_err(|e| StoreError::new("keychain", e))?;
  }
  Ok(())
}

/// Removes an imported plugin: its folder, its registry entry and everything it saved (entered
/// values, secrets, OAuth tokens, data folder).
///
/// The built-in and personal plugins cannot be removed. The agents' references go first: if removing
/// the files then fails, the plugin is merely off everywhere, while the opposite order could leave a
/// reference that silently re-enables third-party code after a reinstall. `secrets` and `oauth` are
/// the keychain stores of plugin values and of MCP tokens.
pub fn uninstall(
  data: &Path,
  secrets: &dyn KeyStore,
  oauth: &dyn KeyStore,
  id: &str,
) -> Result<()> {
  if is_builtin(id) || id == PERSONAL_PLUGIN {
    return Err(StoreError::new("plugin_builtin", "this plugin cannot be removed"));
  }
  let root = layout::plugin_dir(data, id)?;
  if !root.is_dir() {
    return Err(StoreError::new("plugin_not_found", format!("plugin {id} is not installed")));
  }
  // Read the servers before the folder disappears: their names are the keys of the saved tokens.
  let servers = manifest::load(&root).map(|l| l.mcp_servers).unwrap_or_default();
  crate::profiles::remove_plugin_references(data, id)?;
  forget_oauth(oauth, id, &servers)?;
  config::remove_all(data, secrets, id)?;
  std::fs::remove_dir_all(&root)?;
  let mut registry = read_registry(data);
  if registry.plugins.remove(id).is_some() {
    write_registry(data, &registry)?;
  }
  Ok(())
}

// --- the user's own skills ---------------------------------------------------------------------

/// `<data>/plugins/personal/skills/<name>/SKILL.md`, after validating the name.
fn personal_file(data: &Path, name: &str) -> Result<std::path::PathBuf> {
  if !skill::is_valid_name(name) {
    return Err(StoreError::new("skill_name_invalid", "invalid skill name"));
  }
  Ok(layout::personal_skills_dir(data).join(name).join("SKILL.md"))
}

/// Creates a personal skill. Errors: those of [`skill::validate_input`], `skill_exists`.
pub fn skill_create(data: &Path, input: &SkillInput) -> Result<SkillInput> {
  skill::validate_input(input)?;
  let file = personal_file(data, &input.name)?;
  if file.parent().is_some_and(|d| d.exists()) {
    return Err(StoreError::new(
      "skill_exists",
      format!("a skill called {} already exists", input.name),
    ));
  }
  write_atomic(&file, &skill::render_input(None, input)?)?;
  skill_get(data, &input.name)
}

/// Reads a personal skill for the editor. Errors: `skill_not_found`.
pub fn skill_get(data: &Path, name: &str) -> Result<SkillInput> {
  let file = personal_file(data, name)?;
  let text = std::fs::read_to_string(&file)
    .map_err(|_| StoreError::new("skill_not_found", format!("skill {name} not found")))?;
  let parsed = skill::parse(&text)?;
  let (name, description) = skill::read_meta(&parsed, name)?;
  Ok(SkillInput { name, description, body: parsed.body.trim_end().to_string() })
}

/// Reads one skill of any plugin (built-in, personal or imported) for the reader, read-only.
///
/// Both arguments come from the WebView, so neither is ever turned into a path: the plugin id must
/// pass the safe-id rule, and the skill is found by *name* among the skills the manifest loader
/// discovered (which never follows links), then its file is confirmed to sit inside the plugin
/// folder. Errors: `invalid_id`, `skill_name_invalid`, `plugin_not_found`, `skill_not_found`, plus
/// the load errors of a damaged plugin.
pub fn plugin_skill_get(data: &Path, plugin_id: &str, skill_name: &str) -> Result<SkillContent> {
  if !skill::is_valid_name(skill_name) {
    return Err(StoreError::new("skill_name_invalid", "invalid skill name"));
  }
  let root = layout::plugin_dir(data, plugin_id)?;
  if !root.is_dir() {
    return Err(StoreError::new("plugin_not_found", format!("plugin {plugin_id} not found")));
  }
  skill_in_root(&root, skill_name)
}

/// Skill `skill_name` of the plugin folder `root`, found by name among the skills the manifest
/// loader discovered and confirmed to sit inside `root`. Shared by installed plugins
/// ([`plugin_skill_get`]) and staged imports (`import::staged_skill_get`). The caller validates the
/// name. Errors: `skill_not_found`, plus the load errors of a damaged plugin.
pub fn skill_in_root(root: &Path, skill_name: &str) -> Result<SkillContent> {
  let root = root.to_path_buf();
  let loaded = manifest::load(&root)?;
  let found = loaded
    .skills
    .iter()
    .find(|s| s.name == skill_name)
    .ok_or_else(|| StoreError::new("skill_not_found", format!("skill {skill_name} not found")))?;
  let file = layout::resolve_inside(&root, &found.file)?;
  let source = std::fs::read_to_string(&file)?;
  let parsed = skill::parse(&source)?;
  Ok(SkillContent {
    name: found.name.clone(),
    title: found.title.clone(),
    description: found.description.clone(),
    body: parsed.body.trim_end().to_string(),
    source,
  })
}

/// Saves a personal skill, keeping the frontmatter fields the editor does not know and the other
/// files of the skill folder (scripts). The name cannot change: it is the folder, and agents
/// refer to the skill by it. Errors: those of [`skill::validate_input`], `skill_not_found`.
pub fn skill_update(data: &Path, input: &SkillInput) -> Result<SkillInput> {
  skill::validate_input(input)?;
  let file = personal_file(data, &input.name)?;
  let existing = std::fs::read_to_string(&file)
    .map_err(|_| StoreError::new("skill_not_found", format!("skill {} not found", input.name)))?;
  write_atomic(&file, &skill::render_input(Some(&existing), input)?)?;
  skill_get(data, &input.name)
}

/// Deletes a personal skill and its folder. Errors: `skill_not_found`.
pub fn skill_delete(data: &Path, name: &str) -> Result<()> {
  let file = personal_file(data, name)?;
  let dir = file.parent().expect("a skill file has a parent");
  if !file.is_file() {
    return Err(StoreError::new("skill_not_found", format!("skill {name} not found")));
  }
  std::fs::remove_dir_all(dir)?;
  Ok(())
}

// --- active skills -------------------------------------------------------------------------------

/// Skills the agent with `selection` may use, in display order.
///
/// Rules: a plugin missing from `selection` is off, as the agent editor shows it (an agent that
/// never chose arrives here with `profiles::default_plugins`, i.e. `aion` on); an enabled plugin offers
/// all its skills except the ones listed in `disabledSkills` (so a skill added by an update is on
/// by itself) and the ones that ask not to be shown to the model; `personal` skills keep their
/// bare name, the others are `plugin:skill`. A damaged plugin is skipped: it must not stop a chat.
pub fn active_skills(data: &Path, selection: &PluginSelection) -> Vec<ActiveSkill> {
  let mut out = Vec::new();
  for id in plugin_ids(data) {
    let Some(choice) = selection.get(&id).filter(|c| c.enabled) else { continue };
    let Ok(root) = layout::plugin_dir(data, &id) else { continue };
    let Ok(loaded) = manifest::load(&root) else { continue };
    // The browser skill only makes sense with the browser tools: hidden when IT turned them off.
    let browser_off = id == crate::plugins_builtin::BUILTIN_PLUGIN_ID
      && !crate::browser::managed::browser_enabled();
    let offered = |s: &&FoundSkill| {
      !s.hidden
        && !choice.disabled_skills.contains(&s.name)
        && !(browser_off && s.name == crate::browser::mcp::SERVER_NAME)
    };
    for s in loaded.skills.iter().filter(offered) {
      let name = if id == PERSONAL_PLUGIN { s.name.clone() } else { format!("{id}:{}", s.name) };
      out.push(ActiveSkill {
        name,
        description: s.description.clone(),
        file_path: s.file.to_string_lossy().into_owned(),
      });
    }
  }
  out
}

// --- active MCP servers ------------------------------------------------------------------------

/// MCP servers the agent with `selection` may use, by reference, in display order.
///
/// Same rules as [`active_skills`]: a plugin missing from `selection` or switched off offers nothing,
/// a server listed in `disabledServers` is skipped, a damaged plugin is skipped. Unsupported servers
/// are still referenced: resolving them reports why they cannot run, which the chat then shows.
pub fn active_servers(data: &Path, selection: &PluginSelection) -> Vec<ServerRef> {
  let mut out = Vec::new();
  for id in plugin_ids(data) {
    let Some(choice) = selection.get(&id).filter(|c| c.enabled) else { continue };
    let Ok(root) = layout::plugin_dir(data, &id) else { continue };
    let Ok(loaded) = manifest::load(&root) else { continue };
    for def in loaded.mcp_servers.iter().filter(|d| !choice.disabled_servers.contains(&d.name)) {
      out.push(ServerRef { plugin: id.clone(), server: def.name.clone() });
    }
  }
  out
}

/// The installed server whose pi name is `pi_name`, if any.
///
/// The extension inside pi only knows pi names (`plugin_<plugin>_<server>`); the shell maps them
/// back to a plugin and a server itself, so a request can never name a keychain entry or a
/// plugin that does not exist.
pub fn find_by_pi_name(data: &Path, pi_name: &str) -> Option<ServerRef> {
  for id in plugin_ids(data) {
    let Ok(root) = layout::plugin_dir(data, &id) else { continue };
    let Ok(loaded) = manifest::load(&root) else { continue };
    if let Some(def) = loaded.mcp_servers.iter().find(|d| mcp::pi_name(&id, &d.name) == pi_name) {
      return Some(ServerRef { plugin: id.clone(), server: def.name.clone() });
    }
  }
  None
}

/// One referenced server after resolution.
#[derive(Debug, Clone)]
pub struct ActiveServer {
  pub plugin: String,
  /// Name in the plugin's `.mcp.json`.
  pub server: String,
  /// Name pi knows it by.
  pub pi_name: String,
  /// pi's config, or why the server cannot start.
  pub outcome: std::result::Result<serde_json::Value, Problem>,
}

/// Resolves `refs` for a chat working in `project_dir`.
///
/// `secrets` is the keychain store of plugin values; `blank_env` the variables to blank in local
/// servers (see `mcp::Context`). A reference to something that vanished or is unreadable becomes a
/// problem entry rather than an error, and two servers whose pi names would collide (names that
/// differ only by `-` / `_` are the same to pi) cannot both start: the later one gets `name_clash`.
pub fn resolve_refs(
  data: &Path,
  refs: &[ServerRef],
  project_dir: Option<&str>,
  blank_env: &[String],
  secrets: &dyn KeyStore,
) -> Vec<ActiveServer> {
  let mut out: Vec<ActiveServer> = Vec::new();
  for r in refs {
    let pi_name = mcp::pi_name(&r.plugin, &r.server);
    let outcome = resolve_one(data, r, project_dir, blank_env, secrets).map(|res| res.config);
    out.push(ActiveServer { plugin: r.plugin.clone(), server: r.server.clone(), pi_name, outcome });
  }
  let mut seen = std::collections::HashSet::new();
  for server in &mut out {
    if !seen.insert(mcp::name_key(&server.pi_name)) {
      server.outcome = Err(Problem { code: "name_clash".into(), detail: server.pi_name.clone() });
    }
  }
  out
}

fn resolve_one(
  data: &Path,
  r: &ServerRef,
  project_dir: Option<&str>,
  blank_env: &[String],
  secrets: &dyn KeyStore,
) -> std::result::Result<mcp::Resolved, Problem> {
  let gone = || Problem { code: "server_not_found".into(), detail: r.server.clone() };
  let root = layout::plugin_dir(data, &r.plugin).map_err(|_| gone())?;
  let loaded = manifest::load(&root).map_err(|_| gone())?;
  let def = loaded.mcp_servers.iter().find(|d| d.name == r.server).ok_or_else(gone)?;
  let values = config::load_values(data, secrets, &r.plugin, &loaded.config_fields);
  let data_dir = layout::plugin_data_dir(data, &r.plugin).map_err(|_| gone())?;
  let ctx = mcp::Context {
    plugin_id: &r.plugin,
    root: &root,
    data_dir: &data_dir,
    project_dir,
    fields: &loaded.config_fields,
    values: &values,
    blank_env,
  };
  // The one place where a server gets its command: the user's change, if any, applies here.
  mcp::resolve(&ctx, &launch::effective(data, &r.plugin, def))
}

#[cfg(test)]
mod tests {
  use super::super::config::tests::Fake;
  use super::manifest::tests::{Tmp, skill_md, write};
  use super::*;
  use crate::profiles::{PluginChoice, default_plugins};

  fn input(name: &str) -> SkillInput {
    SkillInput { name: name.into(), description: format!("About {name}"), body: "Do it.".into() }
  }

  /// Scenario: create, read, update (keeping unknown fields and sibling files) and delete a
  /// personal skill; duplicates and missing skills report their codes.
  #[test]
  fn personal_skill_crud() {
    let d = Tmp::new("crud");
    skill_create(&d.0, &input("notes")).unwrap();
    assert_eq!(skill_create(&d.0, &input("notes")).unwrap_err().code, "skill_exists");
    // A field and a script that came from elsewhere must survive the edit.
    let file = d.0.join("plugins/personal/skills/notes/SKILL.md");
    let text = std::fs::read_to_string(&file).unwrap().replace("---\n\n", "license: MIT\n---\n\n");
    std::fs::write(&file, text).unwrap();
    write(&d.0, "plugins/personal/skills/notes/run.sh", "echo hi");
    let mut edit = input("notes");
    edit.description = "Changed".into();
    assert_eq!(skill_update(&d.0, &edit).unwrap().description, "Changed");
    assert!(std::fs::read_to_string(&file).unwrap().contains("license: MIT"));
    assert!(d.0.join("plugins/personal/skills/notes/run.sh").exists());
    assert_eq!(skill_update(&d.0, &input("ghost")).unwrap_err().code, "skill_not_found");
    skill_delete(&d.0, "notes").unwrap();
    assert_eq!(skill_get(&d.0, "notes").unwrap_err().code, "skill_not_found");
    assert_eq!(skill_delete(&d.0, "notes").unwrap_err().code, "skill_not_found");
  }

  /// Scenario: names that try to leave the skills folder are refused before touching the disk.
  #[test]
  fn personal_skill_names_cannot_escape() {
    let d = Tmp::new("escape");
    for bad in ["..", "../x", "a/b", ""] {
      assert_eq!(
        skill_create(&d.0, &input(bad)).unwrap_err().code,
        "skill_name_invalid",
        "{bad:?}"
      );
      assert_eq!(skill_delete(&d.0, bad).unwrap_err().code, "skill_name_invalid", "{bad:?}");
    }
  }

  /// Scenario: the reader returns body, source and title of a skill from a built-in-like, a
  /// personal and an imported plugin; the title falls back to the name without a `# ` heading.
  #[test]
  fn plugin_skill_get_reads_any_plugin() {
    let d = Tmp::new("read-any");
    write(&d.0, "plugins/aion/skills/docs/SKILL.md", &skill_md("docs"));
    write(
      &d.0,
      "plugins/personal/skills/mine/SKILL.md",
      "---\nname: mine\ndescription: d\n---\n\n# Mia skill\n\nTesto\n",
    );
    write(&d.0, "plugins/acme/skills/z/SKILL.md", &skill_md("z"));
    let a = plugin_skill_get(&d.0, "aion", "docs").unwrap();
    assert_eq!((a.title.as_str(), a.body.as_str()), ("docs", "Body of docs"));
    assert!(a.source.starts_with("---\nname: docs"));
    let p = plugin_skill_get(&d.0, "personal", "mine").unwrap();
    assert_eq!(p.title, "Mia skill");
    assert!(p.body.starts_with("# Mia skill"));
    assert_eq!(plugin_skill_get(&d.0, "acme", "z").unwrap().name, "z");
  }

  /// Scenario: unknown plugin or skill give stable codes, and a damaged plugin is an error.
  #[test]
  fn plugin_skill_get_reports_missing_things() {
    let d = Tmp::new("read-missing");
    write(&d.0, "plugins/aion/skills/docs/SKILL.md", &skill_md("docs"));
    write(&d.0, "plugins/broken/.claude-plugin/plugin.json", "{");
    assert_eq!(plugin_skill_get(&d.0, "ghost", "docs").unwrap_err().code, "plugin_not_found");
    assert_eq!(plugin_skill_get(&d.0, "aion", "nope").unwrap_err().code, "skill_not_found");
    assert!(plugin_skill_get(&d.0, "broken", "docs").is_err());
  }

  /// Scenario: neither argument can steer the read outside the plugin folder, whatever it holds.
  #[test]
  fn plugin_skill_get_cannot_escape() {
    let d = Tmp::new("read-escape");
    write(&d.0, "plugins/aion/skills/docs/SKILL.md", &skill_md("docs"));
    write(&d.0, "secret/skills/docs/SKILL.md", &skill_md("docs"));
    for bad in ["..", "../x", "a/b", "", "/etc/passwd", "..\\x", "Docs", "-x"] {
      assert_eq!(
        plugin_skill_get(&d.0, "aion", bad).unwrap_err().code,
        "skill_name_invalid",
        "skill {bad:?}"
      );
    }
    for bad in ["..", "../secret", "a/b", "", "/etc", ".staging", "aion/../../secret"] {
      assert_eq!(
        plugin_skill_get(&d.0, bad, "docs").unwrap_err().code,
        "invalid_id",
        "plugin {bad:?}"
      );
    }
  }

  /// Scenario: a skill folder that is a symlink to a folder outside the plugin is never served.
  #[cfg(unix)]
  #[test]
  fn plugin_skill_get_ignores_symlinked_skill() {
    let d = Tmp::new("read-link");
    write(&d.0, "outside/evil/SKILL.md", &skill_md("evil"));
    write(&d.0, "plugins/acme/skills/z/SKILL.md", &skill_md("z"));
    std::os::unix::fs::symlink(d.0.join("outside/evil"), d.0.join("plugins/acme/skills/evil"))
      .unwrap();
    assert_eq!(plugin_skill_get(&d.0, "acme", "evil").unwrap_err().code, "skill_not_found");
  }

  /// Scenario: the plugin list carries skill titles and the scripts flag.
  #[test]
  fn list_reports_titles_and_scripts() {
    let d = Tmp::new("titles");
    write(&d.0, "plugins/acme/skills/z/SKILL.md", "---\nname: z\ndescription: d\n---\n# Zeta\n");
    write(&d.0, "plugins/acme/skills/z/run.sh", "echo");
    write(&d.0, "plugins/clean/skills/c/SKILL.md", &skill_md("c"));
    let infos = list(&d.0).unwrap();
    let acme = infos.iter().find(|p| p.id == "acme").unwrap();
    assert_eq!(acme.skills[0].title, "Zeta");
    assert!(acme.has_scripts);
    let clean = infos.iter().find(|p| p.id == "clean").unwrap();
    assert_eq!(clean.skills[0].title, "c");
    assert!(!clean.has_scripts);
  }

  /// Scenario: the list always has `personal`, shows `aion` when present, and keeps a damaged
  /// plugin as an entry with an error.
  #[test]
  fn list_orders_plugins_and_reports_damaged_ones() {
    let d = Tmp::new("list");
    write(&d.0, "plugins/aion/skills/docs/SKILL.md", &skill_md("docs"));
    write(&d.0, "plugins/zeta/skills/z/SKILL.md", &skill_md("z"));
    write(&d.0, "plugins/broken/.claude-plugin/plugin.json", "{");
    let infos = list(&d.0).unwrap();
    let ids: Vec<_> = infos.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["aion", "personal", "broken", "zeta"]);
    assert!(matches!(infos[0].origin, Origin::Builtin));
    assert!(infos[2].error.is_some() && infos[3].error.is_none());
    assert_eq!(get(&d.0, "ghost").unwrap_err().code, "plugin_not_found");
  }

  /// Scenario: the kind tells real plugins from the personal container and from a lone server:
  /// built-in and manifest plugins (even one that only brings servers) are plugins, `personal` is
  /// skills, a manifest-less folder with only `.mcp.json` is a server, a damaged one stays a plugin.
  #[test]
  fn kind_separates_plugins_skills_and_lone_servers() {
    let d = Tmp::new("kind");
    write(&d.0, "plugins/aion/skills/docs/SKILL.md", &skill_md("docs"));
    write(&d.0, "plugins/lone/.mcp.json", r#"{"mcpServers":{"lone":{"url":"https://a/mcp"}}}"#);
    write(&d.0, "plugins/named/.claude-plugin/plugin.json", r#"{"name":"named"}"#);
    write(&d.0, "plugins/named/.mcp.json", r#"{"mcpServers":{"s":{"url":"https://a/mcp"}}}"#);
    write(&d.0, "plugins/broken/.claude-plugin/plugin.json", "{");
    let kinds: Vec<_> = list(&d.0).unwrap().into_iter().map(|p| (p.id, p.kind)).collect();
    assert_eq!(
      kinds,
      [
        ("aion".to_string(), Kind::Plugin),
        ("personal".to_string(), Kind::Skills),
        ("broken".to_string(), Kind::Plugin),
        ("lone".to_string(), Kind::Server),
        ("named".to_string(), Kind::Plugin),
      ]
    );
  }

  /// Scenario: uninstall removes folder and registry entry, and refuses reserved plugins.
  #[test]
  fn uninstall_removes_plugin_and_registry_entry() {
    let d = Tmp::new("uninstall");
    write(&d.0, "plugins/acme/skills/a/SKILL.md", &skill_md("a"));
    let mut reg = Registry::default();
    reg.plugins.insert(
      "acme".into(),
      Installed {
        version: "1".into(),
        origin: "import".into(),
        sha256: "x".into(),
        installed_at: 1,
        source: None,
      },
    );
    write_registry(&d.0, &reg).unwrap();
    uninstall(&d.0, &Fake::default(), &Fake::default(), "acme").unwrap();
    assert!(!d.0.join("plugins/acme").exists());
    assert!(read_registry(&d.0).plugins.is_empty());
    assert_eq!(
      uninstall(&d.0, &Fake::default(), &Fake::default(), "acme").unwrap_err().code,
      "plugin_not_found"
    );
    for id in ["aion", "personal"] {
      assert_eq!(
        uninstall(&d.0, &Fake::default(), &Fake::default(), id).unwrap_err().code,
        "plugin_builtin"
      );
    }
    assert_eq!(
      uninstall(&d.0, &Fake::default(), &Fake::default(), "../x").unwrap_err().code,
      "invalid_id"
    );
  }

  /// Scenario: which skills an agent sees (default, disabled plugin, disabled skill, hidden
  /// skill, naming, damaged plugin).
  #[test]
  fn active_skills_follow_the_selection() {
    let d = Tmp::new("active");
    write(&d.0, "plugins/aion/skills/docs/SKILL.md", &skill_md("docs"));
    write(&d.0, "plugins/acme/skills/a/SKILL.md", &skill_md("a"));
    write(&d.0, "plugins/acme/skills/b/SKILL.md", &skill_md("b"));
    write(
      &d.0,
      "plugins/acme/skills/h/SKILL.md",
      "---\nname: h\ndescription: hidden\ndisable-model-invocation: true\n---\nx",
    );
    write(&d.0, "plugins/broken/.claude-plugin/plugin.json", "{");
    skill_create(&d.0, &input("mine")).unwrap();
    let names = |sel: &PluginSelection| -> Vec<String> {
      active_skills(&d.0, sel).into_iter().map(|s| s.name).collect()
    };
    // An agent that never chose: only aion. A plugin the agent does not mention is off, aion included.
    assert_eq!(names(&default_plugins()), ["aion:docs"]);
    assert!(names(&PluginSelection::new()).is_empty());
    let mut sel = default_plugins();
    sel.insert(
      "acme".to_string(),
      PluginChoice { disabled_skills: vec!["b".into()], ..PluginChoice::new(true) },
    );
    sel.insert("personal".to_string(), PluginChoice::new(true));
    sel.insert("broken".to_string(), PluginChoice::new(true));
    // aion is on by default, acme without `b` and without the hidden skill, personal bare.
    assert_eq!(names(&sel), ["aion:docs", "mine", "acme:a"]);
    sel.insert("aion".to_string(), PluginChoice::new(false));
    assert_eq!(names(&sel), ["mine", "acme:a"]);
    // Every entry points at a real SKILL.md.
    assert!(active_skills(&d.0, &sel).iter().all(|s| Path::new(&s.file_path).is_file()));
  }

  /// Writes plugin `acme` with a remote server needing a secret token and a second, local one.
  fn write_mcp_plugin(d: &Tmp) {
    write(
      &d.0,
      "plugins/acme/.claude-plugin/plugin.json",
      r#"{"name":"acme","version":"1.0.0","userConfig":{"token":{"type":"string","title":"Token","sensitive":true,"required":true}}}"#,
    );
    let cmd = std::env::current_exe().unwrap().to_string_lossy().replace('\\', "/");
    write(
      &d.0,
      "plugins/acme/.mcp.json",
      &format!(
        r#"{{"mcpServers":{{
          "web":{{"url":"https://api.example.com/mcp","headers":{{"Authorization":"Bearer ${{user_config.token}}"}}}},
          "local":{{"command":"{cmd}","args":["--x"]}}
        }}}}"#
      ),
    );
  }

  /// Scenario: which servers an agent gets (off plugin, disabled server, damaged plugin).
  #[test]
  fn active_servers_follow_the_selection() {
    let d = Tmp::new("servers");
    write_mcp_plugin(&d);
    write(&d.0, "plugins/broken/.claude-plugin/plugin.json", "{");
    let names = |sel: &PluginSelection| -> Vec<String> {
      active_servers(&d.0, sel).into_iter().map(|r| format!("{}/{}", r.plugin, r.server)).collect()
    };
    // Nothing chosen (aion only) and a plugin that is off offer no server.
    assert!(names(&default_plugins()).is_empty());
    let mut sel = PluginSelection::from([("acme".to_string(), PluginChoice::new(false))]);
    assert!(names(&sel).is_empty());
    sel.insert("acme".into(), PluginChoice::new(true));
    sel.insert("broken".into(), PluginChoice::new(true));
    assert_eq!(names(&sel), ["acme/local", "acme/web"]);
    sel.insert(
      "acme".into(),
      PluginChoice { disabled_servers: vec!["web".into()], ..PluginChoice::new(true) },
    );
    assert_eq!(names(&sel), ["acme/local"]);
  }

  /// Scenario: references are resolved with the values saved in the keychain; a missing required
  /// secret, a vanished server and a name clash are reported per server, never as a global error.
  #[test]
  fn references_resolve_with_saved_values_and_report_problems() {
    let d = Tmp::new("resolve");
    write_mcp_plugin(&d);
    let kc = Fake::default();
    let refs = vec![
      ServerRef { plugin: "acme".into(), server: "web".into() },
      ServerRef { plugin: "acme".into(), server: "local".into() },
      ServerRef { plugin: "acme".into(), server: "ghost".into() },
    ];
    let blank = vec!["OPENAI_API_KEY".to_string()];
    let out = resolve_refs(&d.0, &refs, Some("/work"), &blank, &kc);
    // The token was never entered: the remote server asks for it, the others are unaffected.
    let problem = out[0].outcome.as_ref().unwrap_err();
    assert_eq!((problem.code.as_str(), problem.detail.as_str()), ("missing_config", "token"));
    let local = out[1].outcome.as_ref().unwrap();
    assert_eq!(local["env"]["OPENAI_API_KEY"], serde_json::json!(""));
    assert_eq!(out[2].outcome.as_ref().unwrap_err().code, "server_not_found");
    assert_eq!(out[0].pi_name, "plugin_acme_web");

    // With the secret saved the header carries it (escaped for pi) and nothing is stored in clear.
    let fields = manifest::load(&d.0.join("plugins/acme")).unwrap().config_fields;
    let answer = BTreeMap::from([("token".to_string(), Some("t$k".to_string()))]);
    config::set(&d.0, &kc, "acme", &fields, &answer).unwrap();
    let web = &resolve_refs(&d.0, &refs[..1], None, &blank, &kc)[0];
    assert_eq!(web.outcome.as_ref().unwrap()["headers"]["Authorization"], "Bearer t$$k");

    // Two references whose pi names differ only by `-` / `_` cannot both run.
    write(&d.0, "plugins/a-b/.mcp.json", r#"{"mcpServers":{"c":{"url":"https://x.example/mcp"}}}"#);
    write(&d.0, "plugins/a_b/.mcp.json", r#"{"mcpServers":{"c":{"url":"https://y.example/mcp"}}}"#);
    let clash = vec![
      ServerRef { plugin: "a-b".into(), server: "c".into() },
      ServerRef { plugin: "a_b".into(), server: "c".into() },
    ];
    let out = resolve_refs(&d.0, &clash, None, &blank, &kc);
    assert!(out[0].outcome.is_ok());
    assert_eq!(out[1].outcome.as_ref().unwrap_err().code, "name_clash");
  }

  /// Scenario: the command the user typed is what pi gets, and the list shows it; the plugin's files
  /// do not change, and uninstalling forgets it.
  #[test]
  fn changed_command_reaches_pi() {
    let d = Tmp::new("resolve-launch");
    write_mcp_plugin(&d);
    let kc = Fake::default();
    let root = d.0.join("plugins/acme");
    let before = std::fs::read_to_string(root.join(".mcp.json")).unwrap();
    let loaded = manifest::load(&root).unwrap();
    let exe = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let typed = format!("\"{exe}\" --mine \"a b\"");
    let (servers, fields) = (&loaded.mcp_servers, &loaded.config_fields);
    launch::set(&d.0, "acme", servers, fields, "local", Some(&typed)).unwrap();
    let refs = [ServerRef { plugin: "acme".into(), server: "local".into() }];
    let out = resolve_refs(&d.0, &refs, Some("/work"), &[], &kc);
    let config = out[0].outcome.as_ref().unwrap();
    assert_eq!(config["command"], exe.as_str());
    assert_eq!(config["args"], serde_json::json!(["--mine", "a b"]));
    let listed = get(&d.0, "acme").unwrap();
    assert!(listed.mcp_servers.iter().any(|s| s.name == "local" && s.original.is_some()));
    assert_eq!(std::fs::read_to_string(root.join(".mcp.json")).unwrap(), before);
    uninstall(&d.0, &kc, &kc, "acme").unwrap();
    assert!(config::launch(&d.0, "acme", "local").is_none());
  }

  /// Scenario: uninstalling deletes the saved values, secrets, OAuth tokens, "always allow" choices
  /// and the data folder of the plugin, and leaves those of other plugins alone.
  #[test]
  fn uninstall_forgets_everything_the_plugin_saved() {
    let d = Tmp::new("uninstall-mcp");
    write_mcp_plugin(&d);
    write(
      &d.0,
      "plugins/other/.mcp.json",
      r#"{"mcpServers":{"s":{"url":"https://o.example/mcp"}}}"#,
    );
    let (secrets, oauth) = (Fake::default(), Fake::default());
    let fields = manifest::load(&d.0.join("plugins/acme")).unwrap().config_fields;
    let answer = BTreeMap::from([("token".to_string(), Some("secret".to_string()))]);
    config::set(&d.0, &secrets, "acme", &fields, &answer).unwrap();
    oauth.set("plugin_acme_web", "{\"access\":\"x\"}").unwrap();
    oauth.set("plugin_other_s", "{}").unwrap();
    secrets.set("other/k", "v").unwrap();
    write(&d.0, "plugins/.data/acme/cache.db", "x");
    uninstall(&d.0, &secrets, &oauth, "acme").unwrap();
    assert!(secrets.0.borrow().get("acme/token").is_none());
    assert!(oauth.0.borrow().get("plugin_acme_web").is_none());
    assert!(!d.0.join("plugins/.data/acme").exists());
    assert!(!layout::plugin_config_file(&d.0, "acme").unwrap().exists());
    // Another plugin's entries are untouched.
    assert!(oauth.0.borrow().contains_key("plugin_other_s"));
    assert!(secrets.0.borrow().contains_key("other/k"));
  }
}
