//! On-disk layout of chats and agents: the single place that knows where things live under `<app data>`.
//!
//! Role: like `session_workspace.py` in AION Agents, every other module (chat files, pi sessions,
//! cascade delete, pi launch) asks this one for a path instead of joining strings itself, so the
//! layout can change in one place and every path is validated the same way.
//!
//! ```text
//! <data>/sessions/
//!   <root id>/                  one folder per ROOT chat (its branches share it)
//!     uploads/<uuid>/<name>     files attached by the user
//!     workspace/                files written by the agent (the cwd of pi's tools)
//!     .pi/<chat id>.jsonl       pi's model context: one file per chat (root and branches)
//!     .venv/                    the chat's Python environment, created on first use (`python/`)
//!     .backups/                 originals replaced by `apply_file`, for "Ripristina originale"
//!     workspace/.tmp/           temporary folder of the chat's `bash` (TMP/TEMP/TMPDIR)
//!   _pi/                        staging: where pi writes the files it creates itself (`fork`),
//!                               and pi's cwd until a chat is opened
//! <data>/agents/<slug>/         one folder per agent (see `profiles.rs`)
//! <data>/plugins/               plugins in Claude format (see `plugins/`)
//!   installed.json              registry: version, origin, hash
//!   <id>/                       one folder per plugin (`aion` built in, others imported)
//!   personal/skills/<name>/     the user's own skills
//!   .staging/<uuid>/            imports waiting for confirmation
//! <data>/python/                Python runtime of the agent's scripts (see `python/`)
//!   uv-python/                  CPython downloaded once by uv
//!   uv-cache/                   uv's wheel cache
//!   shared-env/                 base packages shared by every chat, read-only
//!   shared-constraints.txt      `uv pip freeze` of shared-env: resolution constraints of the chats
//! <data>/pi/                    pi's own config folder
//!   aion/                       what the shell hands to pi's AION extensions
//! ```
//!
//! Users: `files.rs` (uploads, listings, cleanup), `session.rs` (pi session files), `pi.rs` (pi's
//! environment and startup folder), `profiles.rs` (agents) and `store/commands.rs` (cascade delete). They adopt these
//! helpers in later steps; until then the functions are only exercised by the tests below, which
//! is why the module opts out of the dead-code lint.
//!
//! Safety: ids come from the WebView or from the index, so they are untrusted. Every function
//! that takes an id validates it ([`is_safe_id`], plus the reserved names) before building a
//! path, and [`is_within`] / [`resolve_inside`] check containment for the paths built from them.

// Nothing calls this module yet: T2-T6 of the "one folder per chat" plan move the other modules over.
#![allow(dead_code)]

use std::path::{Component, Path, PathBuf};

use crate::store::{Result, StoreError, is_safe_id};

/// Folder under the app data that holds every chat folder and the reserved ones.
pub const SESSIONS_DIR: &str = "sessions";
/// Sub-folder of a chat with the files the user attached (`uploads/<uuid>/<name>`).
pub const UPLOADS_DIR: &str = "uploads";
/// Sub-folder of a chat with the files the agent writes; it is also the cwd of pi's tools.
pub const WORKSPACE_DIR: &str = "workspace";
/// Sub-folder of a chat with pi's JSONL contexts. Hidden (dot-folder) and outside the workspace,
/// so the agent's `ls`/`edit`/`bash` and the UI file listings never see it.
pub const CONTEXT_DIR: &str = ".pi";
/// Reserved folder where pi writes the session files it creates itself (the `fork` command); also
/// the cwd pi starts in, before `switch_session` moves it to a chat's workspace.
pub const STAGING_DIR: &str = "_pi";

/// Sub-folder of a chat with its Python environment (packages installed for that chat only).
/// Dot-named and outside `workspace/`, so file listings and the asset protocol never show it.
pub const VENV_DIR: &str = ".venv";
/// Sub-folder of a chat with the copies of the user's files taken before `apply_file` replaced them
/// (`documents/`). Dot-named and outside `workspace/`: hidden from listings, deleted with the chat.
pub const BACKUPS_DIR: &str = ".backups";
/// Sub-folder of the workspace used as the temporary folder of the chat's `bash`.
pub const TMP_DIR: &str = ".tmp";
/// Sub-folder of the workspace with the caches of the chat's scripts (matplotlib's font cache...).
pub const CACHE_DIR: &str = ".cache";

/// `<data>/sessions/<dir>/.venv`: the chat's Python environment, created lazily (`python::session`).
pub fn venv_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(session_root(data, dir)?.join(VENV_DIR))
}

/// `<data>/sessions/<dir>/.backups`: snapshots of the user's files replaced by `apply_file`.
pub fn backups_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(session_root(data, dir)?.join(BACKUPS_DIR))
}

/// `<data>/sessions/<dir>/workspace/.tmp`: TMP/TEMP/TMPDIR of the chat's `bash`, emptied at startup.
pub fn tmp_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(workspace_dir(data, dir)?.join(TMP_DIR))
}

/// `<data>/sessions/<dir>/workspace/.cache`: caches of the chat's scripts.
pub fn cache_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(workspace_dir(data, dir)?.join(CACHE_DIR))
}

/// `<data>/python`: everything the app keeps to run the agent's Python scripts (see `python/`).
pub fn python_root(data: &Path) -> PathBuf {
  data.join("python")
}

/// `<data>/python/uv-cache`: uv's wheel cache (`UV_CACHE_DIR`), shared by every uv run of the app.
pub fn uv_cache_dir(data: &Path) -> PathBuf {
  python_root(data).join("uv-cache")
}

/// `<data>/python/uv-python`: the CPython builds uv downloads (`UV_PYTHON_INSTALL_DIR`).
pub fn uv_python_dir(data: &Path) -> PathBuf {
  python_root(data).join("uv-python")
}

/// `<data>/python/shared-env`: the base packages every chat sees, installed by copy and read-only.
pub fn shared_env_dir(data: &Path) -> PathBuf {
  python_root(data).join("shared-env")
}

/// `<data>/python/shared-constraints.txt`: `uv pip freeze` of the shared environment, used as
/// constraints when a chat installs extra packages.
pub fn shared_constraints_file(data: &Path) -> PathBuf {
  python_root(data).join("shared-constraints.txt")
}

/// Folder under the app data with one sub-folder per agent.
pub const AGENTS_DIR: &str = "agents";

/// Folder names under `sessions/` that never belong to a chat.
const RESERVED: &[&str] = &[STAGING_DIR];

/// True when `name` is a reserved folder of `sessions/` (`_pi`).
///
/// The comparison ignores ASCII case because macOS and Windows file systems are case-insensitive
/// by default: a chat called `_PI` would otherwise land in the staging folder. Cleanup and
/// cascade delete use this to leave that folder alone.
pub fn is_reserved(name: &str) -> bool {
  RESERVED.iter().any(|r| name.eq_ignore_ascii_case(r))
}

/// Error for an id that is not usable as a folder or file name.
fn invalid_id(what: &str) -> StoreError {
  StoreError::new("invalid_id", format!("invalid {what}"))
}

/// Validates the folder id of a chat: a safe id that is not a reserved folder name.
///
/// `is_safe_id` alone would accept `_pi` (underscores are allowed in ids), which would make a chat share
/// the staging folder.
fn check_dir_id(dir: &str) -> Result<()> {
  if is_safe_id(dir) && !is_reserved(dir) { Ok(()) } else { Err(invalid_id("conversation folder")) }
}

/// `<data>/sessions`: parent of every chat folder.
pub fn sessions_root(data: &Path) -> PathBuf {
  data.join(SESSIONS_DIR)
}

/// `<data>/sessions/_pi`: where pi writes the session files it creates (not a chat folder).
pub fn staging_dir(data: &Path) -> PathBuf {
  sessions_root(data).join(STAGING_DIR)
}

/// `<data>/sessions/<dir>`: folder of a root chat; `dir` is `conversations.session_dir` of the index.
///
/// Fails with `invalid_id` when `dir` is empty, too long, has separators or dots, or is reserved.
pub fn session_root(data: &Path, dir: &str) -> Result<PathBuf> {
  check_dir_id(dir)?;
  Ok(sessions_root(data).join(dir))
}

/// `<data>/sessions/<dir>/uploads`: the user's attachments (`uploads/<uuid>/<name>` below it).
pub fn uploads_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(session_root(data, dir)?.join(UPLOADS_DIR))
}

/// `<data>/sessions/<dir>/workspace`: files written by the agent, and the cwd of pi's tools.
pub fn workspace_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(session_root(data, dir)?.join(WORKSPACE_DIR))
}

/// `<data>/sessions/<dir>/.pi`: the JSONL contexts of the root chat and of all its branches.
pub fn context_dir(data: &Path, dir: &str) -> Result<PathBuf> {
  Ok(session_root(data, dir)?.join(CONTEXT_DIR))
}

/// `<data>/sessions/<dir>/.pi/<chat id>.jsonl`: pi's context of one chat.
///
/// `dir` is the folder of the ROOT chat and `chat_id` the id of the chat itself (a branch has its
/// own file in its root's folder). Both are validated; `chat_id` may equal a reserved name only
/// because it is a file name here, but it is refused anyway to keep one rule for every id.
pub fn context_file(data: &Path, dir: &str, chat_id: &str) -> Result<PathBuf> {
  if !is_safe_id(chat_id) || is_reserved(chat_id) {
    return Err(invalid_id("conversation id"));
  }
  Ok(context_dir(data, dir)?.join(format!("{chat_id}.jsonl")))
}

/// `<data>/agents`: parent of every agent folder.
pub fn agents_root(data: &Path) -> PathBuf {
  data.join(AGENTS_DIR)
}

/// `<data>/agents/<slug>`: folder of one agent. Fails with `invalid_id` for a malformed slug.
pub fn agent_dir(data: &Path, slug: &str) -> Result<PathBuf> {
  if is_safe_id(slug) { Ok(agents_root(data).join(slug)) } else { Err(invalid_id("agent")) }
}

/// Folder under the app data with one sub-folder per installed plugin (see `plugins/`).
pub const PLUGINS_DIR: &str = "plugins";
/// Sub-folder of `plugins/` where imports wait for the user's confirmation. Dot-named so it can
/// never be a plugin id (ids are `[a-z0-9-]`).
pub const PLUGINS_STAGING_DIR: &str = ".staging";

/// `<data>/plugins`: parent of every plugin folder.
pub fn plugins_root(data: &Path) -> PathBuf {
  data.join(PLUGINS_DIR)
}

/// `<data>/plugins/<id>`: root of one plugin (Claude plugin layout). Fails with `invalid_id` for
/// a malformed id; the staging folder name is not a valid id, so it can never be addressed here.
pub fn plugin_dir(data: &Path, id: &str) -> Result<PathBuf> {
  if is_safe_id(id) { Ok(plugins_root(data).join(id)) } else { Err(invalid_id("plugin")) }
}

/// `<data>/plugins/installed.json`: registry of what is installed (version, origin, hash).
pub fn plugins_installed_file(data: &Path) -> PathBuf {
  plugins_root(data).join("installed.json")
}

/// `<data>/plugins/marketplaces.json`: the marketplaces the user follows (see `plugins/marketplace.rs`).
/// A file, so it can never be taken for a plugin folder.
pub fn plugins_marketplaces_file(data: &Path) -> PathBuf {
  plugins_root(data).join("marketplaces.json")
}

/// `<data>/plugins/.marketplaces`: the last catalog read from each marketplace, one
/// `<id>.json` each. Dot-named so it can never be a plugin id.
pub fn plugins_market_cache_dir(data: &Path) -> PathBuf {
  plugins_root(data).join(".marketplaces")
}

/// `<data>/plugins/.icons`: plugin icons downloaded for the marketplace (see `plugins/icons.rs`).
pub fn plugins_icons_dir(data: &Path) -> PathBuf {
  plugins_root(data).join(".icons")
}

/// `<data>/plugins/.staging`: imports waiting to be confirmed or discarded.
pub fn plugins_staging_root(data: &Path) -> PathBuf {
  plugins_root(data).join(PLUGINS_STAGING_DIR)
}

/// `<data>/plugins/.staging/<id>`: one pending import. Fails with `invalid_id` unless `id` is a
/// plain safe name (the id comes from the WebView).
pub fn plugins_staging_dir(data: &Path, id: &str) -> Result<PathBuf> {
  if is_safe_id(id) { Ok(plugins_staging_root(data).join(id)) } else { Err(invalid_id("staging")) }
}

/// `<data>/plugins/.data/<id>`: folder a plugin's MCP servers may keep files in
/// (`${CLAUDE_PLUGIN_DATA}`). Separate from the plugin folder so an update does not wipe it. The
/// dot-named parent can never be a plugin id.
pub fn plugin_data_dir(data: &Path, id: &str) -> Result<PathBuf> {
  if is_safe_id(id) {
    Ok(plugins_root(data).join(".data").join(id))
  } else {
    Err(invalid_id("plugin"))
  }
}

/// `<data>/plugins/.config/<id>.json`: the values the user entered for a plugin's MCP servers
/// (the non-secret ones) and the names of the secrets kept in the keychain. See `plugins/config.rs`.
pub fn plugin_config_file(data: &Path, id: &str) -> Result<PathBuf> {
  if is_safe_id(id) {
    Ok(plugins_root(data).join(".config").join(format!("{id}.json")))
  } else {
    Err(invalid_id("plugin"))
  }
}

/// `<data>/plugins/personal/skills`: skills the user wrote, the `skills/` of the `personal` plugin.
pub fn personal_skills_dir(data: &Path) -> PathBuf {
  plugins_root(data).join("personal").join("skills")
}

/// `<data>/pi`: pi's configuration folder (`PI_CODING_AGENT_DIR`).
pub fn pi_dir(data: &Path) -> PathBuf {
  data.join("pi")
}

/// `<data>/pi/aion`: files the shell writes for pi's AION extensions. A folder name of our own, so pi
/// does not auto-load it (it only scans `extensions/`) and it never clashes with pi's files.
pub fn pi_aion_dir(data: &Path) -> PathBuf {
  pi_dir(data).join("aion")
}

/// `<data>/pi/aion-runs/<run_id>`: private copy of the `active-*` files for ONE automation run.
/// A run has its own pi next to the shared one, so it must not touch the global files (see
/// `automations/runner.rs`). Removed when the run ends.
pub fn aion_run_dir(data: &Path, run_id: &str) -> PathBuf {
  pi_dir(data).join("aion-runs").join(run_id)
}

/// `<data>/pi/aion-side/<lane>`: private copy of the `active-*` files for one side lane, the pi that
/// answers a side thread while the main one answers its parent (see `lane.rs`). Kept between runs.
pub fn aion_side_dir(data: &Path, lane: &str) -> PathBuf {
  pi_dir(data).join("aion-side").join(lane)
}

/// `<dir>/active-instructions.md`: instructions of the agent answering the current turn,
/// written by `profiles.rs` and read by the `aion-prompt` extension. `dir` is the shared
/// `pi/aion` folder or a per-run folder.
pub fn active_instructions_file_in(dir: &Path) -> PathBuf {
  dir.join("active-instructions.md")
}

/// `<dir>/attached-folders.json`: JSON list of the folders attached to the chat answering the
/// current turn, read by `aion-prompt`.
pub fn attached_folders_file_in(dir: &Path) -> PathBuf {
  dir.join("attached-folders.json")
}

/// `<dir>/active-plugins.json`: skills and MCP servers of the agent answering the current turn,
/// read by `aion-plugins`, `aion-mcp` and the permission gate.
pub fn active_plugins_file_in(dir: &Path) -> PathBuf {
  dir.join("active-plugins.json")
}

/// `<dir>/active-project.json`: project of the chat about to answer (`null` outside projects),
/// read by `aion-prompt`, see `crate::projects::active`.
pub fn active_project_file_in(dir: &Path) -> PathBuf {
  dir.join("active-project.json")
}

/// `<dir>/active-side-thread.md`: what the side thread about to answer was opened from (empty for any
/// other chat), read by the `aion-prompt` extension. See `store::side_threads::context`.
pub fn active_side_thread_file_in(dir: &Path) -> PathBuf {
  dir.join("active-side-thread.md")
}

/// Shared-pi version of [`active_instructions_file_in`].
pub fn active_instructions_file(data: &Path) -> PathBuf {
  active_instructions_file_in(&pi_aion_dir(data))
}

/// Shared-pi version of [`attached_folders_file_in`].
pub fn attached_folders_file(data: &Path) -> PathBuf {
  attached_folders_file_in(&pi_aion_dir(data))
}

/// Shared-pi version of [`active_plugins_file_in`].
pub fn active_plugins_file(data: &Path) -> PathBuf {
  active_plugins_file_in(&pi_aion_dir(data))
}

/// Shared-pi version of [`active_project_file_in`].
pub fn active_project_file(data: &Path) -> PathBuf {
  active_project_file_in(&pi_aion_dir(data))
}

/// Lexical containment: `path` starts with `root` and has no `..` component.
///
/// Works for paths that do not exist yet (a file about to be created). It does not resolve
/// symlinks, so use [`resolve_inside`] when the path exists and a link could point outside.
pub fn is_within(root: &Path, path: &Path) -> bool {
  path.starts_with(root) && !path.components().any(|c| matches!(c, Component::ParentDir))
}

/// Canonicalizes `candidate` and checks it is still inside the canonical `root`.
///
/// Canonicalizing resolves symlinks, so a link inside a chat folder that points elsewhere is
/// caught even though its lexical path looked fine. Both paths must exist; returns the canonical
/// candidate. Errors: `not_found` when either path is missing, `invalid_input` when it escapes.
pub fn resolve_inside(root: &Path, candidate: &Path) -> Result<PathBuf> {
  let real_root =
    root.canonicalize().map_err(|_| StoreError::new("not_found", "folder not found"))?;
  let real =
    candidate.canonicalize().map_err(|_| StoreError::new("not_found", "path not found"))?;
  if real.starts_with(&real_root) {
    Ok(real)
  } else {
    Err(StoreError::new("invalid_input", "path escapes its folder"))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Fresh data folder for one test.
  fn data_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("aion-layout-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  /// Scenario: every helper builds the documented tree for a valid chat folder.
  #[test]
  fn builds_the_documented_layout() {
    let d = Path::new("/data");
    assert_eq!(sessions_root(d), Path::new("/data/sessions"));
    assert_eq!(staging_dir(d), Path::new("/data/sessions/_pi"));
    assert_eq!(session_root(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1"));
    assert_eq!(uploads_dir(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1/uploads"));
    assert_eq!(workspace_dir(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1/workspace"));
    assert_eq!(context_dir(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1/.pi"));
    assert_eq!(venv_dir(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1/.venv"));
    assert_eq!(backups_dir(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1/.backups"));
    assert_eq!(tmp_dir(d, "abc-1").unwrap(), Path::new("/data/sessions/abc-1/workspace/.tmp"));
    assert_eq!(uv_cache_dir(d), Path::new("/data/python/uv-cache"));
    assert_eq!(shared_env_dir(d), Path::new("/data/python/shared-env"));
    assert!(venv_dir(d, "..").is_err() && tmp_dir(d, "_pi").is_err());
  }

  /// Scenario: a branch's context file lives in its root's `.pi/` folder, named after the branch.
  #[test]
  fn context_file_is_named_after_the_chat_inside_the_root_folder() {
    let d = Path::new("/data");
    assert_eq!(
      context_file(d, "root1", "branch2").unwrap(),
      Path::new("/data/sessions/root1/.pi/branch2.jsonl")
    );
    assert_eq!(
      context_file(d, "root1", "root1").unwrap(),
      Path::new("/data/sessions/root1/.pi/root1.jsonl")
    );
  }

  /// Scenario: ids that could leave the folder (or are empty/too long) never produce a path.
  #[test]
  fn rejects_unsafe_ids() {
    let d = Path::new("/data");
    let long = "a".repeat(65);
    for bad in ["", "..", ".", "a/b", "a\\b", "../x", "a b", "c:", long.as_str()] {
      assert_eq!(session_root(d, bad).unwrap_err().code, "invalid_id", "dir {bad:?}");
      assert_eq!(uploads_dir(d, bad).unwrap_err().code, "invalid_id");
      assert_eq!(workspace_dir(d, bad).unwrap_err().code, "invalid_id");
      assert_eq!(context_dir(d, bad).unwrap_err().code, "invalid_id");
      assert_eq!(context_file(d, "ok", bad).unwrap_err().code, "invalid_id", "chat id {bad:?}");
      assert_eq!(context_file(d, bad, "ok").unwrap_err().code, "invalid_id");
    }
  }

  /// Scenario: reserved folder names (any case) are recognised and refused as chat ids, since
  /// `is_safe_id` alone would accept them and the chat would share the staging folder.
  #[test]
  fn reserved_names_are_not_chat_folders() {
    for name in ["_pi", "_PI", "_Pi"] {
      assert!(is_reserved(name), "{name}");
      assert_eq!(session_root(Path::new("/d"), name).unwrap_err().code, "invalid_id");
      assert_eq!(context_file(Path::new("/d"), "ok", name).unwrap_err().code, "invalid_id");
    }
    for name in ["pi", "_pi2", "root", ""] {
      assert!(!is_reserved(name), "{name}");
    }
  }

  /// Scenario: agent folders and the files handed to pi follow the documented tree, and slugs that
  /// could leave the agents folder never produce a path.
  #[test]
  fn builds_agent_paths_and_rejects_unsafe_slugs() {
    let d = Path::new("/data");
    assert_eq!(agent_dir(d, "sales-1a2b").unwrap(), Path::new("/data/agents/sales-1a2b"));
    assert_eq!(active_instructions_file(d), Path::new("/data/pi/aion/active-instructions.md"));
    assert_eq!(active_plugins_file(d), Path::new("/data/pi/aion/active-plugins.json"));
    assert_eq!(attached_folders_file(d), Path::new("/data/pi/aion/attached-folders.json"));
    assert_eq!(active_project_file(d), Path::new("/data/pi/aion/active-project.json"));
    for bad in ["", "..", "a/b", "a\\b", "../sessions"] {
      assert_eq!(agent_dir(d, bad).unwrap_err().code, "invalid_id", "{bad:?}");
    }
  }

  /// Scenario: lexical containment accepts paths below the root (even if missing) and rejects
  /// siblings, other roots and any `..` component.
  #[test]
  fn is_within_is_lexical_and_refuses_parent_components() {
    let root = Path::new("/data/sessions");
    assert!(is_within(root, Path::new("/data/sessions/a/.pi/a.jsonl")));
    assert!(is_within(root, root));
    assert!(!is_within(root, Path::new("/data/other/a.jsonl")));
    assert!(!is_within(root, Path::new("/data/sessions2/a.jsonl")));
    assert!(!is_within(root, Path::new("/data/sessions/../secret")));
    assert!(!is_within(root, Path::new("/data/sessions/a/../../secret")));
  }

  /// Scenario: `resolve_inside` returns the canonical path of a real file in the folder and
  /// reports `not_found` for missing paths.
  #[test]
  fn resolve_inside_accepts_real_files_and_reports_missing_ones() {
    let data = data_dir("resolve-ok");
    let ws = workspace_dir(&data, "c1").unwrap();
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("a.txt"), "a").unwrap();
    let real = resolve_inside(&ws, &ws.join("a.txt")).unwrap();
    assert_eq!(real, ws.join("a.txt").canonicalize().unwrap());
    assert_eq!(resolve_inside(&ws, &ws.join("missing.txt")).unwrap_err().code, "not_found");
    assert_eq!(resolve_inside(&data.join("nope"), &ws).unwrap_err().code, "not_found");
    let _ = std::fs::remove_dir_all(&data);
  }

  /// Scenario: a symlink inside the workspace that points outside it, and a `..` path that
  /// resolves outside, are both refused even though they start with the workspace path.
  #[cfg(unix)]
  #[test]
  fn resolve_inside_refuses_symlinks_and_dotdot_that_escape() {
    use std::os::unix::fs::symlink;
    let data = data_dir("resolve-escape");
    let ws = workspace_dir(&data, "c1").unwrap();
    std::fs::create_dir_all(&ws).unwrap();
    let secret = data.join("secret.txt");
    std::fs::write(&secret, "s").unwrap();
    symlink(&secret, ws.join("link.txt")).unwrap();
    assert_eq!(resolve_inside(&ws, &ws.join("link.txt")).unwrap_err().code, "invalid_input");
    assert_eq!(
      resolve_inside(&ws, &ws.join("../../../secret.txt")).unwrap_err().code,
      "invalid_input"
    );
    let _ = std::fs::remove_dir_all(&data);
  }
}
