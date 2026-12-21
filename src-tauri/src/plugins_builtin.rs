//! The plugin bundled with the app ("aion"), embedded in the binary and written to disk at startup.
//! It brings skills and the `browser` MCP server of the agent browser (served by the shell).
//!
//! Role: the source of the plugin lives in the repository (`pi/plugins/aion/`, Claude plugin
//! format). The app embeds each file with `include_str!` and [`write_builtin`] copies them into
//! `<data>/plugins/aion/`, where the plugin store reads them like any other plugin. The folder is
//! rewritten at every start, so an app update refreshes the skills and a local edit never survives.
//!
//! Called at startup by `plugins::prepare_at_startup`, before the plugin store lists plugins.
//! This module depends only on `std`, so it does not need the store types.

use std::io;
use std::path::Path;

/// Id and folder name of the bundled plugin. It is reserved: imports cannot use it.
pub const BUILTIN_PLUGIN_ID: &str = "aion";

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
  (
    "skills/file-search/SKILL.md",
    include_str!("../../pi/plugins/aion/skills/file-search/SKILL.md"),
  ),
  (
    "skills/long-documents/SKILL.md",
    include_str!("../../pi/plugins/aion/skills/long-documents/SKILL.md"),
  ),
  (
    "skills/office-documents/SKILL.md",
    include_str!("../../pi/plugins/aion/skills/office-documents/SKILL.md"),
  ),
];

/// Writes the bundled plugin into `<plugins_dir>/aion/`, replacing the files already there.
///
/// Called once at startup with `<data>/plugins`. Each file goes through a temporary file and a rename,
/// so a crash never leaves a half-written `SKILL.md` that pi would show to the model. Files of the
/// folder that are no longer in [`BUILTIN_FILES`] (a skill removed by an update) are deleted: the
/// plugin folder is owned by the app.
pub fn write_builtin(plugins_dir: &Path) -> io::Result<()> {
  let root = plugins_dir.join(BUILTIN_PLUGIN_ID);
  // Start from a clean folder so skills dropped by an update disappear, then write every file.
  match std::fs::remove_dir_all(&root) {
    Ok(()) => {}
    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
    Err(e) => return Err(e),
  }
  for (relative, content) in BUILTIN_FILES {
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

  /// Source folder of the plugin in the repository.
  fn source_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../pi/plugins/aion")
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

  /// Scenario: a file is added to or removed from `pi/plugins/aion/` and the table is not updated.
  /// The table must list exactly the files of the folder, with the same content.
  #[test]
  fn table_matches_the_plugin_folder() {
    let root = source_dir();
    let mut on_disk = Vec::new();
    walk(&root, &root, &mut on_disk);
    on_disk.sort();
    let mut in_table: Vec<String> = BUILTIN_FILES.iter().map(|(p, _)| p.to_string()).collect();
    in_table.sort();
    assert_eq!(on_disk, in_table, "BUILTIN_FILES is out of date with pi/plugins/aion/");
    for (relative, content) in BUILTIN_FILES {
      assert_eq!(&std::fs::read_to_string(root.join(relative)).unwrap(), content, "{relative}");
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
    for (relative, content) in BUILTIN_FILES {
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

  /// Scenario: the manifest is valid JSON and names the reserved plugin id.
  #[test]
  fn manifest_names_the_builtin_plugin() {
    let (_, manifest) =
      BUILTIN_FILES.iter().find(|(p, _)| *p == ".claude-plugin/plugin.json").unwrap();
    assert!(manifest.contains(&format!("\"name\": \"{BUILTIN_PLUGIN_ID}\"")));
  }

  /// Scenario: the first start writes every file; a later start discards a local edit and a stale
  /// file left by a previous version, and leaves other plugins alone.
  #[test]
  fn write_builtin_creates_and_refreshes_the_folder() {
    let tmp = Tmp::new("write");
    write_builtin(&tmp.0).unwrap();
    for (relative, content) in BUILTIN_FILES {
      assert_eq!(&std::fs::read_to_string(tmp.0.join("aion").join(relative)).unwrap(), content);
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
