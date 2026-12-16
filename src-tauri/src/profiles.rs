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

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, State};

use crate::layout;
use crate::store::{DEFAULT_PROFILE, IndexState, Result, StoreError, conversations};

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
const NAME_MAX: usize = 128;
const DESCRIPTION_MAX: usize = 1_000;
const INSTRUCTIONS_MAX: usize = 20_000;

/// How much of the name goes into the slug: with the random suffix it stays well under the 64
/// characters `is_safe_id` allows.
const SLUG_NAME_MAX: usize = 40;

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
}

/// Editable fields, as sent by the editor dialog for both create and update.
#[derive(Debug, Clone, Deserialize)]
pub struct ProfileInput {
  pub name: String,
  #[serde(default)]
  pub description: String,
  #[serde(default)]
  pub instructions: String,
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
    Ok(Self { name, description, instructions: self.instructions })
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
fn write_atomic(path: &Path, text: &str) -> Result<()> {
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

/// Writes the instructions of agent `slug` where pi's `aion-prompt` extension reads them.
///
/// An unknown slug (deleted agent) means the built-in agent. Only the instructions are read, not the
/// card, so a damaged card does not block the chat; unreadable instructions do, because answering as a
/// different agent would be worse than a visible error.
pub fn activate(data: &Path, slug: &str) -> Result<()> {
  let exists = layout::agent_dir(data, slug).is_ok_and(|dir| dir.join(META_FILE).is_file());
  let instructions = read_instructions(data, if exists { slug } else { DEFAULT_PROFILE })?;
  let file = layout::active_instructions_file(data);
  if let Some(parent) = file.parent() {
    std::fs::create_dir_all(parent)?;
  }
  write_atomic(&file, &instructions)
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

/// Makes the agent of a chat the active one for pi. Called by the chat adapter before EVERY prompt
/// (`ui/src/data/adapters/pi/session-sync.ts`): pi is one process shared by all chats, and only one
/// turn runs at a time, so a single "active" file is enough.
#[tauri::command]
pub async fn profile_activate(
  app: AppHandle,
  state: State<'_, IndexState>,
  conversation_id: String,
) -> Result<()> {
  let chat = state.with(|c| conversations::get(c, &conversation_id))?;
  // A chat not stored yet has no agent of its own: it starts with the built-in one.
  let slug = chat.as_ref().and_then(|c| c["profile_slug"].as_str()).unwrap_or(DEFAULT_PROFILE);
  activate(&data_dir(&app)?, slug)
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

  fn input(name: &str, instructions: &str) -> ProfileInput {
    ProfileInput { name: name.into(), description: " d ".into(), instructions: instructions.into() }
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
}
