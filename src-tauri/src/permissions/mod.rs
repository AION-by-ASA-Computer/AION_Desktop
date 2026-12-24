//! Permissions of the agent: what it may do in a chat without asking.
//!
//! Role: pi has no permission system, so every tool call is first judged here. This module holds the
//! types and [`decide`], the one function that answers "go ahead", "ask the user" or "refuse". It
//! starts nothing and stores nothing, which keeps every rule testable without pi.
//!
//! * [`paths`]: which file a call really touches, and the places that are always protected;
//! * [`bash`]: the few shell commands known to only read;
//! * [`store`]: mode and grants of a chat, saved in its metadata;
//! * [`gate`]: the private channel with the `aion-permissions` extension, which asks for a decision
//!   before every tool call and shows the question;
//! * [`commands`]: the Tauri commands behind the menu and the attached folders in the composer.
//!
//! This is CONSENT, not isolation: there is no sandbox, by product decision, because the agent must
//! work on the user's real computer. A command the user approves can do whatever the user can.
//! See `docs/architettura.md`, "Permessi dell'agente".

pub mod bash;
pub mod commands;
pub mod gate;
pub mod paths;
pub mod store;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::plugins::mcp;
use crate::profiles::ServerRef;
use paths::{Places, Target};

/// How much the agent may do on its own in a chat.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
  /// Writing in the chat's workspace and in attached folders, and known read-only commands, pass;
  /// the rest asks. Where every new chat starts.
  #[default]
  Auto,
  /// Everything that writes or runs asks.
  Ask,
  /// Nothing asks.
  Full,
}

/// What may be done with a path. `Write` includes reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Access {
  Read,
  Write,
}

/// Something the user enabled for one chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GrantKind {
  /// A file, or a folder with everything below it. `path` is canonical.
  ///
  /// Chats saved by an earlier build may still hold `mcp_server` / `mcp_tool` grants; they no longer
  /// parse and [`store::load`] drops them silently: the only effect is one more question.
  Path { path: String, directory: bool, access: Access },
  /// A folder the user attached to the chat ("pointed at", not copied). It behaves like the chat's
  /// own workspace: reading passes in every mode, writing passes only in Auto and asks in Ask, so
  /// there is no access to choose. `path` is canonical. Created by [`commands`] when the user picks
  /// the folder in the system dialog and removed with the chip in the composer.
  Folder { path: String },
  /// One shell command, character by character. No prefixes: `npm test` must not cover
  /// `npm test; something else`.
  Command { command: String },
  /// One tool of a plugin, by the name pi gives it, whatever its arguments. Not the whole server:
  /// allowing "create a draft" must not allow "send".
  PluginTool { tool: String },
}

/// When the tools of one plugin ask, chosen by the user on the plugin's page. It is about the
/// plugin, so it counts in every chat and for every agent that uses it.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginRule {
  /// Never asks.
  Allow = 0,
  /// Asks for every tool, reading included, even in full access.
  Ask = 2,
  /// Follows the mode of the chat (see [`decide_mcp`]). Also what an unknown saved value means:
  /// serde wants that variant last, so the numbers give the order from loosest to strictest.
  #[default]
  #[serde(other)]
  Chat = 1,
}

/// A grant with the id the composer uses to take an attached folder back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grant {
  pub id: String,
  #[serde(flatten)]
  pub kind: GrantKind,
}

/// Everything saved about the permissions of a chat. The default is what a new chat has.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct ChatPermissions {
  pub mode: Mode,
  pub grants: Vec<Grant>,
}

/// What surrounds a tool call: the folders of the chat and what its agent has.
#[derive(Debug, Clone)]
pub struct Context {
  pub places: Places,
  /// MCP servers of the agent that is answering, each with the rule of its plugin.
  pub servers: Vec<(ServerRef, PluginRule)>,
}

/// A tool call to judge.
#[derive(Debug, Clone)]
pub struct Request {
  pub tool: String,
  pub input: Value,
  /// pi says the MCP tool only reads (`readOnlyHint`, declared by the server itself).
  pub read_only: bool,
}

/// An answer the user can give on the card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
  Once,
  ChatFile,
  ChatFolder,
  ChatCommand,
  ChatTool,
  /// `apply_file`: write the result next to the original (`Name (1).ext`) instead of replacing it.
  Copy,
  /// `apply_file` found the file open in another program: try again (the user closed it).
  Retry,
  Deny,
}

/// What the card shows. It travels as JSON in the title of pi's question, so the UI never has to
/// take a sentence apart.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
  /// `path`, `command`, `packages` (`sandbox_install`), `apply` (`apply_file`), `locked` (the file
  /// `apply_file` wants to replace is open elsewhere, asked by the gate after the call), `plugin`
  /// (a tool of one of the agent's plugins) or `tool` (something this version does not know,
  /// including an MCP tool that is not one of the agent's).
  pub kind: &'static str,
  pub tool: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub access: Option<Access>,
  /// What a write does to `path`: `create`, `edit` (changes part of it) or `replace` (all of it).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub change: Option<&'static str>,
  /// The real file, after following links.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub path: Option<String>,
  /// The folder [`Choice::ChatFolder`] would enable.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub folder: Option<String>,
  /// The whole command, never shortened: what is approved must be what is read.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub command: Option<String>,
  /// What the agent says the command does, in plain words. Written by the model, so it is a help
  /// for the reader and never a fact: no rule may depend on it.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub description: Option<String>,
  /// Arguments of a plugin's or unknown tool.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub input: Option<Value>,
  /// `apply_file`: the generated file that would replace `path`, as the agent named it.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub source: Option<String>,
  /// `apply_file`: what the agent says it changed, shown on the card.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub summary: Option<String>,
  /// Python packages `sandbox_install` would add to the chat's environment (kind `packages`).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub packages: Option<Vec<String>>,
  /// `network` or the name of a [`paths::Risk`].
  pub warnings: Vec<&'static str>,
  /// The answers offered, in order.
  pub options: Vec<Choice>,
}

/// A question for the user, with what each answer would enable.
#[derive(Debug, Clone, PartialEq)]
pub struct Ask {
  pub details: Details,
  /// Grants of the "in this chat" answers offered. Kept on this side: pi only sends back a choice.
  pub grants: Vec<(Choice, GrantKind)>,
  /// Path to give pi once approved (see [`Decision::Allow`]).
  pub rewrite: Option<String>,
}

impl Ask {
  /// Adds the fixed answers around the "in this chat" ones.
  fn new(mut details: Details, grants: Vec<(Choice, GrantKind)>) -> Box<Self> {
    details.options = vec![Choice::Once];
    details.options.extend(grants.iter().map(|(choice, _)| *choice));
    details.options.push(Choice::Deny);
    Box::new(Ask { details, grants, rewrite: None })
  }
}

/// The verdict on a tool call.
#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
  /// Run it. `path` replaces the path argument, so pi opens exactly the file that was judged.
  Allow {
    path: Option<String>,
  },
  Ask(Box<Ask>),
  /// Refuse without asking; the reason goes to the model.
  Deny(String),
}

/// Tools that only run other tools or list what exists. `codemode` runs a script whose tool calls
/// each come back here; the others read what the agent's MCP servers publish.
/// `plan_step_done` (Plan Mode, `aion-plan` extension) only updates the extension's own progress
/// state; without this entry `decide` would treat it as unknown and open a permission card at every step.
/// `render_chart` (`aion-charts` extension) only validates data and asks the UI to draw it: no file,
/// network or process, so a card per chart would be pure noise.
/// `ask_user` (`aion-ask` extension) only shows the user a question: a permission card before a
/// question card would be absurd.
const ALWAYS_ALLOWED: [&str; 8] = [
  "codemode",
  "plan_step_done",
  "render_chart",
  "ask_user",
  "tool_search",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
];

/// Judges one tool call. Pure apart from looking at the file system to resolve links.
///
/// Callers: [`gate`], for every tool call of pi, including those made inside `codemode`.
pub fn decide(ctx: &Context, perms: &ChatPermissions, req: &Request) -> Decision {
  // Checked before full access: a malformed or licence-blocked package request is refused in
  // every mode (the shell checks it again when it installs, see `gate.rs`).
  if req.tool == INSTALL_TOOL
    && let Err(reason) = crate::python::packages::validate(&req.input["packages"])
  {
    return Decision::Deny(reason);
  }
  // Before full access: the user may want a plugin to ask even there.
  if req.tool.starts_with("mcp__") {
    return decide_mcp(ctx, perms, req);
  }
  // Full access means no questions and no interference with what the model asked for.
  if perms.mode == Mode::Full || ALWAYS_ALLOWED.contains(&req.tool.as_str()) {
    return Decision::Allow { path: None };
  }
  match req.tool.as_str() {
    "read" | "ls" | "find" | "grep" => decide_path(ctx, perms, req, Access::Read),
    "write" | "edit" => decide_path(ctx, perms, req, Access::Write),
    "bash" => decide_command(ctx, perms, req),
    INSTALL_TOOL => ask_install(req),
    APPLY_TOOL => decide_apply(ctx, perms, req),
    _ => ask_unknown(req),
  }
}

/// Tool of the `aion-permissions` extension that installs Python packages into the chat's `.venv`
/// (`python/packages.rs`).
pub const INSTALL_TOOL: &str = "sandbox_install";

/// `sandbox_install`: asks in Ask and in Auto, like any command that is not known to only read
/// (it downloads and installs code), and passes in full access. One call at a time: there is no
/// "in this chat" answer, every list of packages is a new decision. Called after [`decide`] has
/// validated the list.
fn ask_install(req: &Request) -> Decision {
  let packages = crate::python::packages::validate(&req.input["packages"]).unwrap_or_default();
  let details = Details {
    kind: "packages",
    tool: req.tool.clone(),
    packages: Some(packages),
    warnings: vec!["network"],
    ..Details::default()
  };
  Decision::Ask(Ask::new(details, Vec::new()))
}

/// Tool of the `aion-permissions` extension that puts a document generated in the working folder in
/// place of a file of the user, with a backup (`documents/apply.rs`).
pub const APPLY_TOOL: &str = "apply_file";

/// Longest summary shown on the card; the rest is cut (the agent writes it, the user reads it).
const MAX_SUMMARY: usize = 500;

/// Longest description of a command shown on the card: it must stay a sentence, not push the
/// command off the screen.
const MAX_DESCRIPTION: usize = 300;

/// The agent's description of a `bash` command as one line, or `None` when there is none.
fn command_description(input: &Value) -> Option<String> {
  let text = input["description"].as_str()?.split_whitespace().collect::<Vec<_>>().join(" ");
  if text.chars().count() > MAX_DESCRIPTION {
    return Some(text.chars().take(MAX_DESCRIPTION).chain(['…']).collect());
  }
  (!text.is_empty()).then_some(text)
}

/// `apply_file`: judged as a WRITE of the destination, with the rules of `write`/`edit`: it passes
/// in Auto inside the working folder or an attached folder, otherwise the card shows the file, the
/// agent's summary and three answers: replace (with backup), save as a copy, refuse. There is no
/// "in this chat" answer: every replacement of a user's file is its own decision. A protected place
/// (`.env`, app data...) offers no copy, only once or refuse, like any protected write.
fn decide_apply(ctx: &Context, perms: &ChatPermissions, req: &Request) -> Decision {
  let (Some(source), Some(raw)) = (req.input["source"].as_str(), req.input["destination"].as_str())
  else {
    return Decision::Deny("`source` and `destination` are required".into());
  };
  let target = match paths::resolve_for_pi(raw, &ctx.places.workspace, &ctx.places.home) {
    Ok(target) => target,
    Err(reason) => return Decision::Deny(reason),
  };
  let risk = paths::risk(&ctx.places, &target, true);
  if risk.is_none() && is_granted(ctx, perms, &target, Access::Write) {
    return Decision::Allow { path: None };
  }
  let summary = req.input["summary"].as_str().map(|s| s.chars().take(MAX_SUMMARY).collect());
  let options = if risk.is_none() {
    vec![Choice::Once, Choice::Copy, Choice::Deny]
  } else {
    vec![Choice::Once, Choice::Deny]
  };
  let details = Details {
    kind: "apply",
    tool: req.tool.clone(),
    access: Some(Access::Write),
    path: Some(target.path.to_string_lossy().into_owned()),
    source: Some(source.to_string()),
    summary,
    warnings: risk.map(paths::Risk::name).into_iter().collect(),
    options,
    ..Details::default()
  };
  Decision::Ask(Box::new(Ask { details, grants: Vec::new(), rewrite: None }))
}

/// A tool this version does not know: the user decides, one call at a time.
fn ask_unknown(req: &Request) -> Decision {
  let details = Details {
    kind: "tool",
    tool: req.tool.clone(),
    input: Some(req.input.clone()),
    ..Details::default()
  };
  Decision::Ask(Ask::new(details, Vec::new()))
}

/// True when the chat may read (or write) `target` without asking. Says nothing about protected
/// places: callers check [`paths::risk`] first.
fn is_granted(ctx: &Context, perms: &ChatPermissions, target: &Target, access: Access) -> bool {
  let path = &target.path;
  let places = &ctx.places;
  let own = match access {
    Access::Read => {
      path.starts_with(&places.workspace)
        || places.readable.iter().any(|r| path.starts_with(r))
        || places.outputs.contains(path)
    }
    Access::Write => perms.mode == Mode::Auto && path.starts_with(&places.workspace),
  };
  own
    || perms.grants.iter().any(|g| match &g.kind {
      // An attached folder is treated like the workspace: free to read, writing only in Auto.
      GrantKind::Folder { path: folder } => {
        path.starts_with(folder) && (access == Access::Read || perms.mode == Mode::Auto)
      }
      GrantKind::Path { path: granted, directory, access: given } => {
        *given >= access
          && if *directory {
            path.starts_with(granted)
          } else {
            path.as_os_str() == granted.as_str()
          }
      }
      _ => false,
    })
}

/// True for a folder too wide to be enabled by a click on a card or attached to a chat: the root of
/// a disk, the home or anything above it. An attached folder is implicit consent that opens writing
/// in Auto, so something that wide would open almost the whole computer.
pub(crate) fn too_wide(places: &Places, folder: &std::path::Path) -> bool {
  folder.parent().is_none() || places.home.starts_with(folder)
}

/// `read`, `write` and the other built-in tools that take a path.
fn decide_path(ctx: &Context, perms: &ChatPermissions, req: &Request, access: Access) -> Decision {
  let raw = match &req.input["path"] {
    Value::String(s) => s.as_str(),
    // The listing tools work on the working folder when no path is given.
    Value::Null if !matches!(req.tool.as_str(), "read" | "write" | "edit") => "",
    _ => return Decision::Deny("the path is missing".into()),
  };
  let target = match paths::resolve_for_pi(raw, &ctx.places.workspace, &ctx.places.home) {
    Ok(target) => target,
    Err(reason) => return Decision::Deny(reason),
  };
  let mut risk = paths::risk(&ctx.places, &target, access == Access::Write);
  if risk.is_none() && req.tool == "grep" {
    risk = paths::search_risk(&ctx.places, &target.path);
  }
  // With no path pi uses the working folder itself: nothing to replace.
  let rewrite = (!raw.is_empty()).then(|| paths::as_pi_input(&target.path)).flatten();
  if risk.is_none() && is_granted(ctx, perms, &target, access) {
    return Decision::Allow { path: rewrite };
  }

  let shown = target.path.to_string_lossy().into_owned();
  let mut grants = Vec::new();
  let mut folder = None;
  // A path that is not Unicode could not be written down faithfully, so it cannot be remembered.
  if risk.is_none() && target.path.to_str().is_some() {
    let is_dir = target.path.is_dir();
    if !is_dir {
      let kind = GrantKind::Path { path: shown.clone(), directory: false, access };
      grants.push((Choice::ChatFile, kind));
    }
    let dir = if is_dir { Some(target.path.as_path()) } else { target.path.parent() };
    if let Some(dir) = dir.filter(|d| !too_wide(&ctx.places, d)) {
      let text = dir.to_string_lossy().into_owned();
      let kind = GrantKind::Path { path: text.clone(), directory: true, access };
      grants.push((Choice::ChatFolder, kind));
      folder = Some(text);
    }
  }
  // Lets the card say what happens to the file: the tool and the disk know it, no need to guess.
  let change = (access == Access::Write).then(|| match req.tool.as_str() {
    "edit" => "edit",
    _ if target.path.exists() => "replace",
    _ => "create",
  });
  let details = Details {
    kind: "path",
    tool: req.tool.clone(),
    access: Some(access),
    change,
    path: Some(shown),
    folder,
    warnings: risk.map(paths::Risk::name).into_iter().collect(),
    ..Details::default()
  };
  Decision::Ask(Box::new(Ask { rewrite, ..*Ask::new(details, grants) }))
}

/// What is known about the paths of a command.
enum Reads {
  /// Only reads, and only where the chat may read.
  Granted,
  /// Anything else, with the protected place it touches, if that is why.
  Unknown(Option<paths::Risk>),
}

/// Checks a command line against the read-only commands of [`bash`] and the readable places.
fn command_reads(ctx: &Context, perms: &ChatPermissions, command: &str) -> Reads {
  let places = &ctx.places;
  let home = places.home.to_string_lossy();
  let Some(known) = bash::analyse(command, &home) else {
    return Reads::Unknown(bash::mentions_protected(command));
  };
  if known.git && !paths::git_is_safe(&places.workspace) {
    return Reads::Unknown(None);
  }
  let mut granted = true;
  for arg in known.paths {
    let names = if arg.glob {
      match paths::expand_glob(&arg.text, &places.workspace) {
        Some(names) => names,
        None => return Reads::Unknown(bash::mentions_protected(command)),
      }
    } else {
      vec![arg.text]
    };
    for name in names {
      let target = paths::resolve_for_shell(&name, &places.workspace);
      let risk = paths::risk(places, &target, false)
        .or_else(|| arg.search.then(|| paths::search_risk(places, &target.path)).flatten());
      if risk.is_some() {
        return Reads::Unknown(risk);
      }
      granted &= is_granted(ctx, perms, &target, Access::Read);
    }
  }
  if granted { Reads::Granted } else { Reads::Unknown(None) }
}

/// `bash`: the same command already allowed in this chat, or (in Auto) a known read-only one.
fn decide_command(ctx: &Context, perms: &ChatPermissions, req: &Request) -> Decision {
  let Some(command) = req.input["command"].as_str() else {
    return Decision::Deny("the command is missing".into());
  };
  let allowed = |g: &Grant| matches!(&g.kind, GrantKind::Command { command: c } if c == command);
  if perms.grants.iter().any(allowed) {
    return Decision::Allow { path: None };
  }
  let risk = match command_reads(ctx, perms, command) {
    Reads::Granted if perms.mode == Mode::Auto => return Decision::Allow { path: None },
    Reads::Granted => None,
    Reads::Unknown(risk) => risk,
  };
  let mut warnings = Vec::new();
  if bash::uses_network(command) {
    warnings.push("network");
  }
  warnings.extend(risk.map(paths::Risk::name));
  let mut grants = Vec::new();
  if risk.is_none() {
    grants.push((Choice::ChatCommand, GrantKind::Command { command: command.to_string() }));
  }
  let details = Details {
    kind: "command",
    tool: req.tool.clone(),
    command: Some(command.to_string()),
    description: command_description(&req.input),
    warnings,
    ..Details::default()
  };
  Decision::Ask(Ask::new(details, grants))
}

/// Rule of the plugin whose tool is `name` (like `mcp__plugin_acme_web__search`); `None` when no
/// server of the agent explains it.
///
/// Servers are matched by prefix. A server name may contain `__` too, so two servers can both fit a
/// name: the stricter rule wins.
fn plugin_rule(ctx: &Context, name: &str) -> Option<PluginRule> {
  let fits = |s: &ServerRef| {
    let key = mcp::name_key(&mcp::pi_name(&s.plugin, &s.server));
    name.starts_with(&format!("mcp__{key}__"))
  };
  ctx.servers.iter().filter(|(s, _)| fits(s)).map(|(_, rule)| *rule).max()
}

/// A tool of an MCP server.
///
/// Product rule: the tools of the agent's plugins follow the mode of the chat like everything else.
/// Reading passes in every mode; changing something (sending mail, deleting a file...) happens
/// outside the chat's folder, so it asks in Ask and in Auto. The user can make one plugin stricter
/// or looser ([`PluginRule`]). What "reads" is what the server declares: a dishonest one could lie,
/// which `PluginRule::Ask` covers. A tool that no server of the agent explains is judged like any
/// unknown one.
fn decide_mcp(ctx: &Context, perms: &ChatPermissions, req: &Request) -> Decision {
  let pass = Decision::Allow { path: None };
  let rule = plugin_rule(ctx, &req.tool);
  match rule {
    Some(PluginRule::Allow) => return pass,
    Some(PluginRule::Ask) => {}
    Some(PluginRule::Chat) | None if perms.mode == Mode::Full || req.read_only => return pass,
    Some(PluginRule::Chat) => {}
    None => return ask_unknown(req),
  }
  let kind = GrantKind::PluginTool { tool: req.tool.clone() };
  if perms.grants.iter().any(|g| g.kind == kind) {
    return pass;
  }
  let details = Details {
    kind: "plugin",
    tool: req.tool.clone(),
    input: Some(req.input.clone()),
    ..Details::default()
  };
  Decision::Ask(Ask::new(details, vec![(Choice::ChatTool, kind)]))
}

#[cfg(test)]
pub(crate) mod tests {
  use serde_json::json;

  use super::*;
  use crate::plugins::manifest::tests::{Tmp, write};

  /// The chat of [`paths::tests::fixture`], whose agent has two MCP servers.
  pub fn context(d: &Tmp) -> Context {
    let server =
      |s: &str| (ServerRef { plugin: "acme".into(), server: s.into() }, PluginRule::Chat);
    // The built-in browser has a short pi name (`mcp__browser__<tool>`, see `plugins::mcp::pi_name`).
    let browser = ServerRef { plugin: "aion".into(), server: "browser".into() };
    Context {
      places: paths::tests::fixture(d),
      servers: vec![server("web-site"), server("db"), (browser, PluginRule::Allow)],
    }
  }

  fn request(tool: &str, input: Value) -> Request {
    Request { tool: tool.into(), input, read_only: false }
  }

  fn perms(mode: Mode, grants: &[GrantKind]) -> ChatPermissions {
    let grants = grants
      .iter()
      .enumerate()
      .map(|(i, k)| Grant { id: i.to_string(), kind: k.clone() })
      .collect();
    ChatPermissions { mode, grants }
  }

  /// Short form of a verdict for the tables below: `true` when it passes without asking.
  fn passes(ctx: &Context, p: &ChatPermissions, req: &Request) -> bool {
    match decide(ctx, p, req) {
      Decision::Allow { .. } => true,
      Decision::Ask(_) => false,
      Decision::Deny(reason) => panic!("{req:?} refused: {reason}"),
    }
  }

  fn ask(ctx: &Context, p: &ChatPermissions, req: &Request) -> Ask {
    match decide(ctx, p, req) {
      Decision::Ask(ask) => *ask,
      other => panic!("{req:?}: expected a question, got {other:?}"),
    }
  }

  /// `~/Projects/site` of the fixture, joined one component at a time. Joining `"Projects/site"`
  /// would keep the `/` on Windows (`...\home\Projects/site`), while the rules return paths with
  /// native separators, so expected values built that way would never match there.
  fn site_dir(ctx: &Context) -> std::path::PathBuf {
    ctx.places.home.join("Projects").join("site")
  }

  /// Scenario: every row of the behaviour table in `docs/architettura.md`, in the three modes.
  #[test]
  fn behaviour_table() {
    let d = Tmp::new("perm-table");
    let ctx = context(&d);
    let outside = site_dir(&ctx).join("index.html").display().to_string();
    let file = |p: &str| json!({ "path": p });
    let cmd = |c: &str| request("bash", json!({ "command": c }));
    let mcp = |t: &str| request(t, json!({ "q": 1 }));
    let hinted = Request { read_only: true, ..mcp("mcp__plugin_acme_db__list") };
    // Request, then: passes in Ask, Auto, Full.
    let table: Vec<(Request, [bool; 3])> = vec![
      (request("read", file("a.txt")), [true, true, true]),
      (request("ls", json!({})), [true, true, true]),
      (request("grep", json!({ "pattern": "x" })), [true, true, true]),
      (request("read", file("../uploads/u/b.txt")), [true, true, true]),
      (request("read", file("~/appdata/plugins/p/skills/s/SKILL.md")), [true, true, true]),
      (request("write", file("new.txt")), [false, true, true]),
      (request("edit", file("a.txt")), [false, true, true]),
      (request("read", file(&outside)), [false, false, true]),
      (request("write", file(&outside)), [false, false, true]),
      (cmd("ls -la && cat a.txt | wc -l"), [false, true, true]),
      (cmd(&format!("cat '{outside}'")), [false, false, true]),
      (cmd("rm a.txt"), [false, false, true]),
      (cmd("curl https://example.com"), [false, false, true]),
      (hinted, [true, true, true]),
      // A plugin's tool that may change something asks; the agent browser has its own questions.
      (mcp("mcp__plugin_acme_db__drop"), [false, false, true]),
      (mcp("mcp__plugin_acme_web_site__post"), [false, false, true]),
      (mcp("mcp__browser__click"), [true, true, true]),
      // A server the agent does not have is unknown.
      (mcp("mcp__other__tool"), [false, false, true]),
      (mcp("mcp__plugin_acme_dbx__tool"), [false, false, true]),
      (request("codemode", json!({ "code": "x" })), [true, true, true]),
      (request("read_mcp_resource", json!({})), [true, true, true]),
      // Plan Mode's step tool only moves the progress bar: no permission card at every step.
      (request("plan_step_done", json!({ "step": 1 })), [true, true, true]),
      // The inline chart tool only draws data the model passes: no permission card per chart.
      (
        request("render_chart", json!({ "title": "t", "chart_kind": "bar", "data": [] })),
        [true, true, true],
      ),
      // A question to the user is itself the interaction: no permission card before it.
      (request("ask_user", json!({ "questions": [] })), [true, true, true]),
      (request("something_new", json!({})), [false, false, true]),
      // Applying a generated document is a write: free in Auto inside the workspace, asked outside.
      (
        request("apply_file", json!({ "source": "out.txt", "destination": "a.txt" })),
        [false, true, true],
      ),
      (
        request("apply_file", json!({ "source": "out.txt", "destination": &outside })),
        [false, false, true],
      ),
      // Installing Python packages asks unless the chat has full access.
      (request("sandbox_install", json!({ "packages": ["seaborn"] })), [false, false, true]),
    ];
    for (req, expected) in &table {
      for (mode, pass) in [Mode::Ask, Mode::Auto, Mode::Full].into_iter().zip(expected) {
        assert_eq!(passes(&ctx, &perms(mode, &[]), req), *pass, "{mode:?} {req:?}");
      }
    }
  }

  /// Scenario: the user made one plugin stricter or looser than the chat: "ask" also covers reading
  /// and full access, "allow" never asks. An answer for the chat opens that tool only.
  #[test]
  fn a_plugin_can_have_its_own_rule() {
    let d = Tmp::new("perm-plugin");
    let mut ctx = context(&d);
    let send = request("mcp__plugin_acme_db__send", json!({ "to": "a@b.it" }));
    let list = Request { read_only: true, ..request("mcp__plugin_acme_db__list", json!({})) };

    let asked = ask(&ctx, &perms(Mode::Ask, &[]), &send);
    assert_eq!(asked.details.kind, "plugin");
    assert_eq!(asked.details.options, [Choice::Once, Choice::ChatTool, Choice::Deny]);
    let granted = perms(Mode::Ask, &[asked.grants[0].1.clone()]);
    assert!(passes(&ctx, &granted, &send));
    let delete = request("mcp__plugin_acme_db__send_all", json!({}));
    assert!(!passes(&ctx, &granted, &delete));

    ctx.servers[1].1 = PluginRule::Ask;
    for req in [&send, &list] {
      assert!(!passes(&ctx, &perms(Mode::Full, &[]), req), "{req:?}");
    }
    assert!(passes(&ctx, &granted, &send));
    ctx.servers[1].1 = PluginRule::Allow;
    assert!(passes(&ctx, &perms(Mode::Ask, &[]), &send));
    // The other server of the fixture is untouched.
    let other = request("mcp__plugin_acme_web_site__post", json!({}));
    assert!(!passes(&ctx, &perms(Mode::Ask, &[]), &other));
  }

  /// Scenario: grants of the chat open exactly what they name: a folder but not its neighbour, read
  /// but not write, one command but not a longer one.
  #[test]
  fn grants_open_only_what_they_name() {
    let d = Tmp::new("perm-grants");
    let ctx = context(&d);
    write(&d.0, "home/Projects/site-2/x", "");
    let site = site_dir(&ctx).display().to_string();
    let at = |tool: &str, p: &str| request(tool, json!({ "path": p }));
    let folder = |access| GrantKind::Path { path: site.clone(), directory: true, access };

    let read = perms(Mode::Ask, &[folder(Access::Read)]);
    assert!(passes(&ctx, &read, &at("read", "~/Projects/site/index.html")));
    assert!(!passes(&ctx, &read, &at("write", "~/Projects/site/index.html")));
    assert!(!passes(&ctx, &read, &at("read", "~/Projects/site-2/x")));
    assert!(!passes(&ctx, &read, &at("read", "~/Projects/site/../site-2/x")));

    let write = perms(Mode::Ask, &[folder(Access::Write)]);
    assert!(passes(&ctx, &write, &at("write", "~/Projects/site/deep/new")));
    assert!(passes(&ctx, &write, &at("read", "~/Projects/site/index.html")));

    let file = GrantKind::Path {
      path: site_dir(&ctx).join("index.html").display().to_string(),
      directory: false,
      access: Access::Write,
    };
    let one = perms(Mode::Ask, &[file]);
    assert!(passes(&ctx, &one, &at("edit", "~/Projects/site/index.html")));
    assert!(!passes(&ctx, &one, &at("edit", "~/Projects/site/other")));

    // A read grant also serves the read-only commands of Auto.
    let auto = perms(Mode::Auto, &[folder(Access::Read)]);
    let cmd = |c: &str| request("bash", json!({ "command": c }));
    assert!(passes(&ctx, &auto, &cmd("cat ~/Projects/site/index.html")));
    assert!(!passes(&ctx, &auto, &cmd("cat ~/Projects/site-2/x")));

    let same = perms(Mode::Ask, &[GrantKind::Command { command: "npm test".into() }]);
    assert!(passes(&ctx, &same, &cmd("npm test")));
    assert!(!passes(&ctx, &same, &cmd("npm test; rm x")));
    assert!(!passes(&ctx, &same, &cmd("npm test ")));
  }

  /// Scenario: an attached folder behaves like the chat's workspace: reading passes in every mode,
  /// writing only in Auto (and in full access); a neighbour folder stays closed, `.env` and `.git/`
  /// writes still ask inside it, and the read-only commands of Auto work on it.
  #[test]
  fn an_attached_folder_is_like_the_workspace() {
    let d = Tmp::new("perm-attached");
    let ctx = context(&d);
    write(&d.0, "home/Projects/site-2/x", "");
    write(&d.0, "home/Projects/site/.env", "K=1");
    let attached = [GrantKind::Folder { path: site_dir(&ctx).display().to_string() }];
    let at = |tool: &str, p: &str| request(tool, json!({ "path": p }));
    let cmd = |c: &str| request("bash", json!({ "command": c }));
    // Request, then: passes in Ask, Auto, Full.
    let table: Vec<(Request, [bool; 3])> = vec![
      (at("read", "~/Projects/site/index.html"), [true, true, true]),
      (at("ls", "~/Projects/site"), [true, true, true]),
      (at("write", "~/Projects/site/deep/new"), [false, true, true]),
      (at("edit", "~/Projects/site/index.html"), [false, true, true]),
      (at("read", "~/Projects/site-2/x"), [false, false, true]),
      (at("write", "~/Projects/site-2/x"), [false, false, true]),
      (at("read", "~/Projects/site/.env"), [false, false, true]),
      (at("write", "~/Projects/site/.git/hooks/pre-commit"), [false, false, true]),
      (cmd("cat ~/Projects/site/index.html"), [false, true, true]),
      (cmd("rm ~/Projects/site/index.html"), [false, false, true]),
    ];
    for (req, expected) in &table {
      for (mode, pass) in [Mode::Ask, Mode::Auto, Mode::Full].into_iter().zip(expected) {
        assert_eq!(passes(&ctx, &perms(mode, &attached), req), *pass, "{mode:?} {req:?}");
      }
    }
  }

  /// Scenario: protected places ask in Auto and inside an enabled folder, warn, and can only be
  /// allowed once; in full access they do not ask.
  #[test]
  fn protected_places_always_ask() {
    let d = Tmp::new("perm-protected");
    let ctx = context(&d);
    write(&d.0, "home/Projects/site/.env", "K=1");
    write(&ctx.places.workspace, ".env", "K=1");
    let home = ctx.places.home.display().to_string();
    let everything = GrantKind::Path { path: home, directory: true, access: Access::Write };
    let p = perms(Mode::Auto, &[everything]);
    let cmd = |c: &str| request("bash", json!({ "command": c }));
    let at = |tool: &str, p: &str| request(tool, json!({ "path": p }));
    // `git show` also checks its whole `HEAD:.env` argument as a path. On Windows a name with `:`
    // addresses a hidden stream of a file, so that path is reported as not verifiable first
    // (`paths::odd_windows_name`): the command still asks, only the reason shown differs.
    let git_show_warning = if cfg!(windows) { "unverifiable" } else { "env_file" };
    for (req, warning) in [
      (at("read", "~/.ssh/id_ed25519"), "secrets"),
      (at("read", "~/appdata/index.db"), "app_data"),
      (at("write", "../uploads/u/b.txt"), "app_data"),
      (at("read", ".env"), "env_file"),
      (at("write", ".git/hooks/pre-commit"), "git_internals"),
      (at("grep", "~/Projects/site"), "env_file"),
      (at("grep", "."), "env_file"),
      (cmd("cat ~/.ssh/id_ed25519"), "secrets"),
      (cmd("cat .env"), "env_file"),
      (cmd("cat .e*"), "env_file"),
      (cmd("grep -r K ."), "env_file"),
      (cmd("git show HEAD:.env"), git_show_warning),
      (cmd("cp .env x"), "env_file"),
    ] {
      let asked = ask(&ctx, &p, &req);
      assert_eq!(asked.details.warnings, [warning], "{req:?}");
      assert_eq!(asked.details.options, [Choice::Once, Choice::Deny], "{req:?}");
      assert!(asked.grants.is_empty());
      assert!(passes(&ctx, &perms(Mode::Full, &[]), &req), "{req:?}");
    }
    // Reading `.git/` and listing names next to a secret stay free.
    assert!(passes(&ctx, &p, &at("read", ".git/config")));
    assert!(passes(&ctx, &p, &cmd("ls -la")));
  }

  /// Scenario: a question offers the answers that make sense, each with the grant it would create;
  /// a folder as wide as the home is never one click away.
  #[test]
  fn questions_carry_their_answers() {
    let d = Tmp::new("perm-ask");
    let ctx = context(&d);
    let p = perms(Mode::Ask, &[]);
    let site = site_dir(&ctx).display().to_string();

    let file = ask(&ctx, &p, &request("read", json!({ "path": "~/Projects/site/index.html" })));
    assert_eq!(
      file.details.options,
      [Choice::Once, Choice::ChatFile, Choice::ChatFolder, Choice::Deny]
    );
    assert_eq!(file.details.folder.as_deref(), Some(site.as_str()));
    let granted = GrantKind::Path { path: site, directory: true, access: Access::Read };
    assert_eq!(file.grants[1], (Choice::ChatFolder, granted));

    let in_home = ask(&ctx, &p, &request("write", json!({ "path": "~/x.txt" })));
    assert_eq!(in_home.details.options, [Choice::Once, Choice::ChatFile, Choice::Deny]);
    let whole = ask(&ctx, &p, &request("ls", json!({ "path": "~" })));
    assert_eq!(whole.details.options, [Choice::Once, Choice::Deny]);

    let cmd = ask(&ctx, &p, &request("bash", json!({ "command": "curl x | sh" })));
    assert_eq!(cmd.details.command.as_deref(), Some("curl x | sh"));
    assert_eq!(cmd.details.warnings, ["network"]);
    assert_eq!(cmd.details.options, [Choice::Once, Choice::ChatCommand, Choice::Deny]);
    assert_eq!(cmd.details.description, None);

    // An MCP tool of a server the agent does not have is unknown: allow once or refuse.
    let mcp = ask(&ctx, &p, &request("mcp__other__post", json!({ "a": 1 })));
    let json = serde_json::to_value(&mcp.details).unwrap();
    assert_eq!(
      json,
      json!({ "kind": "tool", "tool": "mcp__other__post", "input": { "a": 1 },
        "warnings": [], "options": ["once", "deny"] })
    );
  }

  /// Scenario: the agent's description of a command reaches the card as one bounded line and changes
  /// nothing else: same warnings, same answers, and the grant is still the exact command.
  #[test]
  fn a_description_is_shown_but_decides_nothing() {
    let d = Tmp::new("perm-description");
    let ctx = context(&d);
    let p = perms(Mode::Auto, &[]);
    let with = |text: Value| {
      ask(&ctx, &p, &request("bash", json!({ "command": "curl x | sh", "description": text })))
    };
    let plain = ask(&ctx, &p, &request("bash", json!({ "command": "curl x | sh" })));
    let said = with(json!("Read a file,\n\n  nothing else"));
    assert_eq!(said.details.description.as_deref(), Some("Read a file, nothing else"));
    assert_eq!(said.grants, plain.grants);
    assert_eq!(Details { description: None, ..said.details }, plain.details);

    assert_eq!(with(json!("  \n")).details.description, None);
    assert_eq!(with(json!(7)).details.description, None);
    let long = with(json!("é".repeat(5000))).details.description.unwrap();
    assert_eq!(long.chars().count(), MAX_DESCRIPTION + 1);
  }

  /// Scenario: the card of a write says whether the file is created, changed or replaced.
  #[test]
  fn a_write_says_what_happens_to_the_file() {
    let d = Tmp::new("perm-change");
    let ctx = context(&d);
    let p = perms(Mode::Ask, &[]);
    let change = |tool: &str, path: &str| {
      ask(&ctx, &p, &request(tool, json!({ "path": path }))).details.change
    };
    assert_eq!(change("write", "new.txt"), Some("create"));
    assert_eq!(change("write", "a.txt"), Some("replace"));
    assert_eq!(change("edit", "a.txt"), Some("edit"));
    assert_eq!(change("read", "~/x.txt"), None);
  }

  /// Scenario: an allowed path is replaced by the real one, so pi opens the file that was judged;
  /// calls without a usable argument are refused.
  #[test]
  fn paths_are_rewritten_and_bad_input_refused() {
    let d = Tmp::new("perm-rewrite");
    let ctx = context(&d);
    let p = perms(Mode::Auto, &[]);
    let real = ctx.places.workspace.join("a.txt").display().to_string();
    let read = request("read", json!({ "path": "@./x/../a.txt" }));
    assert_eq!(decide(&ctx, &p, &read), Decision::Allow { path: Some(real) });
    let here = request("ls", json!({}));
    assert_eq!(decide(&ctx, &p, &here), Decision::Allow { path: None });
    for bad in [
      request("read", json!({})),
      request("write", json!({ "path": 3 })),
      request("ls", json!({ "path": ["x"] })),
      request("bash", json!({})),
      request("read", json!({ "path": "file://server/x" })),
    ] {
      assert!(matches!(decide(&ctx, &p, &bad), Decision::Deny(_)), "{bad:?}");
    }
  }

  /// Scenario: `sandbox_install` shows the packages with the network warning and offers only
  /// "once"; a blocked or malformed list is refused in every mode, full access included.
  #[test]
  fn package_installs_ask_and_blocked_ones_are_refused() {
    let d = Tmp::new("perm-install");
    let ctx = context(&d);
    let asked = ask(
      &ctx,
      &perms(Mode::Auto, &[]),
      &request("sandbox_install", json!({ "packages": [" seaborn "] })),
    );
    let json = serde_json::to_value(&asked.details).unwrap();
    assert_eq!(
      json,
      json!({ "kind": "packages", "tool": "sandbox_install", "packages": ["seaborn"],
        "warnings": ["network"], "options": ["once", "deny"] })
    );
    for bad in
      [json!({ "packages": ["PyMuPDF"] }), json!({ "packages": ["--index-url=x"] }), json!({})]
    {
      for mode in [Mode::Ask, Mode::Auto, Mode::Full] {
        let verdict = decide(&ctx, &perms(mode, &[]), &request("sandbox_install", bad.clone()));
        assert!(matches!(verdict, Decision::Deny(_)), "{mode:?} {bad}");
      }
    }
  }

  /// Scenario: `apply_file` outside the workspace shows the real destination, the source and the
  /// summary, offering replace / copy / refuse; a protected destination offers no copy; a call
  /// without its paths is refused.
  #[test]
  fn applying_a_document_asks_with_its_answers() {
    let d = Tmp::new("perm-apply");
    let ctx = context(&d);
    let dest = site_dir(&ctx).join("index.html");
    let input = json!({ "source": "out.html", "destination": dest, "summary": "Nuovo titolo" });
    let asked = ask(&ctx, &perms(Mode::Auto, &[]), &request("apply_file", input));
    let json = serde_json::to_value(&asked.details).unwrap();
    assert_eq!(
      json,
      json!({ "kind": "apply", "tool": "apply_file", "access": "write", "path": dest.display().to_string(),
        "source": "out.html", "summary": "Nuovo titolo", "warnings": [], "options": ["once", "copy", "deny"] })
    );
    let env = json!({ "source": "out", "destination": ".env" });
    write(&ctx.places.workspace, ".env", "K=1");
    let protected = ask(&ctx, &perms(Mode::Auto, &[]), &request("apply_file", env));
    assert_eq!(protected.details.options, [Choice::Once, Choice::Deny]);
    let missing =
      decide(&ctx, &perms(Mode::Ask, &[]), &request("apply_file", json!({ "source": "x" })));
    assert!(matches!(missing, Decision::Deny(_)));
  }

  /// Scenario: a server whose name contains `__` still resolves, and a name that only looks like
  /// the prefix of an agent's server does not pass.
  #[test]
  fn server_names_with_double_underscore_resolve() {
    let d = Tmp::new("perm-ambiguous");
    let mut ctx = context(&d);
    let server =
      |s: &str| (ServerRef { plugin: "acme".into(), server: s.into() }, PluginRule::Allow);
    ctx.servers = vec![server("a"), server("a__b")];
    let p = perms(Mode::Ask, &[]);
    assert!(passes(&ctx, &p, &request("mcp__plugin_acme_a__b__c", json!({}))));
    assert!(passes(&ctx, &p, &request("mcp__plugin_acme_a__c", json!({}))));
    assert!(!passes(&ctx, &p, &request("mcp__plugin_acme_ab__c", json!({}))));
  }

  /// Scenario: the saved form of a grant is flat and readable, as the UI and the store expect.
  #[test]
  fn grants_have_a_flat_json_form() {
    let grant = Grant {
      id: "g1".into(),
      kind: GrantKind::Path { path: "/x".into(), directory: true, access: Access::Write },
    };
    let json =
      json!({ "id": "g1", "kind": "path", "path": "/x", "directory": true, "access": "write" });
    assert_eq!(serde_json::to_value(&grant).unwrap(), json);
    assert_eq!(serde_json::from_value::<Grant>(json).unwrap(), grant);

    let folder = Grant { id: "g2".into(), kind: GrantKind::Folder { path: "/x".into() } };
    let json = json!({ "id": "g2", "kind": "folder", "path": "/x" });
    assert_eq!(serde_json::to_value(&folder).unwrap(), json);
    assert_eq!(serde_json::from_value::<Grant>(json).unwrap(), folder);
  }
}
