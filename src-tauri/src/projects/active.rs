//! The project of the chat about to answer, as the `aion-prompt` extension reads it.
//!
//! Role: before EVERY prompt `profiles::profile_activate` calls [`write_active_project`], which
//! rescans the project folder (the "scan before each turn" of the design: there is no watcher),
//! queues the PDFs whose text is missing and writes `pi/aion/active-project.json`. The extension
//! turns it into the "Project workspace" section of the system prompt, the desktop version of
//! AION's `build_project_prompt` (`src/projects/workspace.py`): instructions plus the LIST of the
//! documents (no text: the agent opens what it needs with its read / grep tools, no RAG).
//! A chat outside any project gets `null`, so a project never leaks into the next chat.

use std::path::Path;

use serde_json::json;

use super::disk::{self, Scan};
use super::extraction::{ExtractEnv, ExtractQueue};
use super::store::ProjectRow;
use crate::layout;
use crate::store::{Result, StoreError};

/// Most documents listed in the prompt: the list goes into every turn, so a folder with thousands
/// of files is cut (the agent can still list the folder itself with its tools).
const PROMPT_MAX_DOCUMENTS: usize = 300;

/// Scans the folder of `project` (queuing the stale PDFs when `env` is known) and returns the scan.
/// Error `project_folder_missing` when the folder is gone (moved or renamed in Finder).
pub fn scan_project(
  project: &ProjectRow,
  queue: &ExtractQueue,
  env: Option<&ExtractEnv>,
) -> Result<Scan> {
  let root = project.root();
  let mut scan = disk::scan(&root, &|p| queue.is_busy(p))?;
  if let Some(env) = env {
    queue.enqueue(env, &root, std::mem::take(&mut scan.to_extract));
  }
  Ok(scan)
}

/// Test shortcut: [`write_active_project_in`] on the main pi's folder.
#[cfg(test)]
pub fn write_active_project(
  data: &Path,
  project: Option<&ProjectRow>,
  queue: &ExtractQueue,
  env: Option<&ExtractEnv>,
) -> Result<()> {
  write_active_project_in(&layout::pi_aion_dir(data), project, queue, env)
}

/// Writes `active-project.json` for the chat about to answer into `dir` (the folder of its pi
/// process): `null` without a project, else the project's name, folder, instructions and documents.
/// Fails with `project_folder_missing` when the folder cannot be found, so no turn runs with a
/// working folder that does not exist.
pub fn write_active_project_in(
  dir: &Path,
  project: Option<&ProjectRow>,
  queue: &ExtractQueue,
  env: Option<&ExtractEnv>,
) -> Result<()> {
  let file = layout::active_project_file_in(dir);
  if let Some(parent) = file.parent() {
    std::fs::create_dir_all(parent)?;
  }
  let Some(project) = project else {
    return crate::profiles::write_atomic(&file, "null");
  };
  let scan = match scan_project(project, queue, env) {
    Ok(scan) => scan,
    Err(e) => {
      // The previous chat's project must not stay in the file even when this turn is refused.
      crate::profiles::write_atomic(&file, "null")?;
      return Err(e);
    }
  };
  let instructions = disk::read_soul(&project.root())?;
  let documents: Vec<_> = scan
    .files
    .iter()
    .take(PROMPT_MAX_DOCUMENTS)
    .map(
      |f| json!({ "path": f.path, "kind": f.kind, "status": f.status, "text_path": f.text_path }),
    )
    .collect();
  let json = json!({
    "version": 1,
    "name": project.name,
    "description": project.description,
    "root": project.root_path,
    "instructions": instructions,
    "documents": documents,
    "truncated": scan.truncated || scan.files.len() > PROMPT_MAX_DOCUMENTS,
  });
  crate::profiles::write_atomic(&file, &serde_json::to_string_pretty(&json)?)
}

/// Error for a project whose folder is gone, shared by the commands that need the folder.
pub fn folder_missing() -> StoreError {
  StoreError::new("project_folder_missing", "the project folder does not exist")
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::Value;

  /// Scenario: a project chat gets its name, folder, instructions and documents in
  /// `active-project.json`; the next classic chat gets `null`; a project whose folder is gone
  /// fails with `project_folder_missing` and leaves `null` behind.
  #[test]
  fn writes_and_clears_the_active_project() {
    let base = std::env::temp_dir().join(format!("aion-active-project-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let data = base.join("data");
    let root = base.join("Project");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("brief.md"), "x").unwrap();
    disk::write_soul(&root, "Answer in Italian").unwrap();
    let mut project = ProjectRow {
      id: "p1".into(),
      slug: "p".into(),
      name: "Gara".into(),
      description: String::new(),
      root_path: root.to_string_lossy().into_owned(),
      created_at: "t".into(),
      updated_at: "t".into(),
      last_opened_at: None,
      color: None,
    };
    let queue = ExtractQueue::default();
    let read = || -> Value {
      serde_json::from_str(&std::fs::read_to_string(layout::active_project_file(&data)).unwrap())
        .unwrap()
    };

    write_active_project(&data, Some(&project), &queue, None).unwrap();
    let written = read();
    assert_eq!(written["name"], "Gara");
    assert_eq!(written["instructions"], "Answer in Italian");
    assert_eq!(written["documents"][0]["path"], "brief.md");
    assert_eq!(written["documents"][0]["status"], "direct");

    write_active_project(&data, None, &queue, None).unwrap();
    assert_eq!(read(), Value::Null);

    write_active_project(&data, Some(&project), &queue, None).unwrap();
    project.root_path = base.join("gone").to_string_lossy().into_owned();
    let err = write_active_project(&data, Some(&project), &queue, None).unwrap_err();
    assert_eq!(err.code, "project_folder_missing");
    assert_eq!(read(), Value::Null);
    let _ = std::fs::remove_dir_all(&base);
  }
}
