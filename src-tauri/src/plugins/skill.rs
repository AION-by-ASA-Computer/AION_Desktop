//! `SKILL.md` files: frontmatter parsing, validation and writing.
//!
//! Role: the one place that understands the Agent Skills file format (YAML frontmatter between
//! `---` lines, then the instructions). Used by [`super::manifest`] to read the skills of a plugin
//! and by [`super::store`] to create and edit the user's own skills.
//!
//! Editing keeps every frontmatter field this app does not know (`license`, `allowed-tools`,
//! `metadata`, Claude-only fields…): the editor only owns `name` and `description`, so saving a
//! skill that came from somewhere else never silently drops its other settings.
//!
//! YAML is read and written with `saphyr` (pure Rust, YAML 1.2). The frontmatter is kept as a
//! generic insertion-ordered map rather than a typed struct, which is what lets unknown fields
//! and their order survive a round trip.

use saphyr::{LoadableYamlNode, MappingOwned, ScalarOwned, Yaml, YamlEmitter, YamlOwned};
use serde::{Deserialize, Serialize};

use crate::store::{Result, StoreError};

/// Longest skill name (Agent Skills standard).
pub const MAX_NAME_LEN: usize = 64;
/// Longest description (Agent Skills standard). The description is what the model reads to decide
/// whether to open the skill, so it is also bounded to keep the system prompt small.
pub const MAX_DESCRIPTION_LEN: usize = 1024;
/// Biggest `SKILL.md` accepted, frontmatter included. The file is read whole by the model with
/// `read`, so a huge one would flood the context.
pub const MAX_SKILL_FILE: usize = 100_000;

/// Frontmatter field with the skill's name.
const NAME_KEY: &str = "name";
/// Frontmatter field with the skill's description.
const DESCRIPTION_KEY: &str = "description";
/// Claude-format field that hides a skill from the model (it is then invoked only by the user).
const HIDDEN_KEY: &str = "disable-model-invocation";

/// What the editor sends for a personal skill and what it gets back.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkillInput {
  pub name: String,
  pub description: String,
  /// Instructions: everything after the frontmatter.
  pub body: String,
}

/// A parsed `SKILL.md`.
#[derive(Debug, Clone)]
pub struct ParsedSkill {
  /// Frontmatter as it was written, unknown fields included, in file order.
  pub front: MappingOwned,
  pub body: String,
}

/// YAML string node for `text`: the form of a frontmatter key, and of the values the editor writes.
fn yaml_str(text: &str) -> YamlOwned {
  YamlOwned::Value(ScalarOwned::String(text.to_string()))
}

/// Skill name rule: lowercase letters, digits and hyphens, 1..=64, not starting or ending with a
/// hyphen. The name becomes a folder name and part of `plugin:skill`, so it must be path-safe.
pub fn is_valid_name(name: &str) -> bool {
  !name.is_empty()
    && name.len() <= MAX_NAME_LEN
    && !name.starts_with('-')
    && !name.ends_with('-')
    && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn invalid(msg: impl Into<String>) -> StoreError {
  StoreError::new("skill_invalid", msg)
}

/// Splits `text` into frontmatter and body.
///
/// A file without a frontmatter block is accepted as "no fields, all body" (the name then comes
/// from the folder); a block that is opened but not closed, or that is not a YAML map, is an error.
pub fn parse(text: &str) -> Result<ParsedSkill> {
  // A BOM would hide the opening fence.
  let text = text.strip_prefix('\u{feff}').unwrap_or(text);
  let Some(rest) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else {
    return Ok(ParsedSkill { front: MappingOwned::new(), body: text.to_string() });
  };
  // The closing fence is a line made only of `---`.
  let mut offset = 0;
  for line in rest.split_inclusive('\n') {
    if line.trim_end_matches(['\r', '\n']) == "---" {
      let yaml = &rest[..offset];
      let body = rest[offset + line.len()..].trim_start_matches(['\r', '\n']);
      let front = if yaml.trim().is_empty() {
        MappingOwned::new()
      } else {
        // The loader returns one node per YAML document; the frontmatter must be a single map.
        // Aliases are resolved by the loader (the anchor's value is copied), so none survive.
        let docs = YamlOwned::load_from_str(yaml)
          .map_err(|e| invalid(format!("invalid frontmatter: {e}")))?;
        match <[YamlOwned; 1]>::try_from(docs) {
          Ok([YamlOwned::Mapping(m)]) => m,
          _ => return Err(invalid("the frontmatter is not a list of fields")),
        }
      };
      return Ok(ParsedSkill { front, body: body.to_string() });
    }
    offset += line.len();
  }
  Err(invalid("the frontmatter is not closed with ---"))
}

impl ParsedSkill {
  /// String value of a frontmatter field, if it is a string.
  pub fn str_field(&self, key: &str) -> Option<&str> {
    self.front.get(&yaml_str(key)).and_then(YamlOwned::as_str)
  }

  /// True when the skill asks not to be shown to the model.
  pub fn hidden_from_model(&self) -> bool {
    self.front.get(&yaml_str(HIDDEN_KEY)).and_then(YamlOwned::as_bool).unwrap_or(false)
  }

  /// Text of the file: frontmatter (known and unknown fields, original order) then the body.
  pub fn render(&self) -> Result<String> {
    let yaml = if self.front.is_empty() {
      // The emitter would write `{}`; an empty block reads back the same and looks cleaner.
      String::new()
    } else {
      let doc = YamlOwned::Mapping(self.front.clone());
      let mut out = String::new();
      YamlEmitter::new(&mut out)
        .dump(&Yaml::from(&doc))
        .map_err(|e| invalid(format!("cannot write the frontmatter: {e}")))?;
      // `dump` opens with its own `---` document marker and ends without a line break; the
      // fences are written below, so keep only the map itself.
      let body = out.strip_prefix("---\n").unwrap_or(&out);
      format!("{body}\n")
    };
    Ok(format!("---\n{yaml}---\n\n{}\n", self.body.trim_end()))
  }
}

/// Checks the editor input of a personal skill: name format, description required and bounded,
/// file size bounded. Each failure has its own code (`skill_name_invalid`,
/// `skill_description_required`, `skill_too_long`) so the UI can say what to fix. Strict on purpose: imported skills are read leniently, written ones are not.
pub fn validate_input(input: &SkillInput) -> Result<()> {
  if !is_valid_name(&input.name) {
    return Err(StoreError::new(
      "skill_name_invalid",
      "the name must be 1-64 characters: lowercase letters, digits and hyphens",
    ));
  }
  let description = input.description.trim();
  if description.is_empty() {
    return Err(StoreError::new("skill_description_required", "the description is required"));
  }
  if description.chars().count() > MAX_DESCRIPTION_LEN {
    return Err(StoreError::new("skill_too_long", "the description is too long"));
  }
  if input.body.len() + description.len() > MAX_SKILL_FILE {
    return Err(StoreError::new("skill_too_long", "the skill is too long"));
  }
  Ok(())
}

/// Text of a `SKILL.md` for `input`, starting from `existing` (the current file) when editing so
/// that unknown frontmatter fields survive. `existing: None` creates a fresh file.
pub fn render_input(existing: Option<&str>, input: &SkillInput) -> Result<String> {
  let mut parsed = match existing {
    Some(text) => parse(text)?,
    None => ParsedSkill { front: MappingOwned::new(), body: String::new() },
  };
  // Only the two fields the editor owns are touched. Replacing an existing key keeps its position.
  parsed.front.replace(yaml_str(NAME_KEY), yaml_str(&input.name));
  parsed.front.replace(yaml_str(DESCRIPTION_KEY), yaml_str(input.description.trim()));
  parsed.body = input.body.clone();
  let text = parsed.render()?;
  if text.len() > MAX_SKILL_FILE {
    return Err(StoreError::new("skill_too_long", "the skill is too long"));
  }
  Ok(text)
}

/// Display title of a skill: the text of the first `# ` heading of the body, or `fallback` (the
/// skill name) when there is none. Computed in the shell so the UI can draw the whole tree from
/// the plugin list without reading every skill. Only a level-1 ATX heading counts, and fenced
/// code is skipped so a `# comment` inside a code block is never mistaken for a title.
pub fn title_of(body: &str, fallback: &str) -> String {
  let mut in_fence = false;
  for line in body.lines() {
    let t = line.trim_start();
    if t.starts_with("```") || t.starts_with("~~~") {
      in_fence = !in_fence;
    } else if !in_fence && let Some(h) = line.strip_prefix("# ") {
      let h = h.trim().trim_end_matches('#').trim();
      if !h.is_empty() {
        return h.to_string();
      }
    }
  }
  fallback.to_string()
}

/// Name and description of a skill read from disk, with the fallbacks used for imported files:
/// the name comes from the folder when the frontmatter has none, and a missing description falls
/// back to the first line of the body (Claude does the same). A name that breaks the rule is an
/// error, because it would end up in a path and in the prompt.
pub fn read_meta(parsed: &ParsedSkill, folder_name: &str) -> Result<(String, String)> {
  let name = parsed.str_field(NAME_KEY).unwrap_or(folder_name).trim().to_string();
  if !is_valid_name(&name) {
    return Err(invalid(format!("invalid skill name {name:?}")));
  }
  let description = match parsed.str_field(DESCRIPTION_KEY).map(str::trim) {
    Some(d) if !d.is_empty() => d.to_string(),
    _ => parsed
      .body
      .lines()
      .map(|l| l.trim().trim_start_matches('#').trim())
      .find(|l| !l.is_empty())
      .unwrap_or("")
      .to_string(),
  };
  if description.is_empty() {
    return Err(invalid(format!("skill {name} has no description")));
  }
  // Truncate on a character boundary: an imported description may be longer than the standard allows.
  let description: String = description.chars().take(MAX_DESCRIPTION_LEN).collect();
  Ok((name, description))
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: the title is the first level-1 heading, ignoring code fences and deeper headings.
  #[test]
  fn title_of_takes_first_h1_or_falls_back() {
    assert_eq!(title_of("# Charts\n\ntext", "charts"), "Charts");
    assert_eq!(title_of("intro\n## Sub\n# Real ##\n", "x"), "Real");
    assert_eq!(title_of("```\n# comment\n```\n# After", "x"), "After");
    assert_eq!(title_of("no heading\n## only h2", "fallback"), "fallback");
    assert_eq!(title_of("#nospace", "fallback"), "fallback");
  }

  fn input(name: &str) -> SkillInput {
    SkillInput { name: name.into(), description: "Does a thing".into(), body: "Steps.".into() }
  }

  /// Scenario: unknown frontmatter fields (and their order) survive an edit of the editor's fields.
  #[test]
  fn editing_keeps_unknown_frontmatter_fields() {
    let original = "---\nname: pdf\nlicense: MIT\ndescription: old\nallowed-tools: [read]\nmetadata:\n  team: a\n---\n\nOld body\n";
    let mut edit = input("pdf");
    edit.description = "new".into();
    edit.body = "New body".into();
    let text = render_input(Some(original), &edit).unwrap();
    let parsed = parse(&text).unwrap();
    assert_eq!(parsed.str_field("description"), Some("new"));
    assert_eq!(parsed.str_field("license"), Some("MIT"));
    assert!(parsed.front.contains_key(&yaml_str("allowed-tools")));
    assert!(parsed.front.contains_key(&yaml_str("metadata")));
    assert_eq!(parsed.body.trim(), "New body");
    // Field order is the original one: editing a field does not move it to the end.
    let keys: Vec<_> = parsed.front.keys().filter_map(YamlOwned::as_str).collect();
    assert_eq!(keys, ["name", "license", "description", "allowed-tools", "metadata"]);
    // Nested and list values come back intact.
    let tools = parsed.front.get(&yaml_str("allowed-tools")).unwrap();
    assert_eq!(tools.as_sequence_get(0).and_then(YamlOwned::as_str), Some("read"));
    let meta = parsed.front.get(&yaml_str("metadata")).unwrap();
    assert_eq!(meta.as_mapping_get("team").and_then(YamlOwned::as_str), Some("a"));
  }

  /// Scenario: descriptions that look like YAML syntax, other types or fences are written quoted,
  /// so they read back as the same string and never break the frontmatter.
  #[test]
  fn render_round_trips_tricky_strings() {
    for desc in [
      "Use when: the user asks",
      "# not a comment",
      "true",
      "123",
      "null",
      "- dash",
      "[brackets] and {braces}",
      "quote \" and ' apostrophe",
      "line one\nline two",
      "---",
      "àccénti e emoji 📄",
    ] {
      let mut skill = input("tricky");
      skill.description = desc.into();
      let text = render_input(None, &skill).unwrap();
      let parsed = parse(&text).unwrap();
      assert_eq!(parsed.str_field("description"), Some(desc), "{text}");
      assert_eq!(parsed.str_field("name"), Some("tricky"));
      assert_eq!(parsed.body, "Steps.\n");
    }
  }

  /// Scenario: a new skill is written as a plain, readable frontmatter.
  #[test]
  fn render_writes_plain_frontmatter() {
    let text = render_input(None, &input("pdf")).unwrap();
    assert_eq!(text, "---\nname: pdf\ndescription: Does a thing\n---\n\nSteps.\n");
  }

  /// Scenario: an empty frontmatter block is written empty and reads back as no fields.
  #[test]
  fn render_empty_frontmatter() {
    let skill = ParsedSkill { front: MappingOwned::new(), body: "b".into() };
    let text = skill.render().unwrap();
    assert_eq!(text, "---\n---\n\nb\n");
    assert!(parse(&text).unwrap().front.is_empty());
  }

  /// Scenario: anchors and aliases are resolved on read, so the value is written out in full.
  #[test]
  fn aliases_are_resolved() {
    let p = parse("---\nbase: &d Shared text\ndescription: *d\n---\nb").unwrap();
    assert_eq!(p.str_field("description"), Some("Shared text"));
    assert!(p.render().unwrap().contains("description: Shared text"));
  }

  /// Scenario: a file without frontmatter is all body; an unclosed or non-map block is refused.
  #[test]
  fn parse_handles_missing_and_broken_frontmatter() {
    assert_eq!(parse("just text").unwrap().body, "just text");
    assert_eq!(parse("---\nname: a\n").unwrap_err().code, "skill_invalid");
    assert_eq!(parse("---\n- a\n- b\n---\nbody").unwrap_err().code, "skill_invalid");
    assert_eq!(parse("---\n: : :\n  bad: [\n---\nbody").unwrap_err().code, "skill_invalid");
  }

  /// Scenario: Windows line endings and a BOM do not hide the frontmatter.
  #[test]
  fn parse_accepts_crlf_and_bom() {
    let p = parse("\u{feff}---\r\nname: a\r\n---\r\nbody").unwrap();
    assert_eq!(p.str_field("name"), Some("a"));
    assert_eq!(p.body, "body");
  }

  /// Scenario: name and description limits of a written skill.
  #[test]
  fn validate_input_enforces_limits() {
    assert!(validate_input(&input("ok-name-1")).is_ok());
    for bad in ["", "Upper", "a b", "-a", "a-", "a/b", "..", &"a".repeat(65)] {
      assert_eq!(validate_input(&input(bad)).unwrap_err().code, "skill_name_invalid", "{bad:?}");
    }
    let mut no_desc = input("a");
    no_desc.description = "  ".into();
    assert!(validate_input(&no_desc).is_err());
    let mut long = input("a");
    long.description = "x".repeat(MAX_DESCRIPTION_LEN + 1);
    assert!(validate_input(&long).is_err());
    let mut huge = input("a");
    huge.body = "x".repeat(MAX_SKILL_FILE);
    assert!(validate_input(&huge).is_err());
  }

  /// Scenario: an imported skill with no name or description gets them from folder and body.
  #[test]
  fn read_meta_uses_fallbacks_and_refuses_bad_names() {
    let p = parse("# Heading line\nmore").unwrap();
    assert_eq!(read_meta(&p, "my-skill").unwrap(), ("my-skill".into(), "Heading line".into()));
    let bad = parse("---\nname: ../x\ndescription: d\n---\nb").unwrap();
    assert!(read_meta(&bad, "f").is_err());
    assert!(read_meta(&parse("").unwrap(), "f").is_err());
  }

  /// Scenario: `disable-model-invocation: true` is detected.
  #[test]
  fn hidden_flag_is_read() {
    assert!(parse("---\ndisable-model-invocation: true\n---\nb").unwrap().hidden_from_model());
    assert!(!parse("---\nname: a\n---\nb").unwrap().hidden_from_model());
  }
}
