//! Entries of the official Claude marketplace that AION does not offer because of their licence.
//!
//! Role: the official catalog is written for Claude Code, and some of its plugins may not be used in
//! another product, restrict commercial use, or have no licence at all. `marketplace.rs` drops them
//! from the catalog it reads and from the cached one, so they are neither shown nor installable by
//! name. Reviewed on 2026-12-24 at commit `c9308d8` (`docs/piano-marketplace-plugin.md`, "Plugin
//! esclusi per la licenza"): entries added later are not covered until the review is repeated.
//!
//! Only the official catalog is filtered. A marketplace or a GitHub link the user adds is the user's
//! own choice, and a plugin already installed stays.

use std::collections::BTreeMap;

/// Entry names with the reason of the exclusion, by kind of problem.
const EXCLUDED: &[(&str, &str)] = &[
  // The licence rules out use from AION.
  ("claude-security", "proprietary, only with Anthropic products"),
  ("sonarqube", "SSAL-1.0, not with AI technology outside the program"),
  ("zocks-advisor", "modified Apache-2.0, commercial use needs written consent"),
  // Usable with limits that a commercial product should not pass on to its users unseen.
  ("remember", "community licence, no commercial redistribution or competing use"),
  ("sentry-cli", "FSL-1.1, no competing use"),
  ("pigment", "Pigment Skills License, no competing use"),
  ("databricks", "Databricks License, only with Databricks services"),
  ("mergify", "proprietary, only with the Mergify service"),
  ("unity", "Unity Companion License, only for Unity projects"),
  ("zyte-web-data", "proprietary EULA"),
  ("semgrep", "proprietary, all rights reserved"),
  ("legalzoom", "proprietary"),
  // Strong copyleft: excluded so that their code never gets near a closed-source product.
  ("postiz", "AGPL-3.0"),
  ("build-with-wordpress", "GPL-2.0"),
  // No licence in the plugin or its repository: all rights reserved by default.
  ("browser-use", "no licence"),
  ("circleback", "no licence"),
  ("clay", "no licence"),
  ("figma", "no licence"),
  ("learn-with-coursera", "no licence"),
  ("prisma", "no licence"),
  ("servicenow-sdk", "no licence"),
  ("sonatype-guide", "no licence"),
  ("vanguard-advisor-tools", "no licence"),
  // Repository not reachable at the review: the licence could not be read.
  ("sumup", "licence not verifiable"),
  ("vibe-prospecting", "licence not verifiable"),
];

/// Whether entry `name` of the official catalog is excluded. `renames` is the catalog's own table
/// (old name → new name): an excluded plugin stays excluded under its new name.
pub fn is_excluded(name: &str, renames: &BTreeMap<String, Option<String>>) -> bool {
  EXCLUDED.iter().any(|(excluded, _)| {
    *excluded == name || renames.get(*excluded).is_some_and(|new| new.as_deref() == Some(name))
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: an excluded entry is recognized by its name and by the name it was renamed to; a
  /// withdrawn one (`null`) and any other entry are not affected.
  #[test]
  fn excluded_by_name_and_after_a_rename() {
    let renames = BTreeMap::from([
      ("sonarqube".to_string(), Some("sonar".to_string())),
      ("unity".to_string(), None),
      ("old-linear".to_string(), Some("linear".to_string())),
    ]);
    assert!(is_excluded("claude-security", &renames));
    assert!(is_excluded("sonarqube", &renames) && is_excluded("sonar", &renames));
    assert!(!is_excluded("linear", &renames) && !is_excluded("sentry", &renames));
  }
}
