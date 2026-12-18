//! Company policy for the agent browser, set by IT (`docs/piano-browser-integrato.md`, 1.10).
//!
//! IT can turn the agent browser off and say which sites it may open, without touching each
//! user's settings. The policy is read once, at first use, from two machine-wide sources that a
//! normal user cannot change:
//! - **Windows registry** (Group Policy, Intune): `HKLM\SOFTWARE\Policies\AION\Desktop`, values
//!   `BrowserEnabled` (DWORD, 0 = off), `BrowserBlockedDomains`, `BrowserReadOnlyDomains`,
//!   `BrowserAllowedDomains` (REG_SZ with `;`, `,` or new-line separated domains, or REG_MULTI_SZ);
//! - **policy file** (every OS, e.g. deployed by an MDM): [`policy_file`], JSON
//!   `{"browserEnabled": false, "blockedDomains": [...], "readOnlyDomains": [...],
//!   "allowedDomains": [...]}`, every field optional.
//!
//! When both exist they add up: the browser is off if either turns it off, the domain lists are
//! joined. A domain covers its subdomains. Meaning of the lists:
//! - `blockedDomains`: the agent never opens or reads these sites;
//! - `readOnlyDomains`: the agent may read them, never act on them (like banks, `policy.rs`);
//! - `allowedDomains`: when not empty, the agent opens only these sites (everything else is
//!   blocked); `blockedDomains` still wins inside them.
//!
//! The user's own switch is per agent: the `browser` server of the `aion` plugin can be turned off
//! in the agent editor (`disabledServers`), like any plugin server.
//!
//! Who uses it: `policy.rs` (site rules), `bridge.rs` (opening and reading pages),
//! `commands.rs` (no browser at all when off), `mcp_bridge.rs` and `plugins/store.rs` (the
//! browser tools and skill are not offered when off).

use std::path::PathBuf;
use std::sync::OnceLock;

use serde::Deserialize;

/// The company policy in force. Default: browser on, no extra site rules.
#[derive(Debug, Clone, PartialEq)]
pub struct ManagedPolicy {
  /// False when IT turned the agent browser off.
  pub enabled: bool,
  pub blocked: Vec<String>,
  pub read_only: Vec<String>,
  pub allowed: Vec<String>,
}

impl Default for ManagedPolicy {
  fn default() -> Self {
    ManagedPolicy { enabled: true, blocked: Vec::new(), read_only: Vec::new(), allowed: Vec::new() }
  }
}

/// What the company policy says about one site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManagedSite {
  /// No company rule (the built-in rules of `policy.rs` still apply).
  Open,
  /// Readable, never acted on.
  ReadOnly,
  /// Never opened or read: on the block list, or outside a non-empty allow list.
  Blocked,
}

impl ManagedPolicy {
  /// The company rule for `host` (lower-case host name, as `policy::host_of` returns it). Pages
  /// without a host (`about:blank`) are always open.
  pub fn site(&self, host: &str) -> ManagedSite {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
      return ManagedSite::Open;
    }
    let listed = |list: &[String]| list.iter().any(|d| covers(d, &host));
    if listed(&self.blocked) || (!self.allowed.is_empty() && !listed(&self.allowed)) {
      ManagedSite::Blocked
    } else if listed(&self.read_only) {
      ManagedSite::ReadOnly
    } else {
      ManagedSite::Open
    }
  }

  /// Adds the rules of `other` (see the module docs: off wins, lists are joined).
  fn merge(mut self, other: ManagedPolicy) -> ManagedPolicy {
    self.enabled &= other.enabled;
    self.blocked.extend(other.blocked);
    self.read_only.extend(other.read_only);
    self.allowed.extend(other.allowed);
    self
  }
}

/// True when `domain` is `host` or one of its parents (`example.com` covers `www.example.com`, not
/// `notexample.com`). A leading `*.` or `.` in the configured domain is accepted and ignored.
fn covers(domain: &str, host: &str) -> bool {
  let domain = domain.trim().trim_start_matches("*.").trim_start_matches('.');
  !domain.is_empty()
    && (host == domain || host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.')))
}

/// Splits a registry string into domains: `;`, `,`, spaces and new lines separate them.
fn split_domains(text: &str) -> Vec<String> {
  text
    .split([';', ',', '\n', '\r', ' ', '\0'])
    .map(|d| d.trim().to_ascii_lowercase())
    .filter(|d| !d.is_empty())
    .collect()
}

/// Shape of the policy file.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PolicyFile {
  browser_enabled: Option<bool>,
  blocked_domains: Vec<String>,
  read_only_domains: Vec<String>,
  allowed_domains: Vec<String>,
}

/// Parses the policy file. A file that cannot be parsed turns the browser **off**: IT wrote it to
/// restrict something, and guessing which restriction failed would be unsafe.
fn from_json(text: &str) -> ManagedPolicy {
  match serde_json::from_str::<PolicyFile>(text) {
    Ok(f) => {
      let lower = |v: Vec<String>| v.into_iter().flat_map(|d| split_domains(&d)).collect();
      ManagedPolicy {
        enabled: f.browser_enabled.unwrap_or(true),
        blocked: lower(f.blocked_domains),
        read_only: lower(f.read_only_domains),
        allowed: lower(f.allowed_domains),
      }
    }
    Err(e) => {
      log::warn!("browser policy file is not valid JSON ({e}): agent browser turned off");
      ManagedPolicy { enabled: false, ..ManagedPolicy::default() }
    }
  }
}

/// Machine-wide policy file: `%ProgramData%\AION\Desktop\browser-policy.json` on Windows,
/// `/Library/Application Support/AION Desktop/browser-policy.json` on macOS,
/// `/etc/aion-desktop/browser-policy.json` on Linux. Only administrators can write these folders.
pub fn policy_file() -> PathBuf {
  #[cfg(windows)]
  {
    let base = std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into());
    PathBuf::from(base).join("AION").join("Desktop").join("browser-policy.json")
  }
  #[cfg(target_os = "macos")]
  {
    PathBuf::from("/Library/Application Support/AION Desktop/browser-policy.json")
  }
  #[cfg(all(unix, not(target_os = "macos")))]
  {
    PathBuf::from("/etc/aion-desktop/browser-policy.json")
  }
}

/// Reads both sources now. A missing source adds nothing.
fn load() -> ManagedPolicy {
  let mut policy = ManagedPolicy::default();
  if let Ok(text) = std::fs::read_to_string(policy_file()) {
    policy = policy.merge(from_json(&text));
  }
  #[cfg(windows)]
  {
    policy = policy.merge(registry::load());
  }
  if policy != ManagedPolicy::default() {
    log::info!(
      "browser policy from IT: enabled={}, {} blocked, {} read-only, {} allowed domains",
      policy.enabled,
      policy.blocked.len(),
      policy.read_only.len(),
      policy.allowed.len()
    );
  }
  policy
}

/// The policy in force, read on first use and kept for the life of the app (IT changes apply at
/// the next start, as for most managed applications).
pub fn current() -> &'static ManagedPolicy {
  static POLICY: OnceLock<ManagedPolicy> = OnceLock::new();
  POLICY.get_or_init(load)
}

/// True when the agent browser may run on this machine.
pub fn browser_enabled() -> bool {
  current().enabled
}

/// Whether the agent browser is on, for the UI: the header pill and the Browser panel hide or
/// explain themselves when IT turned it off.
#[tauri::command]
pub fn browser_enabled_get() -> bool {
  browser_enabled()
}

/// Windows Group Policy values under `HKLM\SOFTWARE\Policies\AION\Desktop`.
#[cfg(windows)]
mod registry {
  use super::{ManagedPolicy, split_domains};
  use windows_sys::Win32::System::Registry::{
    HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_MULTI_SZ, RRF_RT_REG_SZ, RegGetValueW,
  };

  const KEY: &str = r"SOFTWARE\Policies\AION\Desktop";

  fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
  }

  /// A DWORD value, `None` when absent.
  fn dword(name: &str) -> Option<u32> {
    let (key, name) = (wide(KEY), wide(name));
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    // SAFETY: valid NUL-terminated strings and a buffer of `size` bytes.
    let status = unsafe {
      RegGetValueW(
        HKEY_LOCAL_MACHINE,
        key.as_ptr(),
        name.as_ptr(),
        RRF_RT_REG_DWORD,
        std::ptr::null_mut(),
        (&mut value as *mut u32).cast(),
        &mut size,
      )
    };
    (status == 0).then_some(value)
  }

  /// A REG_SZ or REG_MULTI_SZ value as text (MULTI_SZ parts separated by NUL), `None` when absent.
  fn text(name: &str) -> Option<String> {
    let (key, name) = (wide(KEY), wide(name));
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_MULTI_SZ;
    let mut size: u32 = 0;
    // First call: size in bytes.
    // SAFETY: a null buffer asks for the size only.
    let status = unsafe {
      RegGetValueW(
        HKEY_LOCAL_MACHINE,
        key.as_ptr(),
        name.as_ptr(),
        flags,
        std::ptr::null_mut(),
        std::ptr::null_mut(),
        &mut size,
      )
    };
    if status != 0 || size == 0 {
      return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    // SAFETY: the buffer holds `size` bytes.
    let status = unsafe {
      RegGetValueW(
        HKEY_LOCAL_MACHINE,
        key.as_ptr(),
        name.as_ptr(),
        flags,
        std::ptr::null_mut(),
        buffer.as_mut_ptr().cast(),
        &mut size,
      )
    };
    (status == 0).then(|| String::from_utf16_lossy(&buffer[..(size as usize) / 2]))
  }

  /// The policy set through the registry; nothing set means the default.
  pub fn load() -> ManagedPolicy {
    let list = |name: &str| text(name).map(|t| split_domains(&t)).unwrap_or_default();
    ManagedPolicy {
      enabled: dword("BrowserEnabled").is_none_or(|v| v != 0),
      blocked: list("BrowserBlockedDomains"),
      read_only: list("BrowserReadOnlyDomains"),
      allowed: list("BrowserAllowedDomains"),
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn list(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
  }

  /// Scenario: block and read-only lists cover subdomains only, never look-alike names.
  #[test]
  fn lists_match_domains_and_subdomains() {
    let p = ManagedPolicy {
      blocked: list(&["facebook.com"]),
      read_only: list(&["*.sharepoint.com"]),
      ..ManagedPolicy::default()
    };
    assert_eq!(p.site("www.facebook.com"), ManagedSite::Blocked);
    assert_eq!(p.site("FACEBOOK.COM."), ManagedSite::Blocked);
    assert_eq!(p.site("notfacebook.com"), ManagedSite::Open);
    assert_eq!(p.site("aion.sharepoint.com"), ManagedSite::ReadOnly);
    assert_eq!(p.site("www.google.com"), ManagedSite::Open);
    assert_eq!(p.site(""), ManagedSite::Open, "about:blank is never blocked");
  }

  /// Scenario: with an allow list only those sites open, and the block list still wins inside it.
  #[test]
  fn allow_list_restricts_everything_else() {
    let p = ManagedPolicy {
      allowed: list(&["aion-asa.com", "wikipedia.org"]),
      blocked: list(&["admin.aion-asa.com"]),
      ..ManagedPolicy::default()
    };
    assert_eq!(p.site("it.wikipedia.org"), ManagedSite::Open);
    assert_eq!(p.site("www.google.com"), ManagedSite::Blocked);
    assert_eq!(p.site("admin.aion-asa.com"), ManagedSite::Blocked);
  }

  /// Scenario: the policy file accepts any subset of fields; a broken file turns the browser off.
  #[test]
  fn policy_file_parsing() {
    let p = from_json(r#"{"blockedDomains":["Example.com; other.org"]}"#);
    assert!(p.enabled);
    assert_eq!(p.blocked, list(&["example.com", "other.org"]));
    assert!(!from_json(r#"{"browserEnabled":false}"#).enabled);
    assert!(!from_json("{not json").enabled, "unreadable policy fails closed");
  }

  /// Scenario: two sources add up: off wins, lists are joined.
  #[test]
  fn sources_merge() {
    let file = ManagedPolicy { blocked: list(&["a.com"]), ..ManagedPolicy::default() };
    let registry =
      ManagedPolicy { enabled: false, blocked: list(&["b.com"]), ..ManagedPolicy::default() };
    let merged = file.merge(registry);
    assert!(!merged.enabled);
    assert_eq!(merged.blocked, list(&["a.com", "b.com"]));
  }

  /// Scenario: registry strings may use any common separator, and MULTI_SZ arrives NUL-separated.
  #[test]
  fn registry_strings_split() {
    assert_eq!(
      split_domains("a.com;b.com, c.com\nd.com\0e.com\0\0"),
      list(&["a.com", "b.com", "c.com", "d.com", "e.com"])
    );
  }
}
