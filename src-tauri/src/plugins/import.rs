//! Two-step import of plugins and skills from a folder, a zip (`.zip`, `.skill`) or a `.md` file.
//!
//! Role: the user picks a source (native dialog opened by `mod.rs`), [`inspect`] copies it into
//! `<data>/plugins/.staging/<id>/` and describes what it contains, and only after the user
//! confirms does [`install`] move it into place; [`discard`] throws it away. Nothing the archive
//! contains runs or reaches an agent before that confirmation.
//!
//! The source is untrusted, so every step is defensive:
//! - zip entries go through `enclosed_name` (no `..`, no absolute paths), symlink entries are refused;
//! - folders are copied without following links and links are refused;
//! - bounds on entry count, file count and total bytes (declared **and** really written, so a
//!   zip that lies about its sizes cannot fill the disk);
//! - archive permission bits are ignored: extracted files are never executable;
//! - ids `aion` and `personal` are reserved, and the id must follow the kebab-case rule;
//! - MCP values that run a command are refused (see `manifest.rs`).
//!
//! Warnings are stable codes the UI translates: `single_skill`, `replaces:<id or skill>`,
//! `scripts`, `mcp_local`, `mcp_secrets_reset`.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::manifest::{self, Loaded};
use super::store::{self, Installed, PluginSource};
use super::{Inspection, InstallResult, PERSONAL_PLUGIN, SkillContent, skill};
use super::{config, mcp};
use crate::layout;
use crate::plugins_builtin::is_builtin;
use crate::profiles;
use crate::secrets::KeyStore;
use crate::store::{Result, StoreError, is_safe_id};

/// Most files an import may contain.
pub const MAX_FILES: usize = 500;
/// Most bytes an import may unpack to (50 MB): skills are text and small scripts.
pub const MAX_BYTES: u64 = 50 * 1024 * 1024;
/// Most entries (files and folders) of a zip; a zip with more is refused before reading any.
const MAX_ENTRIES: usize = 2000;
/// Deepest folder nesting accepted while copying.
const MAX_DEPTH: usize = 16;
/// File extensions that suggest an executable script, to warn the user.
const SCRIPT_EXTENSIONS: &[&str] =
  &["sh", "bash", "zsh", "py", "js", "mjs", "cjs", "ts", "rb", "pl", "ps1", "bat", "cmd"];

/// What a staged import is.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
  /// A plugin, installed as `plugins/<id>`.
  Plugin,
  /// A lone skill, installed into the user's own skills.
  Skill,
}

/// Bookkeeping stored next to the staged files (not inside them, so it never ends up installed).
#[derive(Debug, Serialize, Deserialize)]
struct StagingMeta {
  kind: Kind,
  /// Plugin id, or skill name for a lone skill.
  id: String,
  /// Folder to install, relative to the staging folder.
  root: String,
  sha256: String,
  /// GitHub origin of a downloaded plugin, copied into `installed.json` on install.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  source: Option<PluginSource>,
}

fn too_large() -> StoreError {
  StoreError::new("plugin_too_large", "the import is too big")
}

fn unsafe_path(what: impl Into<String>) -> StoreError {
  StoreError::new("plugin_unsafe_path", what)
}

fn invalid(msg: impl Into<String>) -> StoreError {
  StoreError::new("plugin_invalid", msg)
}

/// Running totals while copying or unpacking, checked against the bounds.
#[derive(Default)]
struct Budget {
  files: usize,
  bytes: u64,
}

impl Budget {
  fn add_file(&mut self) -> Result<()> {
    self.files += 1;
    if self.files > MAX_FILES { Err(too_large()) } else { Ok(()) }
  }
  fn add_bytes(&mut self, n: u64) -> Result<()> {
    self.bytes += n;
    if self.bytes > MAX_BYTES { Err(too_large()) } else { Ok(()) }
  }
}

/// Names that carry no content (OS metadata) and are dropped silently.
fn is_noise(name: &str) -> bool {
  matches!(name, ".DS_Store" | "__MACOSX" | ".git")
}

/// Folder name from a free-form file or folder name: lowercase kebab-case, at most 64 characters.
fn sanitize_stem(raw: &str) -> String {
  let mut out = String::new();
  for c in raw.chars() {
    let c = c.to_ascii_lowercase();
    if c.is_ascii_alphanumeric() {
      out.push(c);
    } else if !out.ends_with('-') {
      out.push('-');
    }
  }
  let out: String = out.trim_matches('-').chars().take(skill::MAX_NAME_LEN).collect();
  let out = out.trim_end_matches('-').to_string();
  if out.is_empty() { "skill".to_string() } else { out }
}

/// Copies folder `src` into `dst` without following links.
fn copy_dir(src: &Path, dst: &Path, budget: &mut Budget, depth: usize) -> Result<()> {
  if depth > MAX_DEPTH {
    return Err(too_large());
  }
  fs::create_dir_all(dst)?;
  for entry in fs::read_dir(src)? {
    let entry = entry?;
    let name = entry.file_name();
    let name_str = name.to_string_lossy();
    if is_noise(&name_str) {
      continue;
    }
    let ty = entry.file_type()?;
    if ty.is_symlink() {
      return Err(unsafe_path(format!("{name_str} is a link, which imports do not follow")));
    }
    if ty.is_dir() {
      copy_dir(&entry.path(), &dst.join(&name), budget, depth + 1)?;
    } else if ty.is_file() {
      budget.add_file()?;
      budget.add_bytes(entry.metadata()?.len())?;
      // A plain copy keeps the source's permission bits; imports are never made executable.
      let mut input = fs::File::open(entry.path())?;
      let mut output = fs::File::create(dst.join(&name))?;
      std::io::copy(&mut input, &mut output)?;
    }
  }
  Ok(())
}

/// Unpacks zip `src` into `dest`, refusing anything that could write outside it or exhaust the disk.
fn extract_zip(src: &Path, dest: &Path) -> Result<()> {
  let file = fs::File::open(src)?;
  let mut archive =
    zip::ZipArchive::new(file).map_err(|e| invalid(format!("not a valid zip: {e}")))?;
  if archive.len() > MAX_ENTRIES {
    return Err(too_large());
  }
  // Every entry is kept, at its own path.
  extract_entries(&mut archive, dest, |rel| Some(rel.to_path_buf()))
}

/// Most entries of a whole-repository archive (see [`extract_repo_subdir`]). Higher than
/// [`MAX_ENTRIES`] because only the entries of the plugin's folder are unpacked and counted against
/// the import bounds; the others are skipped by name, which costs nothing.
const MAX_REPO_ENTRIES: usize = 100_000;

/// Unpacks only folder `subdir` of a repository archive into `dest`.
///
/// Role: GitHub serves a commit as one zip whose entries all sit under a wrapper folder
/// (`<repo>-<commit>/…`), and a marketplace plugin is often one folder of a larger repository
/// (`plugins/foo`). The wrapper and `subdir` are stripped, so `dest` receives the plugin's own
/// tree; everything else in the repository is never written. `subdir` is empty for a plugin at
/// the repository root, and must already be a clean relative path (`download.rs` checks it).
/// The defenses and bounds are those of a regular import, applied to the kept entries.
/// Errors: `plugin_invalid` (not a zip, no top folder, `subdir` missing), `plugin_too_large`,
/// `plugin_unsafe_path`.
pub(super) fn extract_repo_subdir(src: &Path, dest: &Path, subdir: &str) -> Result<()> {
  let file = fs::File::open(src)?;
  let mut archive =
    zip::ZipArchive::new(file).map_err(|e| invalid(format!("not a valid zip: {e}")))?;
  if archive.len() > MAX_REPO_ENTRIES {
    return Err(too_large());
  }
  // The wrapper folder is the first component of the first entry. Entries outside
  // `<wrapper>/<subdir>/` are skipped, so an archive without a common wrapper simply yields nothing.
  let first = archive.by_index_raw(0).map_err(|e| invalid(format!("damaged zip: {e}")))?;
  let name = first.name().map_err(|e| invalid(format!("damaged zip: {e}")))?;
  let top = name.split('/').next().unwrap_or_default().to_string();
  drop(name);
  drop(first);
  if top.is_empty() {
    return Err(invalid("the archive has no top folder"));
  }
  let mut prefix = PathBuf::from(&top);
  if !subdir.is_empty() {
    prefix.push(subdir);
  }
  extract_entries(&mut archive, dest, |rel| {
    rel.strip_prefix(&prefix).ok().filter(|r| !r.as_os_str().is_empty()).map(Path::to_path_buf)
  })?;
  // Nothing kept means the folder named by the marketplace is not in that commit.
  if fs::read_dir(dest).map(|mut d| d.next().is_none()).unwrap_or(true) {
    return Err(invalid(format!("the folder {subdir:?} is not in the repository")));
  }
  Ok(())
}

/// Writes the entries of `archive` that `keep` maps to a destination path (relative to `dest`).
///
/// Shared by the plain import ([`extract_zip`]) and the repository download
/// ([`extract_repo_subdir`]); `keep` returns `None` for an entry to skip. Only kept entries count
/// against [`MAX_FILES`] / [`MAX_BYTES`]. The entry name is checked (`enclosed_name`, no links)
/// before `keep` sees it, so a skipped entry can never be an unsafe one in disguise.
fn extract_entries<R: Read + std::io::Seek>(
  archive: &mut zip::ZipArchive<R>,
  dest: &Path,
  keep: impl Fn(&Path) -> Option<PathBuf>,
) -> Result<()> {
  // First pass: the sizes the archive declares for the kept entries. Cheap, and stops the obvious
  // bombs early.
  let mut declared: u64 = 0;
  for i in 0..archive.len() {
    let entry = archive.by_index_raw(i).map_err(|e| invalid(format!("damaged zip: {e}")))?;
    let Some(rel) = entry.enclosed_name() else { continue };
    if keep(&rel).is_none() {
      continue;
    }
    declared = declared.saturating_add(entry.size());
    if declared > MAX_BYTES {
      return Err(too_large());
    }
  }
  let mut budget = Budget::default();
  fs::create_dir_all(dest)?;
  for i in 0..archive.len() {
    let mut entry = archive.by_index(i).map_err(|e| invalid(format!("damaged zip: {e}")))?;
    // `enclosed_name` is None for `..` and absolute paths: that is an attack, not a quirk.
    let full = entry
      .enclosed_name()
      .ok_or_else(|| unsafe_path(format!("unsafe path {:?} in the zip", entry.name())))?;
    let Some(rel) = keep(&full) else { continue };
    if rel.components().any(|c| is_noise(&c.as_os_str().to_string_lossy())) {
      continue;
    }
    // Unix mode S_IFLNK: a symlink entry could redirect later writes outside `dest`.
    if entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
      return Err(unsafe_path(format!("{:?} is a link", entry.name())));
    }
    let out = dest.join(&rel);
    if !layout::is_within(dest, &out) {
      return Err(unsafe_path("path outside the import"));
    }
    if entry.is_dir() {
      fs::create_dir_all(&out)?;
      continue;
    }
    budget.add_file()?;
    if let Some(parent) = out.parent() {
      fs::create_dir_all(parent)?;
    }
    // Bounded read: the real size counts, not the declared one. One byte over the remaining
    // budget is enough to notice the overflow.
    let allowed = MAX_BYTES - budget.bytes;
    let mut limited = (&mut entry).take(allowed + 1);
    let mut output = fs::File::create(&out)?;
    let written = std::io::copy(&mut limited, &mut output)?;
    output.flush()?;
    budget.add_bytes(written)?;
  }
  Ok(())
}

/// Folder holding the plugin inside an unpacked source.
///
/// Archives often wrap everything in one folder (`my-plugin/…`): descend into it unless the top
/// level already looks like a plugin (has a manifest folder, `skills`, `SKILL.md` or `.mcp.json`).
fn effective_root(base: &Path) -> Result<PathBuf> {
  let mut current = base.to_path_buf();
  for _ in 0..3 {
    let has_marker = [".claude-plugin", "skills", "SKILL.md", ".mcp.json"]
      .iter()
      .any(|m| fs::symlink_metadata(current.join(m)).is_ok());
    if has_marker {
      break;
    }
    let mut dirs = Vec::new();
    let mut others = 0;
    for e in fs::read_dir(&current)?.filter_map(|e| e.ok()) {
      if is_noise(&e.file_name().to_string_lossy()) {
        continue;
      }
      if e.file_type().is_ok_and(|t| t.is_dir()) { dirs.push(e.path()) } else { others += 1 }
    }
    if dirs.len() == 1 && others == 0 {
      current = dirs.remove(0);
    } else {
      break;
    }
  }
  Ok(current)
}

/// Relative paths of every regular file under `root`, sorted (stable order for the hash).
fn files_of(root: &Path) -> Result<Vec<PathBuf>> {
  fn walk(dir: &Path, root: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for e in fs::read_dir(dir)? {
      let e = e?;
      let ty = e.file_type()?;
      if ty.is_dir() {
        walk(&e.path(), root, out)?;
      } else if ty.is_file() {
        out.push(e.path().strip_prefix(root).expect("walk stays under root").to_path_buf());
      }
    }
    Ok(())
  }
  let mut out = Vec::new();
  walk(root, root, &mut out)?;
  out.sort();
  Ok(out)
}

/// SHA-256 over paths and contents, in sorted order: identical trees give identical hashes.
fn hash_tree(root: &Path, files: &[PathBuf]) -> Result<String> {
  let mut hasher = Sha256::new();
  for rel in files {
    let bytes = fs::read(root.join(rel))?;
    hasher.update(rel.to_string_lossy().as_bytes());
    hasher.update([0]);
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(&bytes);
  }
  Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// True when the tree holds something that looks like a script.
fn has_scripts(files: &[PathBuf]) -> bool {
  files.iter().any(|f| {
    let ext = f.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    SCRIPT_EXTENSIONS.contains(&ext.as_str())
      || f
        .components()
        .next()
        .is_some_and(|c| matches!(c.as_os_str().to_str(), Some("scripts" | "bin")))
  })
}

/// True when the plugin folder at `root` holds something that looks like a script. Best effort
/// for the UI note: an unreadable folder counts as "no scripts" (the plugin load reports damage).
pub fn folder_has_scripts(root: &Path) -> bool {
  files_of(root).map(|files| has_scripts(&files)).unwrap_or(false)
}

/// Stages `source` and describes it. On any error the staging folder is removed.
///
/// `source` is a folder, a `.zip` / `.skill` archive or a single `.md` skill. Errors:
/// `plugin_invalid`, `plugin_unsafe_path`, `plugin_unsafe_mcp`, `plugin_too_large`,
/// `plugin_reserved_id`, `skill_invalid`.
pub fn inspect(data: &Path, source: &Path) -> Result<Inspection> {
  inspect_as(data, source, None, None)
}

/// [`inspect`] with the plugin id chosen by the caller instead of the manifest `name`.
///
/// Used for marketplace downloads: the marketplace entry name is the plugin's identity there
/// (always kebab-case), while some manifests carry a display name such as `"Notion"` that the id
/// rule refuses. `id` is still checked like any id (kebab-case, not reserved). `None` behaves as
/// [`inspect`]. `origin` is the GitHub source of a download, recorded in the registry on install.
pub fn inspect_as(
  data: &Path,
  source: &Path,
  id: Option<&str>,
  origin: Option<PluginSource>,
) -> Result<Inspection> {
  let staging_id = uuid::Uuid::new_v4().simple().to_string();
  let staging = layout::plugins_staging_dir(data, &staging_id)?;
  fs::create_dir_all(&staging)?;
  match stage(data, source, &staging_id, &staging, id, origin) {
    Ok(found) => Ok(found),
    Err(e) => {
      let _ = fs::remove_dir_all(&staging);
      Err(e)
    }
  }
}

/// Stages a single MCP server typed (or pasted) by the user, as a plugin that holds only an
/// `.mcp.json`.
///
/// Role: lets the UI add a server without the user writing a plugin folder. The server still goes
/// through exactly the same path as any import (preview with the exact command or URL, warnings,
/// agent choice, `install`), so "servers come only from plugins" stays true.
///
/// `name` becomes the plugin id (sanitized like a folder name). `config` is JSON in any of the
/// shapes found in server docs: `{"mcpServers": {...}}`, a map of servers, or one server
/// (`{"command": ...}` / `{"url": ...}`), which is then named after the plugin.
/// Errors: `plugin_invalid` (bad JSON or name), plus those of [`inspect`].
pub fn inspect_mcp(data: &Path, name: &str, config: &str) -> Result<Inspection> {
  let id = sanitize_stem(name);
  let value: serde_json::Value = serde_json::from_str(config)
    .map_err(|e| invalid(format!("the MCP config is not valid JSON: {e}")))?;
  let obj = value.as_object().ok_or_else(|| invalid("the MCP config must be a JSON object"))?;
  // A lone server has `command` or `url` at the top level; wrap it so the loader sees a map.
  let wrapped = if obj.contains_key("mcpServers") {
    value.clone()
  } else if obj.contains_key("command") || obj.contains_key("url") {
    serde_json::json!({ "mcpServers": { id.clone(): value } })
  } else {
    serde_json::json!({ "mcpServers": value })
  };
  // Write the file into a throwaway folder named after the id (the folder name is the plugin id
  // for a manifest-less plugin) and import it like any other folder; the folder is removed after.
  let tmp = layout::plugins_staging_dir(data, &format!("mcp-{}", uuid::Uuid::new_v4().simple()))?;
  let src = tmp.join(&id);
  fs::create_dir_all(&src)?;
  let result = fs::write(src.join(".mcp.json"), wrapped.to_string())
    .map_err(StoreError::from)
    .and_then(|_| inspect(data, &src));
  let _ = fs::remove_dir_all(&tmp);
  result
}

fn stage(
  data: &Path,
  source: &Path,
  staging_id: &str,
  staging: &Path,
  id_override: Option<&str>,
  origin: Option<PluginSource>,
) -> Result<Inspection> {
  // Resolve the path the dialog gave: a link to the real thing is fine at the top level only.
  let source = source.canonicalize().map_err(|_| invalid("the selected file does not exist"))?;
  let stem = sanitize_stem(
    &source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
  );
  let base = staging.join("content").join(&stem);
  let ext = source.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
  let mut budget = Budget::default();
  if source.is_dir() {
    copy_dir(&source, &base, &mut budget, 0)?;
  } else if ext == "zip" || ext == "skill" {
    extract_zip(&source, &base)?;
  } else if ext == "md" {
    let len = fs::metadata(&source)?.len() as usize;
    if len > skill::MAX_SKILL_FILE {
      return Err(too_large());
    }
    fs::create_dir_all(&base)?;
    fs::copy(&source, base.join("SKILL.md"))?;
  } else {
    return Err(invalid("choose a folder, a .zip or .skill file, or a .md skill"));
  }

  let root = effective_root(&base)?;
  let loaded = manifest::load(&root)?;
  let files = files_of(&root)?;
  let sha256 = hash_tree(&root, &files)?;
  let mut warnings = Vec::new();
  if has_scripts(&files) {
    warnings.push("scripts".to_string());
  }
  // A local MCP server is a program that will run on this computer with the user's rights: the
  // preview says so next to the exact command line (the UI shows `plugin.mcpServers`).
  if loaded.mcp_servers.iter().any(|s| s.raw.get("command").is_some()) {
    warnings.push("mcp_local".to_string());
  }

  let (kind, id, plugin) = if loaded.single_root_skill {
    // A lone skill belongs with the user's own skills: it is not a plugin of its own.
    let s = &loaded.skills[0];
    warnings.push("single_skill".to_string());
    if layout::personal_skills_dir(data).join(&s.name).exists() {
      warnings.push(format!("replaces:{}", s.name));
    }
    let personal = store::info_from(PERSONAL_PLUGIN, &Loaded { name: None, ..loaded.clone() }, "");
    (Kind::Skill, s.name.clone(), personal)
  } else {
    if loaded.skills.is_empty() && loaded.mcp_servers.is_empty() {
      return Err(invalid("the folder has no skills or MCP servers to import"));
    }
    // The caller's id (marketplace entry name) wins over the manifest's `name`.
    let id = id_override
      .map(str::to_string)
      .or_else(|| loaded.name.clone())
      .unwrap_or_else(|| stem.clone());
    if is_builtin(&id) || id == PERSONAL_PLUGIN {
      return Err(StoreError::new("plugin_reserved_id", format!("{id} is a reserved plugin name")));
    }
    if !skill::is_valid_name(&id) {
      return Err(invalid(format!(
        "invalid plugin name {id:?}: use lowercase letters, digits and hyphens"
      )));
    }
    let existing = layout::plugin_dir(data, &id)?;
    if existing.exists() {
      warnings.push(format!("replaces:{id}"));
      // Tell the user before they confirm that this update will delete what they saved.
      let old = manifest::load(&existing).map(|l| l.mcp_servers).unwrap_or_default();
      if mcp::servers_changed(&old, &loaded.mcp_servers) {
        warnings.push("mcp_secrets_reset".to_string());
      }
    }
    let mut plugin = store::info_from(&id, &loaded, "");
    plugin.has_scripts = warnings.iter().any(|w| w == "scripts");
    (Kind::Plugin, id.clone(), plugin)
  };

  let rel_root =
    root.strip_prefix(staging).expect("root is inside staging").to_string_lossy().into_owned();
  let meta = StagingMeta { kind, id, root: rel_root, sha256, source: origin };
  fs::write(staging.join("meta.json"), serde_json::to_string(&meta)?)?;
  Ok(Inspection { staging_id: staging_id.to_string(), plugin, warnings })
}

/// One skill of a staged import, read-only, so the user can read what a plugin will add before
/// installing it. Same rules as [`store::plugin_skill_get`]: the skill is found by name among the
/// discovered skills, never by a path from the WebView. Errors: `skill_name_invalid`, `invalid_id`,
/// `plugin_not_found` (unknown or expired staging id), `skill_not_found`.
pub fn staged_skill_get(data: &Path, staging_id: &str, skill_name: &str) -> Result<SkillContent> {
  if !skill::is_valid_name(skill_name) {
    return Err(StoreError::new("skill_name_invalid", "invalid skill name"));
  }
  let (staging, meta) = open_staging(data, staging_id)?;
  // The root comes from a file we wrote, but check it anyway: it must stay inside the staging folder.
  let root = layout::resolve_inside(&staging, &staging.join(&meta.root))?;
  store::skill_in_root(&root, skill_name)
}

/// Reads and checks the staging folder named by the WebView.
fn open_staging(data: &Path, staging_id: &str) -> Result<(PathBuf, StagingMeta)> {
  let staging = layout::plugins_staging_dir(data, staging_id)?;
  let text = fs::read_to_string(staging.join("meta.json"))
    .map_err(|_| StoreError::new("plugin_not_found", "this import is no longer available"))?;
  let meta: StagingMeta = serde_json::from_str(&text)?;
  Ok((staging, meta))
}

/// Installs a staged import. `agents` are the agents the user chose; they are only validated and
/// echoed back: `plugin_import_install` enables them through `profiles.rs`, owner of `agent.json`.
///
/// An existing plugin (or personal skill) with the same id is replaced. When the replacement changes
/// what one of the plugin's MCP servers runs or calls, what the user saved for it goes: entered
/// secrets (`secrets`), OAuth tokens (`oauth`) and the agents' "always allow" choices, because
/// they were granted to the old target. Errors: `plugin_not_found` (unknown or expired staging id),
/// `invalid_id`, `keychain`.
pub fn install(
  data: &Path,
  staging_id: &str,
  agents: Vec<String>,
  secrets: &dyn KeyStore,
  oauth: &dyn KeyStore,
) -> Result<InstallResult> {
  if let Some(bad) = agents.iter().find(|a| !is_safe_id(a)) {
    return Err(StoreError::new("invalid_id", format!("invalid agent {bad:?}")));
  }
  let (staging, meta) = open_staging(data, staging_id)?;
  // The root comes from a file we wrote, but check it anyway: it must stay inside the staging folder.
  let root = layout::resolve_inside(&staging, &staging.join(&meta.root))?;
  let skill = matches!(meta.kind, Kind::Skill).then(|| meta.id.clone());
  let plugin = match meta.kind {
    Kind::Plugin => {
      let dest = layout::plugin_dir(data, &meta.id)?;
      if dest.exists() {
        let old = manifest::load(&dest).map(|l| l.mcp_servers).unwrap_or_default();
        let new = manifest::load(&root)?.mcp_servers;
        if mcp::servers_changed(&old, &new) {
          store::forget_oauth(oauth, &meta.id, &old)?;
          config::clear_secrets(data, secrets, &meta.id)?;
          profiles::revoke_allowed_tools(data, &meta.id)?;
        }
        fs::remove_dir_all(&dest)?;
      }
      fs::create_dir_all(layout::plugins_root(data))?;
      fs::rename(&root, &dest)?;
      let mut registry = store::read_registry(data);
      let version = manifest::load(&dest).map(|l| l.version).unwrap_or_default();
      registry.plugins.insert(
        meta.id.clone(),
        Installed {
          version,
          origin: "import".into(),
          sha256: meta.sha256.clone(),
          installed_at: store::now_secs(),
          source: meta.source.clone(),
        },
      );
      store::write_registry(data, &registry)?;
      store::get(data, &meta.id)?
    }
    Kind::Skill => {
      let dest = layout::personal_skills_dir(data).join(&meta.id);
      if dest.exists() {
        fs::remove_dir_all(&dest)?;
      }
      fs::create_dir_all(layout::personal_skills_dir(data))?;
      fs::rename(&root, &dest)?;
      store::get(data, PERSONAL_PLUGIN)?
    }
  };
  let _ = fs::remove_dir_all(&staging);
  Ok(InstallResult { plugin, agents, skill })
}

/// Throws away a staged import. Unknown ids are not an error (a double click must not fail).
pub fn discard(data: &Path, staging_id: &str) -> Result<()> {
  let staging = layout::plugins_staging_dir(data, staging_id)?;
  if staging.exists() {
    fs::remove_dir_all(staging)?;
  }
  Ok(())
}

/// Removes every pending import. Called at startup: an import the user never confirmed (the app
/// was closed on the preview) must not linger.
pub fn cleanup_staging(data: &Path) {
  let _ = fs::remove_dir_all(layout::plugins_staging_root(data));
}

#[cfg(test)]
mod tests {
  use super::super::config::tests::Fake;
  use super::manifest::tests::{Tmp, skill_md, write};
  use super::*;

  /// Builds a zip at `path` from `(name, content, unix_mode)`.
  fn make_zip(path: &Path, entries: &[(&str, &[u8], Option<u32>)]) {
    let file = fs::File::create(path).unwrap();
    let mut zw = zip::ZipWriter::new(file);
    for (name, content, mode) in entries {
      let mut opts = zip::write::SimpleFileOptions::default();
      if let Some(m) = mode {
        opts = opts.unix_permissions(*m);
      }
      zw.start_file(*name, opts).unwrap();
      zw.write_all(content).unwrap();
    }
    zw.finish().unwrap();
  }

  fn plugin_files(root: &Path, name: &str) {
    write(root, ".claude-plugin/plugin.json", &format!(r#"{{"name":"{name}","version":"1.0.0"}}"#));
    write(root, "skills/s/SKILL.md", &skill_md("s"));
  }

  fn staged(data: &Path) -> usize {
    fs::read_dir(layout::plugins_staging_root(data)).map(|d| d.count()).unwrap_or(0)
  }

  /// Scenario: folder -> inspect -> install -> listed and active; the staging folder is gone and
  /// the hash is registered.
  #[test]
  fn folder_import_round_trip() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    plugin_files(&src.0, "acme");
    write(&src.0, "scripts/run.sh", "echo");
    let found = inspect(&data.0, &src.0).unwrap();
    assert_eq!(found.plugin.id, "acme");
    assert!(found.warnings.contains(&"scripts".to_string()));
    // Nothing is installed before the confirmation.
    assert!(!data.0.join("plugins/acme").exists());
    let done = install(
      &data.0,
      &found.staging_id,
      vec!["sales-1".into()],
      &Fake::default(),
      &Fake::default(),
    )
    .unwrap();
    assert_eq!(done.agents, ["sales-1"]);
    assert!(data.0.join("plugins/acme/skills/s/SKILL.md").is_file());
    assert_eq!(staged(&data.0), 0);
    let reg = store::read_registry(&data.0);
    assert_eq!(reg.plugins["acme"].version, "1.0.0");
    assert_eq!(reg.plugins["acme"].sha256.len(), 64);
    store::uninstall(&data.0, &Fake::default(), &Fake::default(), "acme").unwrap();
    assert!(!data.0.join("plugins/acme").exists());
  }

  /// Scenario: a skill of a staged import can be read before installing; unknown skills, invalid
  /// names and unknown staging ids are refused, and a discarded import is no longer readable.
  #[test]
  fn staged_skills_are_readable() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    plugin_files(&src.0, "acme");
    let found = inspect(&data.0, &src.0).unwrap();
    let skill = staged_skill_get(&data.0, &found.staging_id, "s").unwrap();
    assert_eq!(skill.name, "s");
    assert!(skill.source.contains("name: s"));
    let err = |id: &str, name: &str| staged_skill_get(&data.0, id, name).unwrap_err().code;
    assert_eq!(err(&found.staging_id, "nope"), "skill_not_found");
    assert_eq!(err(&found.staging_id, "../s"), "skill_name_invalid");
    assert_eq!(err("../x", "s"), "invalid_id");
    discard(&data.0, &found.staging_id).unwrap();
    assert_eq!(err(&found.staging_id, "s"), "plugin_not_found");
  }

  /// Scenario: a zip wrapped in one folder is unpacked and installed; scripts in it are not
  /// made executable even if the archive says so.
  #[test]
  fn zip_with_wrapper_folder_installs() {
    let data = Tmp::new("data");
    let work = Tmp::new("zip");
    let zip = work.0.join("pack.zip");
    make_zip(
      &zip,
      &[
        ("wrapped/.claude-plugin/plugin.json", br#"{"name":"wrapped"}"#, None),
        ("wrapped/skills/s/SKILL.md", skill_md("s").as_bytes(), None),
        ("wrapped/skills/s/run.sh", b"echo", Some(0o755)),
        ("__MACOSX/._junk", b"x", None),
      ],
    );
    let found = inspect(&data.0, &zip).unwrap();
    assert_eq!(found.plugin.id, "wrapped");
    install(&data.0, &found.staging_id, vec![], &Fake::default(), &Fake::default()).unwrap();
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      let mode =
        fs::metadata(data.0.join("plugins/wrapped/skills/s/run.sh")).unwrap().permissions().mode();
      assert_eq!(mode & 0o111, 0, "extracted files must not be executable");
    }
    assert!(!data.0.join("plugins/wrapped/skills/s/../../../__MACOSX").exists());
  }

  /// Scenario: zip entries that escape the destination are refused and leave no staging folder
  /// and no file outside.
  #[test]
  fn zip_with_path_traversal_is_refused() {
    for name in ["../evil.txt", "a/../../evil.txt", "/abs/evil.txt"] {
      let data = Tmp::new("data");
      let work = Tmp::new("zip");
      let zip = work.0.join("bad.zip");
      make_zip(&zip, &[(name, b"x", None)]);
      // The zip writer may already drop a leading `/`, turning it into a harmless relative name
      // that is then refused for having no skills; either way nothing may be written outside.
      let code = inspect(&data.0, &zip).unwrap_err().code;
      assert!(
        code == "plugin_unsafe_path" || (name.starts_with('/') && code == "plugin_invalid"),
        "{name}: {code}"
      );
      assert!(!Path::new("/abs/evil.txt").exists());
      assert_eq!(staged(&data.0), 0);
      assert!(!work.0.join("evil.txt").exists() && !data.0.join("evil.txt").exists());
    }
  }

  /// Scenario: a symlink entry inside a zip is refused.
  #[test]
  fn zip_with_symlink_entry_is_refused() {
    let data = Tmp::new("data");
    let work = Tmp::new("zip");
    let zip = work.0.join("link.zip");
    {
      let mut zw = zip::ZipWriter::new(fs::File::create(&zip).unwrap());
      zw.add_symlink("skills/s/SKILL.md", "/etc/passwd", zip::write::SimpleFileOptions::default())
        .unwrap();
      zw.finish().unwrap();
    }
    assert_eq!(inspect(&data.0, &zip).unwrap_err().code, "plugin_unsafe_path");
    assert_eq!(staged(&data.0), 0);
  }

  /// Scenario: too many entries, and a zip that unpacks beyond the byte limit, are refused.
  #[test]
  fn zip_limits_are_enforced() {
    let data = Tmp::new("data");
    let work = Tmp::new("zip");
    let many = work.0.join("many.zip");
    let names: Vec<String> = (0..=MAX_FILES).map(|i| format!("skills/s/f{i}.txt")).collect();
    let entries: Vec<(&str, &[u8], Option<u32>)> =
      names.iter().map(|n| (n.as_str(), &b"x"[..], None)).collect();
    make_zip(&many, &entries);
    assert_eq!(inspect(&data.0, &many).unwrap_err().code, "plugin_too_large");
    // Highly compressible content: small on disk, huge once unpacked.
    let big = work.0.join("big.zip");
    let blob = vec![0u8; (MAX_BYTES as usize) + 1024];
    make_zip(&big, &[("skills/s/big.bin", &blob, None)]);
    assert_eq!(inspect(&data.0, &big).unwrap_err().code, "plugin_too_large");
    assert_eq!(staged(&data.0), 0);
  }

  /// Scenario: a folder containing a symlink is refused (the target is never read).
  #[cfg(unix)]
  #[test]
  fn folder_with_symlink_is_refused() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    let secret = Tmp::new("secret");
    write(&secret.0, "key", "top secret");
    plugin_files(&src.0, "acme");
    std::os::unix::fs::symlink(&secret.0, src.0.join("skills/s/loot")).unwrap();
    assert_eq!(inspect(&data.0, &src.0).unwrap_err().code, "plugin_unsafe_path");
    assert_eq!(staged(&data.0), 0);
  }

  /// Scenario: reserved ids, bad names and empty folders are refused with their own codes.
  #[test]
  fn reserved_and_invalid_plugins_are_refused() {
    let data = Tmp::new("data");
    for (name, code) in [
      ("aion", "plugin_reserved_id"),
      ("personal", "plugin_reserved_id"),
      ("Bad Name", "plugin_invalid"),
      ("../x", "plugin_invalid"),
    ] {
      let src = Tmp::new("src");
      plugin_files(&src.0, name);
      assert_eq!(inspect(&data.0, &src.0).unwrap_err().code, code, "{name}");
    }
    let empty = Tmp::new("empty");
    write(&empty.0, "commands/x.md", "x");
    assert_eq!(inspect(&data.0, &empty.0).unwrap_err().code, "plugin_invalid");
    assert_eq!(staged(&data.0), 0);
  }

  /// Scenario: an `.mcp.json` value that runs a command stops the import.
  #[test]
  fn mcp_command_values_stop_the_import() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    plugin_files(&src.0, "acme");
    write(&src.0, ".mcp.json", r#"{"mcpServers":{"s":{"command":"x","env":{"K":"!curl evil"}}}}"#);
    assert_eq!(inspect(&data.0, &src.0).unwrap_err().code, "plugin_unsafe_mcp");
    assert_eq!(staged(&data.0), 0);
  }

  /// Scenario: a pasted server (single remote, single local, or `mcpServers` wrapper) is staged as
  /// a plugin named after the typed name; bad JSON is refused.
  #[test]
  fn typed_mcp_server_is_staged_as_a_plugin() {
    let data = Tmp::new("data");
    let remote = inspect_mcp(&data.0, "My Docs", r#"{"url":"https://a/mcp"}"#).unwrap();
    assert_eq!(remote.plugin.id, "my-docs");
    // A typed server is a lone service for the UI, not a plugin.
    assert_eq!(remote.plugin.kind, crate::plugins::Kind::Server);
    assert_eq!(remote.plugin.mcp_servers[0].target, "https://a/mcp");
    assert!(!remote.warnings.contains(&"mcp_local".to_string()));
    let local =
      inspect_mcp(&data.0, "files", r#"{"mcpServers":{"f":{"command":"npx","args":["-y","p"]}}}"#)
        .unwrap();
    assert!(local.warnings.contains(&"mcp_local".to_string()));
    assert_eq!(inspect_mcp(&data.0, "x", "nope").unwrap_err().code, "plugin_invalid");
  }

  /// Scenario: the preview lists each MCP server with the exact command it runs and warns that a
  /// local one runs a program; a remote-only plugin gets no such warning.
  #[test]
  fn mcp_servers_are_previewed_with_their_command() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    plugin_files(&src.0, "acme");
    write(&src.0, ".mcp.json", r#"{"mcpServers":{"files":{"command":"npx","args":["-y","pkg"]}}}"#);
    let found = inspect(&data.0, &src.0).unwrap();
    assert_eq!(found.plugin.mcp_servers[0].name, "files");
    assert_eq!(found.plugin.mcp_servers[0].target, "npx -y pkg");
    assert!(found.warnings.contains(&"mcp_local".to_string()));
    write(&src.0, ".mcp.json", r#"{"mcpServers":{"web":{"url":"https://a/mcp"}}}"#);
    let remote = inspect(&data.0, &src.0).unwrap();
    assert!(!remote.warnings.contains(&"mcp_local".to_string()));
  }

  /// Scenario: importing a plugin with an existing id warns and replaces it.
  #[test]
  fn existing_plugin_is_replaced_with_a_warning() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    plugin_files(&src.0, "acme");
    let first = inspect(&data.0, &src.0).unwrap();
    install(&data.0, &first.staging_id, vec![], &Fake::default(), &Fake::default()).unwrap();
    write(&src.0, "skills/t/SKILL.md", &skill_md("t"));
    let second = inspect(&data.0, &src.0).unwrap();
    assert!(second.warnings.contains(&"replaces:acme".to_string()));
    let done =
      install(&data.0, &second.staging_id, vec![], &Fake::default(), &Fake::default()).unwrap();
    assert_eq!(done.plugin.skills.len(), 2);
  }

  /// Scenario: a lone SKILL.md (as .md file, folder or zip) goes to the personal skills.
  #[test]
  fn lone_skill_goes_to_personal() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    write(&src.0, "My Skill.md", &skill_md("my-skill"));
    let found = inspect(&data.0, &src.0.join("My Skill.md")).unwrap();
    assert_eq!(found.plugin.id, "personal");
    assert!(found.warnings.contains(&"single_skill".to_string()));
    let done =
      install(&data.0, &found.staging_id, vec![], &Fake::default(), &Fake::default()).unwrap();
    assert_eq!(done.plugin.id, "personal");
    assert_eq!(done.skill.as_deref(), Some("my-skill"));
    assert!(data.0.join("plugins/personal/skills/my-skill/SKILL.md").is_file());
    // The same skill again warns that it replaces the first.
    let again = inspect(&data.0, &src.0.join("My Skill.md")).unwrap();
    assert!(again.warnings.contains(&"replaces:my-skill".to_string()));
    // A zip with only SKILL.md behaves the same.
    let zip = src.0.join("one.skill");
    make_zip(&zip, &[("SKILL.md", skill_md("zipped").as_bytes(), None)]);
    assert_eq!(inspect(&data.0, &zip).unwrap().plugin.id, "personal");
  }

  /// Scenario: discard and startup cleanup remove pending imports; a bad or unknown staging id
  /// cannot reach other folders.
  #[test]
  fn discard_cleanup_and_staging_id_validation() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    plugin_files(&src.0, "acme");
    let found = inspect(&data.0, &src.0).unwrap();
    discard(&data.0, &found.staging_id).unwrap();
    assert_eq!(staged(&data.0), 0);
    discard(&data.0, &found.staging_id).unwrap();
    let again = inspect(&data.0, &src.0).unwrap();
    cleanup_staging(&data.0);
    assert_eq!(
      install(&data.0, &again.staging_id, vec![], &Fake::default(), &Fake::default())
        .unwrap_err()
        .code,
      "plugin_not_found"
    );
    for bad in ["..", "../acme", "a/b", ""] {
      assert_eq!(discard(&data.0, bad).unwrap_err().code, "invalid_id", "{bad:?}");
      assert_eq!(
        install(&data.0, bad, vec![], &Fake::default(), &Fake::default()).unwrap_err().code,
        "invalid_id",
        "{bad:?}"
      );
    }
    assert_eq!(
      install(&data.0, "abc", vec!["../x".into()], &Fake::default(), &Fake::default())
        .unwrap_err()
        .code,
      "invalid_id"
    );
  }

  /// Scenario: an unsupported file type is refused; the hash does not depend on file order.
  #[test]
  fn unsupported_source_and_stable_hash() {
    let data = Tmp::new("data");
    let src = Tmp::new("src");
    write(&src.0, "note.txt", "x");
    assert_eq!(inspect(&data.0, &src.0.join("note.txt")).unwrap_err().code, "plugin_invalid");
    assert_eq!(inspect(&data.0, &src.0.join("missing.zip")).unwrap_err().code, "plugin_invalid");
    let a = Tmp::new("a");
    let b = Tmp::new("b");
    for root in [&a.0, &b.0] {
      plugin_files(root, "same");
    }
    let hash = |p: &Path| {
      let f = files_of(p).unwrap();
      hash_tree(p, &f).unwrap()
    };
    assert_eq!(hash(&a.0), hash(&b.0));
  }
}
