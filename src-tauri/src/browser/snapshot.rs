//! Compact accessibility snapshot of a page, with references the model can act on.
//!
//! The `snapshot` browser tool is the agent's main way of "seeing" a page (`docs/piano-browser-integrato.md`,
//! "Tool per il modello"): instead of HTML or screenshots, the model gets a short indented outline
//! built from `Accessibility.getFullAXTree`, where every actionable element carries a reference
//! (`e1`, `e2`, ...). Tools like `click` take that reference, and the shell maps it back to
//! the DOM node (`backendDOMNodeId`) of the latest snapshot.
//!
//! Example output:
//! ```text
//! - heading "Pagina di prova" [level=1]
//! - button "Invia ordine" [ref=e1]
//! - textbox "Nome" [ref=e2] value="Mario"
//! - text "18" [ref=e3]
//! ```
//!
//! Text lines carry a reference too: many sites build controls from plain `<div>`s with click
//! handlers and no role (calendar days, custom menus, cards), which the accessibility tree shows
//! only as text. Without a reference the agent could see "18" in a date picker but never click it
//! (it happened on trenitalia.it); with one, the `click` tool clicks the text where a person would.
//!
//! This module is pure (JSON in, text out) so it is unit-tested without a browser; the CDP calls
//! live in [`super::tab`].

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use serde_json::Value;

/// Upper bound on the snapshot text sent to the model: a heavy page can have tens of thousands of
/// nodes, and an unbounded snapshot would flood the context window. The tail is cut with a note.
pub const MAX_SNAPSHOT_CHARS: usize = 40_000;

/// Longest text shown for a single static-text line or accessible name.
const MAX_TEXT_CHARS: usize = 120;

/// Roles the model can act on: they get a reference. Their subtree is not printed (a button's
/// children are just its label, already in the accessible name).
const ACTIONABLE_LEAF: &[&str] = &[
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "treeitem",
  // Calendar days and spreadsheet-like widgets that do follow the ARIA grid pattern.
  "gridcell",
];

/// Actionable containers: they get a reference and their children are printed too (the options of
/// a combobox or listbox are what the model wants to pick from).
const ACTIONABLE_CONTAINER: &[&str] = &["combobox", "listbox", "menu", "menubar", "tree"];

/// Roles shown for context without a reference, with their subtree.
const STRUCTURE: &[&str] = &[
  "dialog",
  "alertdialog",
  "alert",
  "navigation",
  "main",
  "form",
  "banner",
  "contentinfo",
  "complementary",
  "search",
  "table",
  "row",
  "cell",
  "columnheader",
  "rowheader",
  "list",
  "listitem",
  "group",
];

/// Roles shown for context without a reference, as a single line (the name says it all).
const CONTEXT_LEAF: &[&str] = &["heading", "img", "image", "progressbar", "status"];

/// Boolean/token properties worth showing to the model, from `AXNode.properties`.
const SHOWN_PROPERTIES: &[&str] =
  &["checked", "pressed", "selected", "expanded", "disabled", "required", "readonly", "invalid"];

/// Result of [`build_snapshot`]: the text for the model and the reference map for the tools.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Snapshot {
  pub text: String,
  /// Reference (`e1`) → `backendDOMNodeId`, valid until the next snapshot of the same tab.
  pub refs: HashMap<String, i64>,
}

/// Builds the compact outline from the `nodes` array of `Accessibility.getFullAXTree`.
///
/// Ignored and purely presentational nodes (`generic`, `none`, `paragraph`, ...) are transparent:
/// their children are printed at the same depth, so the outline only nests where nesting carries
/// meaning (lists, tables, dialogs, landmarks).
pub fn build_snapshot(nodes: &[Value]) -> Snapshot {
  let by_id: HashMap<&str, &Value> =
    nodes.iter().filter_map(|n| Some((n.get("nodeId")?.as_str()?, n))).collect();
  // The root is the node without a parent (the RootWebArea); fall back to the first node.
  let root = nodes.iter().find(|n| n.get("parentId").is_none()).or(nodes.first());
  let mut out =
    Builder { by_id, text: String::new(), refs: HashMap::new(), visited: HashSet::new() };
  if let Some(root) = root {
    // The root itself ("RootWebArea" with the page title) is skipped: the tool reply carries the
    // title and URL separately.
    out.children(root, 0);
  }
  if out.text.len() > MAX_SNAPSHOT_CHARS {
    let cut = floor_char_boundary(&out.text, MAX_SNAPSHOT_CHARS);
    out.text.truncate(cut);
    out.text.push_str("\n… (snapshot truncated: page too large)\n");
  }
  Snapshot { text: out.text, refs: out.refs }
}

struct Builder<'a> {
  by_id: HashMap<&'a str, &'a Value>,
  text: String,
  refs: HashMap<String, i64>,
  /// Guards against malformed trees with cycles.
  visited: HashSet<&'a str>,
}

impl<'a> Builder<'a> {
  fn children(&mut self, node: &'a Value, depth: usize) {
    let Some(ids) = node.get("childIds").and_then(Value::as_array) else {
      return;
    };
    for id in ids.iter().filter_map(Value::as_str) {
      if let Some(child) = self.by_id.get(id).copied() {
        self.node(child, depth);
      }
    }
  }

  fn node(&mut self, node: &'a Value, depth: usize) {
    if let Some(id) = node.get("nodeId").and_then(Value::as_str)
      && !self.visited.insert(id)
    {
      return;
    }
    // Stop walking once over budget; build_snapshot adds the truncation note.
    if self.text.len() > MAX_SNAPSHOT_CHARS {
      return;
    }
    let ignored = node.get("ignored").and_then(Value::as_bool).unwrap_or(false);
    let role = ax_str(node, "role").unwrap_or_default();
    let name = ax_str(node, "name").unwrap_or_default();

    if ignored {
      return self.children(node, depth);
    }
    if role == "StaticText" {
      let text = clean_text(name);
      if !text.is_empty() {
        let mut line = format!("text \"{text}\"");
        // Clickable like any element (module docs); the shell resolves a text node to its element.
        if let Some(backend_id) = node.get("backendDOMNodeId").and_then(Value::as_i64) {
          let reference = format!("e{}", self.refs.len() + 1);
          let _ = write!(line, " [ref={reference}]");
          self.refs.insert(reference, backend_id);
        }
        self.line(depth, &line);
      }
      return; // children are InlineTextBox fragments of the same text
    }

    let leaf = ACTIONABLE_LEAF.contains(&role);
    let container = ACTIONABLE_CONTAINER.contains(&role);
    if leaf || container {
      let mut line = describe(role, name);
      if let Some(backend_id) = node.get("backendDOMNodeId").and_then(Value::as_i64) {
        let reference = format!("e{}", self.refs.len() + 1);
        let _ = write!(line, " [ref={reference}]");
        self.refs.insert(reference, backend_id);
      }
      append_state(&mut line, node);
      self.line(depth, &line);
      if container {
        self.children(node, depth + 1);
      }
      return;
    }
    if CONTEXT_LEAF.contains(&role) {
      let mut line = describe(role, name);
      append_state(&mut line, node);
      return self.line(depth, &line);
    }
    if STRUCTURE.contains(&role) {
      self.line(depth, &describe(role, name));
      return self.children(node, depth + 1);
    }
    // Presentational or unknown role: transparent.
    self.children(node, depth);
  }

  fn line(&mut self, depth: usize, content: &str) {
    for _ in 0..depth {
      self.text.push_str("  ");
    }
    self.text.push_str("- ");
    self.text.push_str(content);
    self.text.push('\n');
  }
}

/// `role "name"`, or just `role` when the name is empty.
fn describe(role: &str, name: &str) -> String {
  let name = clean_text(name);
  if name.is_empty() { role.to_string() } else { format!("{role} \"{name}\"") }
}

/// Appends the current value (text fields, comboboxes) and the interesting states.
fn append_state(line: &mut String, node: &Value) {
  if let Some(value) = ax_str(node, "value") {
    let value = clean_text(value);
    if !value.is_empty() {
      let _ = write!(line, " value=\"{value}\"");
    }
  }
  let Some(props) = node.get("properties").and_then(Value::as_array) else {
    return;
  };
  for prop in props {
    let Some(name) = prop.get("name").and_then(Value::as_str) else {
      continue;
    };
    let value = prop.pointer("/value/value");
    if name == "level" {
      if let Some(level) = value.and_then(Value::as_i64) {
        let _ = write!(line, " [level={level}]");
      }
    } else if SHOWN_PROPERTIES.contains(&name) {
      match value {
        // Only "true"-like states are shown; false is the default and only adds noise.
        Some(Value::Bool(true)) => {
          let _ = write!(line, " [{name}]");
        }
        // Tristate values such as checked="mixed".
        Some(Value::String(s)) if s != "false" => {
          let _ = write!(line, " [{name}={s}]");
        }
        _ => {}
      }
    }
  }
}

/// Reads an `AXValue` field (`{"type": ..., "value": ...}`) as a string.
fn ax_str<'a>(node: &'a Value, field: &str) -> Option<&'a str> {
  node.get(field)?.get("value")?.as_str()
}

/// Collapses whitespace, escapes quotes and caps the length, so each element stays on one line.
fn clean_text(s: &str) -> String {
  let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ").replace('"', "\\\"");
  if collapsed.chars().count() > MAX_TEXT_CHARS {
    let cut: String = collapsed.chars().take(MAX_TEXT_CHARS).collect();
    format!("{cut}…")
  } else {
    collapsed
  }
}

/// Largest index `<= max` on a char boundary (stable replacement for `str::floor_char_boundary`).
fn floor_char_boundary(s: &str, max: usize) -> usize {
  (0..=max.min(s.len())).rev().find(|&i| s.is_char_boundary(i)).unwrap_or(0)
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn ax(id: &str, parent: Option<&str>, role: &str, name: &str, children: &[&str]) -> Value {
    let mut n = json!({
      "nodeId": id,
      "ignored": false,
      "role": { "type": "role", "value": role },
      "name": { "type": "computedString", "value": name },
      "childIds": children,
      "backendDOMNodeId": id.parse::<i64>().unwrap() + 100,
    });
    if let Some(p) = parent {
      n["parentId"] = json!(p);
    }
    n
  }

  /// A page shaped like the spike's test page: heading, presentational wrapper, button with a
  /// text child, textbox with a value. Only actionable nodes get references, wrappers vanish,
  /// the button's label is not repeated as text.
  #[test]
  fn compact_outline_with_refs() {
    let mut textbox = ax("6", Some("2"), "textbox", "Nome", &[]);
    textbox["value"] = json!({ "type": "string", "value": "Mario" });
    textbox["properties"] =
      json!([{ "name": "required", "value": { "type": "boolean", "value": true } }]);
    let mut heading = ax("3", Some("2"), "heading", "Pagina di prova", &[]);
    heading["properties"] =
      json!([{ "name": "level", "value": { "type": "integer", "value": 1 } }]);
    let nodes = vec![
      ax("1", None, "RootWebArea", "Spike", &["2"]),
      ax("2", Some("1"), "generic", "", &["3", "4", "6"]),
      heading,
      ax("4", Some("2"), "button", "Invia ordine", &["5"]),
      ax("5", Some("4"), "StaticText", "Invia ordine", &[]),
      textbox,
    ];
    let snap = build_snapshot(&nodes);
    assert_eq!(
      snap.text,
      "- heading \"Pagina di prova\" [level=1]\n\
       - button \"Invia ordine\" [ref=e1]\n\
       - textbox \"Nome\" [ref=e2] value=\"Mario\" [required]\n"
    );
    assert_eq!(snap.refs.get("e1"), Some(&104));
    assert_eq!(snap.refs.get("e2"), Some(&106));
  }

  /// Ignored nodes are skipped but their children kept; lists nest; combobox options are listed
  /// with their own references.
  #[test]
  fn structure_and_containers() {
    let mut ignored = ax("2", Some("1"), "generic", "", &["3", "6"]);
    ignored["ignored"] = json!(true);
    let nodes = vec![
      ax("1", None, "RootWebArea", "", &["2"]),
      ignored,
      ax("3", Some("2"), "list", "", &["4"]),
      ax("4", Some("3"), "listitem", "", &["5"]),
      ax("5", Some("4"), "link", "Home", &[]),
      ax("6", Some("2"), "combobox", "Paese", &["7"]),
      ax("7", Some("6"), "option", "Italia", &[]),
    ];
    let snap = build_snapshot(&nodes);
    assert_eq!(
      snap.text,
      "- list\n  - listitem\n    - link \"Home\" [ref=e1]\n\
       - combobox \"Paese\" [ref=e2]\n  - option \"Italia\" [ref=e3]\n"
    );
  }

  /// A date picker built from plain divs (trenitalia.it): the days are only text in the
  /// accessibility tree, and each one still gets a reference so the agent can click it.
  #[test]
  fn plain_text_days_are_clickable() {
    let nodes = vec![
      ax("1", None, "RootWebArea", "", &["2"]),
      ax("2", Some("1"), "dialog", "", &["3"]),
      ax("3", Some("2"), "row", "17 18", &["4", "5"]),
      ax("4", Some("3"), "StaticText", "17", &[]),
      ax("5", Some("3"), "StaticText", "18", &[]),
    ];
    let snap = build_snapshot(&nodes);
    assert_eq!(
      snap.text,
      "- dialog\n  - row \"17 18\"\n    - text \"17\" [ref=e1]\n    - text \"18\" [ref=e2]\n"
    );
    assert_eq!(snap.refs.get("e2"), Some(&105));
  }

  /// Long texts are cut and quotes escaped, so one element always stays on one line.
  #[test]
  fn text_is_cleaned() {
    let long = "a ".repeat(200);
    assert!(clean_text(&long).ends_with('…'));
    assert_eq!(clean_text("  say\n \"hi\" "), "say \\\"hi\\\"");
  }

  /// A cycle in a malformed tree does not loop forever.
  #[test]
  fn survives_cycles() {
    let nodes =
      vec![ax("1", None, "RootWebArea", "", &["2"]), ax("2", Some("1"), "list", "", &["2"])];
    assert_eq!(build_snapshot(&nodes).text, "- list\n");
  }
}
