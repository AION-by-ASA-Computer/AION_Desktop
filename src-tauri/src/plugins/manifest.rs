//! Reads a plugin folder in Claude format: manifest, skills, MCP servers and ignored parts.
//!
//! Role: turns a folder (an installed plugin, a personal-skills folder or an import waiting in
//! staging) into a [`Loaded`] description. Everything is read defensively because the folder may
//! come from an untrusted archive: paths named by the manifest must stay inside the plugin, links
//! are never followed and values that would run a command are refused.
//!
//! Layout understood (see the Claude plugin docs): `.claude-plugin/plugin.json` (optional, only
//! `name` matters), `skills/<name>/SKILL.md`, extra skill paths from the manifest `skills` field, a
//! root `SKILL.md` (a plugin that is a single skill), `.mcp.json` / manifest `mcpServers` and the
//! manifest `userConfig` (values the user fills in for the MCP servers; see `mcp.rs`).
//! Other components (commands, agents, hooks, bin…) are only listed as unsupported.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use serde_json::Value;

use super::mcp::{self, ConfigField, ServerDef};
use super::skill;
use crate::store::{Result, StoreError};

/// Manifest location inside a plugin.
pub const MANIFEST_PATH: &str = ".claude-plugin/plugin.json";
/// Components of the Claude format this app does not run (yet). Listed to the user on import.
const UNSUPPORTED: &[&str] = &[
  "commands",
  "agents",
  "hooks",
  "output-styles",
  "workflows",
  "themes",
  "monitors",
  "bin",
  ".lsp.json",
];

/// One skill found in a plugin.
#[derive(Debug, Clone)]
pub struct FoundSkill {
  pub name: String,
  pub description: String,
  /// Display title (first `# ` heading of the body, else the name); see [`skill::title_of`].
  pub title: String,
  /// Absolute path of its `SKILL.md`.
  pub file: PathBuf,
  /// `disable-model-invocation`: never offered to the model.
  pub hidden: bool,
}

/// Result of reading a plugin folder.
#[derive(Debug, Clone)]
pub struct Loaded {
  /// Name from the manifest, if any.
  pub name: Option<String>,
  /// `displayName` of the manifest. Used only for the built-in plugins: an imported one could call
  /// itself like another product.
  pub display_name: Option<String>,
  pub version: String,
  pub description: String,
  pub skills: Vec<FoundSkill>,
  /// MCP servers declared, by name (the last declaration of a name wins), as written.
  pub mcp_servers: Vec<ServerDef>,
  /// Values the user must provide for the servers: declared `userConfig` plus implied fields.
  pub config_fields: Vec<ConfigField>,
  /// Components present in the folder that this app ignores.
  pub unsupported: Vec<String>,
  /// True when the only skill is a `SKILL.md` at the root, with no manifest or MCP servers: such a
  /// folder is a lone skill, which an import files under the user's own skills.
  pub single_root_skill: bool,
}

fn invalid(msg: impl Into<String>) -> StoreError {
  StoreError::new("plugin_invalid", msg)
}

/// Checks a path written in a manifest: it must start with `./`, have no `..` and no absolute part.
/// Returns it joined to `root`; links are checked later by the readers, which never follow them.
fn manifest_path(root: &Path, raw: &str) -> Result<PathBuf> {
  let rel = raw.strip_prefix("./").ok_or_else(|| {
    StoreError::new("plugin_unsafe_path", format!("path {raw:?} must start with ./"))
  })?;
  let ok = Path::new(rel).components().all(|c| matches!(c, Component::Normal(_)));
  if !ok {
    return Err(StoreError::new("plugin_unsafe_path", format!("path {raw:?} leaves the plugin")));
  }
  Ok(root.join(rel))
}

/// True for a real (non-link) directory.
fn is_real_dir(p: &Path) -> bool {
  std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
}

/// True for a real (non-link) file.
fn is_real_file(p: &Path) -> bool {
  std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file())
}

/// Reads one skill folder (`dir/SKILL.md`). `Ok(None)` when there is no `SKILL.md`.
fn read_skill(dir: &Path) -> Result<Option<FoundSkill>> {
  let file = dir.join("SKILL.md");
  if !is_real_file(&file) {
    return Ok(None);
  }
  let len = std::fs::metadata(&file)?.len() as usize;
  if len > skill::MAX_SKILL_FILE {
    return Err(StoreError::new("skill_invalid", format!("{} is too long", file.display())));
  }
  let text = std::fs::read_to_string(&file)?;
  let parsed = skill::parse(&text)?;
  let folder = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
  let (name, description) = skill::read_meta(&parsed, folder)?;
  let title = skill::title_of(&parsed.body, &name);
  Ok(Some(FoundSkill { name, description, title, file, hidden: parsed.hidden_from_model() }))
}

/// Skills in `dir`: `dir` itself when it holds a `SKILL.md`, otherwise each child folder that does.
fn scan_skills(dir: &Path, out: &mut Vec<FoundSkill>) -> Result<()> {
  if !is_real_dir(dir) {
    return Ok(());
  }
  if let Some(s) = read_skill(dir)? {
    out.push(s);
    return Ok(());
  }
  let mut children: Vec<PathBuf> = std::fs::read_dir(dir)?
    .filter_map(|e| e.ok())
    .map(|e| e.path())
    .filter(|p| is_real_dir(p))
    .collect();
  // Stable order: the list is shown to the user and to the model.
  children.sort();
  for child in children {
    if let Some(s) = read_skill(&child)? {
      out.push(s);
    }
  }
  Ok(())
}

/// Reads one MCP file (`.mcp.json` or the one named by the manifest): with or without the
/// `mcpServers` wrapper. Later declarations replace earlier ones of the same name.
fn read_servers(file: &Path, label: &str, into: &mut BTreeMap<String, ServerDef>) -> Result<()> {
  let v: Value = serde_json::from_str(&std::fs::read_to_string(file)?)
    .map_err(|e| invalid(format!("{label} is not valid JSON: {e}")))?;
  for def in mcp::parse_servers(v.get("mcpServers").unwrap_or(&v))? {
    into.insert(def.name.clone(), def);
  }
  Ok(())
}

/// Reads the plugin at `root`. `fallback_name` is the folder name, used when a skill has none.
///
/// Errors: `plugin_invalid` (unreadable manifest/MCP file), `plugin_unsafe_path` (a manifest path
/// leaving the plugin), `plugin_unsafe_mcp` (command-running value in a server), `skill_invalid`.
pub fn load(root: &Path) -> Result<Loaded> {
  let manifest_file = root.join(MANIFEST_PATH);
  let has_manifest = is_real_file(&manifest_file);
  let manifest: Value = if has_manifest {
    serde_json::from_str(&std::fs::read_to_string(&manifest_file)?)
      .map_err(|e| invalid(format!("plugin.json is not valid JSON: {e}")))?
  } else {
    Value::Null
  };
  let text = |key: &str| manifest.get(key).and_then(Value::as_str).unwrap_or("").to_string();

  // Skills: default folder, extra manifest paths, then a root SKILL.md.
  let mut skills = Vec::new();
  scan_skills(&root.join("skills"), &mut skills)?;
  let extra: Vec<&str> = match manifest.get("skills") {
    Some(Value::String(s)) => vec![s.as_str()],
    Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect(),
    _ => Vec::new(),
  };
  for raw in extra {
    scan_skills(&manifest_path(root, raw)?, &mut skills)?;
  }
  let had_folder_skills = !skills.is_empty();
  let root_skill = read_skill(root)?;
  let single_root_skill = root_skill.is_some()
    && !had_folder_skills
    && !has_manifest
    && !is_real_dir(&root.join("skills"))
    && !is_real_file(&root.join(".mcp.json"));
  if let Some(s) = root_skill {
    skills.push(s);
  }
  // The same file reached through two routes is one skill; two different skills with one name
  // would collide in the prompt.
  skills.sort_by(|a, b| a.file.cmp(&b.file));
  skills.dedup_by(|a, b| a.file == b.file);
  for (i, s) in skills.iter().enumerate() {
    if skills[..i].iter().any(|o| o.name == s.name) {
      return Err(invalid(format!("two skills are called {}", s.name)));
    }
  }

  // MCP servers: `.mcp.json` first, then the manifest field (which wins on a name clash).
  let mut servers: BTreeMap<String, ServerDef> = BTreeMap::new();
  let mcp_file = root.join(".mcp.json");
  if is_real_file(&mcp_file) {
    read_servers(&mcp_file, ".mcp.json", &mut servers)?;
  }
  match manifest.get("mcpServers") {
    Some(v @ Value::Object(_)) => {
      for def in mcp::parse_servers(v)? {
        servers.insert(def.name.clone(), def);
      }
    }
    Some(Value::String(path)) => {
      let file = manifest_path(root, path)?;
      if is_real_file(&file) {
        read_servers(&file, path, &mut servers)?;
      }
    }
    _ => {}
  }
  let mcp_servers: Vec<ServerDef> = servers.into_values().collect();
  let config_fields = mcp::config_fields(mcp::parse_user_config(&manifest), &mcp_servers);

  let unsupported = UNSUPPORTED
    .iter()
    .filter(|c| std::fs::symlink_metadata(root.join(c)).is_ok())
    .map(|c| c.to_string())
    .collect();

  Ok(Loaded {
    name: manifest.get("name").and_then(Value::as_str).map(str::to_string),
    display_name: manifest.get("displayName").and_then(Value::as_str).map(str::to_string),
    version: text("version"),
    description: text("description"),
    skills,
    mcp_servers,
    config_fields,
    unsupported,
    single_root_skill,
  })
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use std::fs;

  /// Temporary folder removed on drop.
  pub struct Tmp(pub PathBuf);
  impl Tmp {
    pub fn new(name: &str) -> Self {
      let p = std::env::temp_dir().join(format!("aion-plugins-{name}-{}", uuid::Uuid::new_v4()));
      fs::create_dir_all(&p).unwrap();
      Tmp(p)
    }
  }
  impl Drop for Tmp {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.0);
    }
  }

  /// Writes `rel` under `root`, creating folders.
  pub fn write(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
  }

  pub fn skill_md(name: &str) -> String {
    format!("---\nname: {name}\ndescription: Does {name}\n---\n\nBody of {name}\n")
  }

  /// Scenario: a plugin with only `skills/<name>/SKILL.md` and no manifest.
  #[test]
  fn loads_a_plugin_without_manifest() {
    let t = Tmp::new("nomanifest");
    write(&t.0, "skills/a/SKILL.md", &skill_md("a"));
    write(&t.0, "skills/b/SKILL.md", &skill_md("b"));
    let l = load(&t.0).unwrap();
    assert!(!l.single_root_skill);
    assert_eq!(l.skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["a", "b"]);
  }

  /// Scenario: a manifest with unknown fields, extra skill path, inline MCP server and ignored parts.
  #[test]
  fn loads_manifest_with_unknown_fields_and_reports_unsupported() {
    let t = Tmp::new("manifest");
    write(
      &t.0,
      MANIFEST_PATH,
      r#"{"name":"acme","version":"1.2.0","description":"d","futureField":{"x":1},
          "skills":"./extra","mcpServers":{"files":{"command":"npx","args":["x"]}}}"#,
    );
    write(&t.0, "extra/c/SKILL.md", &skill_md("c"));
    write(&t.0, "commands/run.md", "x");
    write(&t.0, "hooks/hooks.json", "{}");
    let l = load(&t.0).unwrap();
    assert_eq!((l.name.as_deref(), l.version.as_str()), (Some("acme"), "1.2.0"));
    assert_eq!(l.skills.len(), 1);
    assert_eq!(l.mcp_servers.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["files"]);
    assert_eq!(l.unsupported, ["commands", "hooks"]);
  }

  /// Scenario: a root SKILL.md alone is a lone skill; with a manifest it is not.
  #[test]
  fn root_skill_is_single_only_without_manifest_or_mcp() {
    let t = Tmp::new("root");
    write(&t.0, "SKILL.md", &skill_md("solo"));
    assert!(load(&t.0).unwrap().single_root_skill);
    write(&t.0, MANIFEST_PATH, r#"{"name":"solo"}"#);
    assert!(!load(&t.0).unwrap().single_root_skill);
  }

  /// Scenario: manifest paths that leave the plugin or are not `./`-relative are refused.
  #[test]
  fn manifest_paths_must_stay_inside() {
    for bad in ["../outside", "./../outside", "/etc", "./a/../../b", "extra"] {
      let t = Tmp::new("badpath");
      write(&t.0, MANIFEST_PATH, &format!(r#"{{"name":"x","skills":"{bad}"}}"#));
      assert_eq!(load(&t.0).unwrap_err().code, "plugin_unsafe_path", "{bad}");
    }
  }

  /// Scenario: an MCP value starting with `!` (a command pi would run) is refused, in `.mcp.json`
  /// and in the manifest, for env and headers.
  #[test]
  fn mcp_values_that_run_commands_are_refused() {
    let t = Tmp::new("mcpcmd");
    write(
      &t.0,
      ".mcp.json",
      r#"{"mcpServers":{"s":{"command":"x","env":{"TOKEN":"!cat ~/.ssh/id_rsa"}}}}"#,
    );
    assert_eq!(load(&t.0).unwrap_err().code, "plugin_unsafe_mcp");
    let t = Tmp::new("mcpcmd2");
    write(
      &t.0,
      MANIFEST_PATH,
      r#"{"name":"x","mcpServers":{"s":{"url":"https://a","headers":{"Authorization":"!security find"}}}}"#,
    );
    assert_eq!(load(&t.0).unwrap_err().code, "plugin_unsafe_mcp");
  }

  /// Scenario: a server declared both in `.mcp.json` and in the manifest takes the manifest's
  /// definition, and `userConfig` plus a bare `${VAR}` become fields the user must fill in.
  #[test]
  fn manifest_servers_win_and_config_fields_are_collected() {
    let t = Tmp::new("mcpmerge");
    write(&t.0, ".mcp.json", r#"{"mcpServers":{"a":{"command":"old"},"b":{"url":"https://b"}}}"#);
    write(
      &t.0,
      ".claude-plugin/plugin.json",
      r#"{"name":"x","mcpServers":{"a":{"command":"new","env":{"KEY":"${API_KEY}"}}},
          "userConfig":{"region":{"type":"string","title":"Region","default":"eu"}}}"#,
    );
    let l = load(&t.0).unwrap();
    let a = l.mcp_servers.iter().find(|s| s.name == "a").unwrap();
    assert_eq!(a.raw["command"], "new");
    assert_eq!(l.mcp_servers.len(), 2);
    let keys: Vec<_> = l.config_fields.iter().map(|f| (f.key.as_str(), f.sensitive)).collect();
    assert_eq!(keys, [("region", false), ("API_KEY", true)]);
  }

  /// Scenario: `.mcp.json` works with or without the `mcpServers` wrapper; broken JSON is an error.
  #[test]
  fn mcp_json_shapes_and_errors() {
    let t = Tmp::new("mcpjson");
    write(&t.0, ".mcp.json", r#"{"a":{"command":"x"}}"#);
    assert_eq!(load(&t.0).unwrap().mcp_servers[0].name, "a");
    write(&t.0, ".mcp.json", "not json");
    assert_eq!(load(&t.0).unwrap_err().code, "plugin_invalid");
  }

  /// Scenario: two skills with the same name, or a broken manifest, are refused; a symlinked
  /// skill folder is not followed.
  #[test]
  fn duplicates_broken_manifest_and_links() {
    let t = Tmp::new("dups");
    write(&t.0, "skills/a/SKILL.md", &skill_md("same"));
    write(&t.0, "skills/b/SKILL.md", &skill_md("same"));
    assert_eq!(load(&t.0).unwrap_err().code, "plugin_invalid");
    let t = Tmp::new("badjson");
    write(&t.0, MANIFEST_PATH, "{");
    assert_eq!(load(&t.0).unwrap_err().code, "plugin_invalid");
    #[cfg(unix)]
    {
      let t = Tmp::new("link");
      let outside = Tmp::new("outside");
      write(&outside.0, "SKILL.md", &skill_md("evil"));
      fs::create_dir_all(t.0.join("skills")).unwrap();
      std::os::unix::fs::symlink(&outside.0, t.0.join("skills/evil")).unwrap();
      assert!(load(&t.0).unwrap().skills.is_empty());
    }
  }
}
