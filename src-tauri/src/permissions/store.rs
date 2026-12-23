//! Permissions of a chat in the conversation index: key `permissions` of its metadata.
//!
//! Role: the only code that writes that key. Keeping it in the metadata needs no migration and gives
//! branches the right behaviour for free: a branch continues the same chat in the same workspace, and
//! `store/branches.rs` copies the metadata, so it inherits mode and grants.
//!
//! Reading never fails on bad content: anything missing or damaged counts as the defaults of a new
//! chat, "auto, nothing enabled" (never full access). Called by [`super::commands`] (menu and
//! attached folders) and [`super::gate`] (cards).

use rusqlite::Connection;
use serde_json::{Value, json};

use super::{ChatPermissions, Grant, GrantKind, Mode};
use crate::store::{Result, conversations};

/// Metadata key. `conversations::update_metadata`, which serves the WebView, refuses it.
pub const KEY: &str = "permissions";

/// Version of the saved form. An unknown one is ignored, like damaged content.
const VERSION: u64 = 1;

/// Reads the saved form, dropping whatever does not parse.
fn parse(saved: &Value) -> ChatPermissions {
  if saved["version"].as_u64() != Some(VERSION) {
    return ChatPermissions::default();
  }
  let mode = serde_json::from_value::<Mode>(saved["mode"].clone()).unwrap_or_default();
  let grants = saved["grants"].as_array().map(Vec::as_slice).unwrap_or_default();
  // One damaged grant is lost alone: it only means one more question.
  let grants = grants.iter().filter_map(|g| serde_json::from_value(g.clone()).ok()).collect();
  ChatPermissions { mode, grants }
}

/// Mode and grants of a chat. A chat not stored yet has the defaults.
pub fn load(conn: &Connection, chat: &str) -> Result<ChatPermissions> {
  let chat = conversations::get(conn, chat)?;
  Ok(chat.map(|c| parse(&c["metadata"][KEY])).unwrap_or_default())
}

/// Saves the permissions, creating the chat when needed: the mode can be chosen before the first
/// message, like the model.
fn save(conn: &Connection, chat: &str, perms: &ChatPermissions) -> Result<()> {
  let value = json!({ "version": VERSION, "mode": perms.mode, "grants": perms.grants });
  conversations::merge_metadata(conn, chat, &json!({ KEY: value }))
}

/// Changes the mode, keeping the grants: going back to a stricter one finds them again.
pub fn set_mode(conn: &Connection, chat: &str, mode: Mode) -> Result<()> {
  let mut perms = load(conn, chat)?;
  perms.mode = mode;
  save(conn, chat, &perms)
}

/// True when both grants speak of the same thing, whatever access they give.
fn same_subject(a: &GrantKind, b: &GrantKind) -> bool {
  match (a, b) {
    (
      GrantKind::Path { path: p, directory: d, .. },
      GrantKind::Path { path: q, directory: e, .. },
    ) => p == q && d == e,
    _ => a == b,
  }
}

/// Adds a grant, replacing one about the same file, folder or command.
pub fn add_grant(conn: &Connection, chat: &str, kind: GrantKind) -> Result<()> {
  let mut perms = load(conn, chat)?;
  perms.grants.retain(|g| !same_subject(&g.kind, &kind));
  perms.grants.push(Grant { id: uuid::Uuid::new_v4().to_string(), kind });
  save(conn, chat, &perms)
}

/// Detaches an attached folder: removes its grant and the "in this chat" answers about files and
/// folders inside it, which the user can no longer see or revoke one by one. An unknown id, or the
/// id of something that is not an attached folder, is not an error: nothing happens.
pub fn detach_folder(conn: &Connection, chat: &str, grant_id: &str) -> Result<()> {
  let mut perms = load(conn, chat)?;
  let Some(GrantKind::Folder { path: folder }) =
    perms.grants.iter().find(|g| g.id == grant_id).map(|g| g.kind.clone())
  else {
    return Ok(());
  };
  let folder = std::path::Path::new(&folder);
  perms.grants.retain(|g| match &g.kind {
    GrantKind::Folder { .. } => g.id != grant_id,
    // Compared by path components, so `/work/site-2` is not "inside" `/work/site`.
    GrantKind::Path { path, .. } => !std::path::Path::new(path).starts_with(folder),
    GrantKind::Command { .. } | GrantKind::PluginTool { .. } => true,
  });
  save(conn, chat, &perms)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::permissions::Access;
  use crate::store::{branches, open_in_memory};

  fn folder(path: &str, access: Access) -> GrantKind {
    GrantKind::Path { path: path.into(), directory: true, access }
  }

  fn attached(path: &str) -> GrantKind {
    GrantKind::Folder { path: path.into() }
  }

  fn command(text: &str) -> GrantKind {
    GrantKind::Command { command: text.into() }
  }

  /// Scenario: a new chat starts in Auto with nothing enabled; mode and grants then belong to that
  /// chat only and other settings saved in the metadata are left alone.
  #[test]
  fn permissions_belong_to_one_chat() {
    let conn = open_in_memory().unwrap();
    let fresh = load(&conn, "c1").unwrap();
    assert_eq!((fresh.mode, fresh.grants.len()), (Mode::Auto, 0));
    conversations::update_metadata(&conn, "c1", &json!({ "favorite": true })).unwrap();
    // Not the default, so the check below proves that the mode was saved.
    set_mode(&conn, "c1", Mode::Ask).unwrap();
    add_grant(&conn, "c1", folder("/x", Access::Read)).unwrap();
    let perms = load(&conn, "c1").unwrap();
    assert_eq!((perms.mode, perms.grants.len()), (Mode::Ask, 1));
    assert_eq!(conversations::get(&conn, "c1").unwrap().unwrap()["metadata"]["favorite"], true);
    assert_eq!(load(&conn, "c2").unwrap(), ChatPermissions::default());

    // Only attached folders are detached: the id of anything else, or an unknown one, does nothing.
    detach_folder(&conn, "c1", &perms.grants[0].id).unwrap();
    detach_folder(&conn, "c1", "unknown").unwrap();
    assert_eq!(load(&conn, "c1").unwrap().grants.len(), 1);
  }

  /// Scenario: detaching a folder also drops the card answers about what is inside it (the user can
  /// no longer see them) and nothing else, not even a neighbour whose name starts the same.
  #[test]
  fn detaching_a_folder_takes_its_answers_with_it() {
    let conn = open_in_memory().unwrap();
    add_grant(&conn, "c1", attached("/work/site")).unwrap();
    add_grant(&conn, "c1", attached("/work/other")).unwrap();
    add_grant(&conn, "c1", folder("/work/site/src", Access::Write)).unwrap();
    add_grant(&conn, "c1", folder("/work/site-2", Access::Write)).unwrap();
    let file =
      GrantKind::Path { path: "/work/site/a.txt".into(), directory: false, access: Access::Read };
    add_grant(&conn, "c1", file).unwrap();
    add_grant(&conn, "c1", command("npm test")).unwrap();
    let id = load(&conn, "c1").unwrap().grants[0].id.clone();
    detach_folder(&conn, "c1", &id).unwrap();
    let kinds: Vec<_> = load(&conn, "c1").unwrap().grants.into_iter().map(|g| g.kind).collect();
    assert_eq!(
      kinds,
      [attached("/work/other"), folder("/work/site-2", Access::Write), command("npm test")]
    );
  }

  /// Scenario: enabling the same folder again changes its access instead of adding a second entry.
  #[test]
  fn a_grant_about_the_same_thing_is_replaced() {
    let conn = open_in_memory().unwrap();
    add_grant(&conn, "c1", folder("/x", Access::Read)).unwrap();
    add_grant(&conn, "c1", folder("/x", Access::Write)).unwrap();
    add_grant(&conn, "c1", command("npm test")).unwrap();
    add_grant(&conn, "c1", command("npm test")).unwrap();
    let grants = load(&conn, "c1").unwrap().grants;
    assert_eq!(grants.len(), 2);
    assert_eq!(grants[0].kind, folder("/x", Access::Write));
  }

  /// Scenario: a branch made by editing a message starts with the permissions of its chat.
  #[test]
  fn a_branch_inherits_the_permissions() {
    let conn = open_in_memory().unwrap();
    let message = json!({ "id": "m1", "role": "user", "content": "hi" });
    conversations::upsert_message(&conn, "c1", &message).unwrap();
    set_mode(&conn, "c1", Mode::Full).unwrap();
    add_grant(&conn, "c1", command("npm test")).unwrap();
    let branch = branches::fork(&conn, "c1", "m1", "hello").unwrap();
    let id = branch["conversation_id"].as_str().unwrap();
    assert_eq!(load(&conn, id).unwrap(), load(&conn, "c1").unwrap());
  }

  /// Scenario: damaged or future content counts as the default mode, never as full access; a single
  /// damaged grant is lost alone.
  #[test]
  fn damaged_content_is_safe() {
    let conn = open_in_memory().unwrap();
    let put = |v: Value| conversations::merge_metadata(&conn, "c1", &json!({ KEY: v })).unwrap();
    for bad in [
      json!(null),
      json!("full"),
      json!({ "mode": "full" }),
      json!({ "version": 9, "mode": "full" }),
    ] {
      put(bad);
      assert_eq!(load(&conn, "c1").unwrap(), ChatPermissions::default());
    }
    put(json!({ "version": 1, "mode": "godlike", "grants": [
      { "id": "a", "kind": "command" },
      { "id": "b", "kind": "command", "command": "ls" },
    ]}));
    let perms = load(&conn, "c1").unwrap();
    assert_eq!((perms.mode, perms.grants.len()), (Mode::Auto, 1));
  }

  /// Scenario: the WebView cannot give itself permissions through the generic metadata command.
  #[test]
  fn the_generic_command_refuses_the_key() {
    let conn = open_in_memory().unwrap();
    let patch = json!({ KEY: { "version": 1, "mode": "full", "grants": [] } });
    let err = conversations::update_metadata(&conn, "c1", &patch).unwrap_err();
    assert_eq!(err.code, "invalid_input");
    assert_eq!(load(&conn, "c1").unwrap(), ChatPermissions::default());
  }

  /// Scenario: a chat saved by an earlier build with MCP grants still loads; those grants are
  /// dropped and the others kept (calls to the agent's servers pass without them).
  #[test]
  fn old_mcp_grants_are_ignored() {
    let conn = open_in_memory().unwrap();
    conversations::merge_metadata(
      &conn,
      "c1",
      &json!({ KEY: { "version": 1, "mode": "auto", "grants": [
        { "id": "a", "kind": "mcp_server", "plugin": "acme", "server": "s" },
        { "id": "b", "kind": "mcp_tool", "plugin": "acme", "server": "s", "tool": "t" },
        { "id": "c", "kind": "command", "command": "ls" },
      ]}}),
    )
    .unwrap();
    let perms = load(&conn, "c1").unwrap();
    assert_eq!(perms.mode, Mode::Auto);
    assert_eq!(perms.grants.len(), 1);
  }
}
