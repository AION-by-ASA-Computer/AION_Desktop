//! The plugins bundled with the app, embedded in the binary and written to disk at startup:
//! * `aion`: skills and the `browser` MCP server of the agent browser (served by the shell);
//! * `aion-gmail` and `aion-microsoft-365`: the connectors to the user's mailbox and work account,
//!   signed in by the shell (`connectors/`). They are plugins of their own, not part of `aion`, so
//!   an agent gets the mailbox only when the user turns that plugin on for it.
//!
//! Role: the sources live in the repository (`pi/plugins/<id>/`, Claude plugin format). The app
//! embeds each file with `include_str!` and [`write_builtin`] copies them into
//! `<data>/plugins/<id>/`, where the plugin store reads them like any other plugin. The folders are
//! rewritten at every start, so an app update refreshes them and a local edit never survives. What
//! the user typed for a plugin is stored elsewhere (`plugins/config.rs`) and is not touched.
//!
//! Called at startup by `plugins::prepare_at_startup`, before the plugin store lists plugins.
//! This module depends only on `std`, so it does not need the store types.

use std::io;
use std::path::Path;

/// Id and folder name of the main bundled plugin (skills and agent browser).
pub const BUILTIN_PLUGIN_ID: &str = "aion";
/// Id of the bundled Gmail connector. The `aion-` prefix keeps it clear of a plugin called `gmail`
/// that the user may have imported: [`write_builtin`] replaces the whole folder.
pub const GMAIL_PLUGIN_ID: &str = "aion-gmail";
/// Id of the bundled Microsoft 365 connector.
pub const MICROSOFT_PLUGIN_ID: &str = "aion-microsoft-365";

/// Every bundled plugin with its files.
pub const BUILTIN_PLUGINS: &[(&str, &[(&str, &str)])] = &[
  (BUILTIN_PLUGIN_ID, BUILTIN_FILES),
  (GMAIL_PLUGIN_ID, GMAIL_FILES),
  (MICROSOFT_PLUGIN_ID, MICROSOFT_FILES),
];

/// Whether `id` belongs to a bundled plugin. These ids are reserved: imports cannot use them, and
/// the plugins cannot be removed.
pub fn is_builtin(id: &str) -> bool {
  BUILTIN_PLUGINS.iter().any(|(builtin, _)| *builtin == id)
}

/// Every file of `pi/plugins/aion/`: (path relative to the plugin root, content).
///
/// A static table instead of walking the folder at runtime, because the repository folder does not
/// exist in an installed app. The test `table_matches_the_plugin_folder` fails when a file is added
/// to or removed from `pi/plugins/aion/` without updating this table.
pub const BUILTIN_FILES: &[(&str, &str)] = &[
  (".claude-plugin/plugin.json", include_str!("../../pi/plugins/aion/.claude-plugin/plugin.json")),
  // The agent browser's MCP server, served by the shell itself (`browser/mcp.rs`).
  (".mcp.json", include_str!("../../pi/plugins/aion/.mcp.json")),
  ("skills/browser/SKILL.md", include_str!("../../pi/plugins/aion/skills/browser/SKILL.md")),
  ("skills/charts/SKILL.md", include_str!("../../pi/plugins/aion/skills/charts/SKILL.md")),
  // One skill per Office format, so the model loads only the instructions of the file it works on.
  ("skills/docx/SKILL.md", include_str!("../../pi/plugins/aion/skills/docx/SKILL.md")),
  (
    "skills/file-search/SKILL.md",
    include_str!("../../pi/plugins/aion/skills/file-search/SKILL.md"),
  ),
  (
    "skills/long-documents/SKILL.md",
    include_str!("../../pi/plugins/aion/skills/long-documents/SKILL.md"),
  ),
  ("skills/pptx/SKILL.md", include_str!("../../pi/plugins/aion/skills/pptx/SKILL.md")),
  ("skills/xlsx/SKILL.md", include_str!("../../pi/plugins/aion/skills/xlsx/SKILL.md")),
];

/// Every file of `pi/plugins/aion-gmail/` (see [`BUILTIN_FILES`]).
const GMAIL_FILES: &[(&str, &str)] = &[
  (
    ".claude-plugin/plugin.json",
    include_str!("../../pi/plugins/aion-gmail/.claude-plugin/plugin.json"),
  ),
  (".mcp.json", include_str!("../../pi/plugins/aion-gmail/.mcp.json")),
  ("skills/gmail/SKILL.md", include_str!("../../pi/plugins/aion-gmail/skills/gmail/SKILL.md")),
];

/// Every file of `pi/plugins/aion-microsoft-365/` (see [`BUILTIN_FILES`]).
const MICROSOFT_FILES: &[(&str, &str)] = &[
  (
    ".claude-plugin/plugin.json",
    include_str!("../../pi/plugins/aion-microsoft-365/.claude-plugin/plugin.json"),
  ),
  (".mcp.json", include_str!("../../pi/plugins/aion-microsoft-365/.mcp.json")),
  (
    "skills/microsoft-365/SKILL.md",
    include_str!("../../pi/plugins/aion-microsoft-365/skills/microsoft-365/SKILL.md"),
  ),
];

/// Writes the bundled plugins into `<plugins_dir>/<id>/`, replacing the files already there.
///
/// Called once at startup with `<data>/plugins`. Each file goes through a temporary file and a rename,
/// so a crash never leaves a half-written `SKILL.md` that pi would show to the model. Files of the
/// folder that are no longer in the plugin's table (a skill removed by an update) are deleted: the
/// plugin folder is owned by the app.
pub fn write_builtin(plugins_dir: &Path) -> io::Result<()> {
  for (id, files) in BUILTIN_PLUGINS {
    write_plugin(&plugins_dir.join(id), files)?;
  }
  Ok(())
}

/// Writes one bundled plugin into `root` (see [`write_builtin`]).
fn write_plugin(root: &Path, files: &[(&str, &str)]) -> io::Result<()> {
  // Start from a clean folder so skills dropped by an update disappear, then write every file.
  match std::fs::remove_dir_all(root) {
    Ok(()) => {}
    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
    Err(e) => return Err(e),
  }
  for (relative, content) in files {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
      std::fs::create_dir_all(parent)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    std::fs::write(&tmp, content)?;
    std::fs::rename(&tmp, &path)?;
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use std::path::PathBuf;

  use super::*;

  /// Temporary folder removed when the test ends (also on failure).
  struct Tmp(PathBuf);
  impl Tmp {
    fn new(name: &str) -> Self {
      let dir = std::env::temp_dir().join(format!("aion-builtin-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      std::fs::create_dir_all(&dir).unwrap();
      Tmp(dir)
    }
  }
  impl Drop for Tmp {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  /// Source folder of a bundled plugin in the repository.
  fn source_dir(id: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../pi/plugins").join(id)
  }

  /// Relative paths (with `/`) of every file under `dir`.
  fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).unwrap() {
      let path = entry.unwrap().path();
      if path.is_dir() {
        walk(&path, base, out);
      } else {
        let relative = path.strip_prefix(base).unwrap();
        out.push(relative.to_string_lossy().replace('\\', "/"));
      }
    }
  }

  /// Scenario: a file is added to or removed from `pi/plugins/<id>/` and the table is not updated,
  /// or a plugin folder is added without a table. Each table must list exactly the files of its
  /// folder, with the same content.
  #[test]
  fn tables_match_the_plugin_folders() {
    let mut folders: Vec<String> = std::fs::read_dir(source_dir("."))
      .unwrap()
      .map(|e| e.unwrap())
      // The README next to the plugins is for developers.
      .filter(|e| e.path().is_dir())
      .map(|e| e.file_name().into_string().unwrap())
      .collect();
    folders.sort();
    let ids: Vec<&str> = BUILTIN_PLUGINS.iter().map(|(id, _)| *id).collect();
    assert_eq!(folders, ids, "BUILTIN_PLUGINS is out of date with pi/plugins/");
    for (id, files) in BUILTIN_PLUGINS {
      let root = source_dir(id);
      let mut on_disk = Vec::new();
      walk(&root, &root, &mut on_disk);
      on_disk.sort();
      let mut in_table: Vec<String> = files.iter().map(|(p, _)| p.to_string()).collect();
      in_table.sort();
      assert_eq!(on_disk, in_table, "the table of {id} is out of date with its folder");
      for (relative, content) in *files {
        assert_eq!(&std::fs::read_to_string(root.join(relative)).unwrap(), content, "{relative}");
      }
    }
  }

  /// Value of a frontmatter key (`key: value` on one line), if present.
  fn frontmatter<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let body = text.strip_prefix("---\n")?;
    let head = &body[..body.find("\n---")?];
    head.lines().find_map(|l| l.strip_prefix(&format!("{key}: ")))
  }

  /// Scenario: every bundled skill follows the Agent Skills rules the loader will enforce:
  /// `name` equals its folder name (lowercase, digits, hyphens, at most 64) and `description`
  /// is present and at most 1024 characters.
  #[test]
  fn every_skill_has_valid_frontmatter() {
    let mut skills = 0;
    for (relative, content) in BUILTIN_PLUGINS.iter().flat_map(|(_, files)| files.iter()) {
      let Some(folder) = relative.strip_prefix("skills/").and_then(|r| r.strip_suffix("/SKILL.md"))
      else {
        continue;
      };
      skills += 1;
      assert_eq!(
        frontmatter(content, "name"),
        Some(folder),
        "{relative}: name must equal the folder"
      );
      assert!(
        folder.len() <= 64
          && folder.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
      );
      let description = frontmatter(content, "description").unwrap_or_default();
      assert!(!description.is_empty() && description.len() <= 1024, "{relative}: bad description");
    }
    assert!(skills >= 3, "the plugin must ship its skills");
  }

  /// Scenario: every manifest names the reserved id of its plugin, and only those ids are reserved.
  #[test]
  fn manifests_name_their_plugin() {
    for (id, files) in BUILTIN_PLUGINS {
      let (_, manifest) = files.iter().find(|(p, _)| *p == ".claude-plugin/plugin.json").unwrap();
      assert!(manifest.contains(&format!("\"name\": \"{id}\"")), "{id}");
      assert!(is_builtin(id));
    }
    assert!(!is_builtin("gmail") && !is_builtin("personal"));
  }

  /// Scenario: the first start writes every file; a later start discards a local edit and a stale
  /// file left by a previous version, and leaves other plugins alone.
  #[test]
  fn write_builtin_creates_and_refreshes_the_folder() {
    let tmp = Tmp::new("write");
    write_builtin(&tmp.0).unwrap();
    for (id, files) in BUILTIN_PLUGINS {
      for (relative, content) in *files {
        assert_eq!(&std::fs::read_to_string(tmp.0.join(id).join(relative)).unwrap(), content);
      }
    }
    // Local edit, stale skill from an older version, and a plugin of the user.
    let skill = tmp.0.join("aion/skills/charts/SKILL.md");
    std::fs::write(&skill, "edited").unwrap();
    std::fs::create_dir_all(tmp.0.join("aion/skills/old")).unwrap();
    std::fs::write(tmp.0.join("aion/skills/old/SKILL.md"), "old").unwrap();
    std::fs::create_dir_all(tmp.0.join("mine")).unwrap();
    write_builtin(&tmp.0).unwrap();
    assert_ne!(std::fs::read_to_string(&skill).unwrap(), "edited");
    assert!(!tmp.0.join("aion/skills/old").exists());
    assert!(tmp.0.join("mine").is_dir());
  }
}
