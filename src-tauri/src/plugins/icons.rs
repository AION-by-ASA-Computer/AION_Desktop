//! Icons of the marketplace plugins: found, downloaded and cached by the shell, handed to the UI
//! as `data:` URLs.
//!
//! Role: `marketplace.json` has no icon field (`docs/piano-marketplace-plugin.md` §5bis), so an
//! icon is guessed from what an entry does say, in order:
//! 1. the avatar of the GitHub owner of its source, when that owner is the author (a company
//!    repository such as `stripe/ai`, or the marketplace owner's own plugins);
//! 2. the site of its `homepage` (when it is not GitHub): `apple-touch-icon.png`, then
//!    `favicon.ico`.
//!
//! An installed plugin that did not come from a catalog gets the avatar of the repository it was
//! installed from, or the site icon of its remote MCP server ([`installed_candidates`]).
//!
//! Otherwise the UI keeps its lettered tile. The WebView never contacts those sites: the shell
//! downloads with the system proxy, refuses anything that is not a small PNG/JPEG/GIF/WebP/ICO
//! (no SVG: it can carry scripts and is not needed), and caches the result in `plugins/.icons/`,
//! misses included (retried after a week), so browsing the catalog costs the network once.
//!
//! Network safety: only `https` URLs on domain names (no IP addresses, no `localhost`), at most 3
//! redirects under the same rules, short timeouts. The hosts come from catalogs the user chose to
//! follow; a name that resolves to a private address is not blocked (residual risk accepted: a GET
//! of an image path, nothing sent but the request).
//! Used by: `mod.rs` (`marketplace_icons`, `plugin_icons`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::Engine;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};

use super::download;
use super::marketplace::{Catalog, EntrySource, MarketPlugin};
use crate::layout;
use crate::store::{Result, StoreError};

/// Largest icon accepted (a touch icon is usually 10–40 KB).
const MAX_ICON_BYTES: usize = 256 * 1024;
/// Most icons resolved in one call (a catalog page asks for the visible entries).
const MAX_PER_CALL: usize = 400;
/// Downloads in flight at once: fast enough for a page, gentle with the sites.
const PARALLEL: usize = 8;
/// A miss is retried after this long (a site may add an icon; no hammering meanwhile).
const MISS_TTL: Duration = Duration::from_secs(7 * 24 * 3600);

/// True for an `https` URL on a domain name that is not local: the only URLs fetched.
fn fetchable(url: &reqwest::Url) -> bool {
  url.scheme() == "https"
    && url.domain().is_some_and(|d| {
      let d = d.to_ascii_lowercase();
      d.contains('.') && d != "localhost" && !d.ends_with(".localhost") && !d.ends_with(".local")
    })
}

/// The HTTP client of the icons: short timeouts, redirects only to [`fetchable`] URLs.
pub fn client() -> Result<reqwest::Client> {
  reqwest::Client::builder()
    .user_agent(concat!("AION-Desktop/", env!("CARGO_PKG_VERSION")))
    .connect_timeout(Duration::from_secs(5))
    .timeout(Duration::from_secs(10))
    .redirect(reqwest::redirect::Policy::custom(|attempt| {
      if attempt.previous().len() < 3 && fetchable(attempt.url()) {
        attempt.follow()
      } else {
        attempt.stop()
      }
    }))
    .build()
    .map_err(|e| StoreError::new("download_failed", format!("cannot create the HTTP client: {e}")))
}

/// Avatar of GitHub account `owner`. `avatars.githubusercontent.com/<owner>` must not be used: it
/// knows only numeric ids and answers any name with the same generic picture. This address
/// redirects to the right one.
fn avatar(owner: &str) -> String {
  format!("https://github.com/{owner}.png?size=96")
}

/// The two usual icon addresses of site `host`, best first.
fn site_icons(host: &str) -> [String; 2] {
  [format!("https://{host}/apple-touch-icon.png"), format!("https://{host}/favicon.ico")]
}

/// The URLs to try for an installed plugin: `repo` (`owner/name`) it was downloaded from, else
/// the site of its first remote server, then that site without its first label (a server lives on
/// `mcp.clickup.com`, the logo on `clickup.com`). Pure: tested without network.
pub fn installed_candidates(repo: Option<&str>, server_urls: &[&str]) -> Vec<String> {
  if let Some(owner) = repo.and_then(|r| r.split('/').next()).filter(|o| !o.is_empty()) {
    return vec![avatar(owner)];
  }
  let Some(host) = server_urls
    .iter()
    .filter_map(|u| reqwest::Url::parse(u).ok())
    .find(fetchable)
    .and_then(|u| u.domain().map(str::to_ascii_lowercase))
  else {
    return Vec::new();
  };
  let mut out = site_icons(&host).to_vec();
  if let Some((_, parent)) = host.split_once('.')
    && parent.contains('.')
  {
    out.extend(site_icons(parent));
  }
  out
}

/// The URLs to try for `entry` of `catalog`, best first (see the module doc). Pure: tested
/// without network.
pub fn candidates(catalog: &Catalog, entry: &MarketPlugin) -> Vec<String> {
  let mut out = Vec::new();
  let market_owner = catalog.repo.split('/').next().unwrap_or_default();
  if let EntrySource::Github { repo, .. } = &entry.source {
    let owner = repo.split('/').next().unwrap_or_default();
    // A plugin kept in the marketplace's own repository is not necessarily by its owner
    // (`external_plugins/linear` sits in Anthropic's repository): the avatar only when the
    // entry says the marketplace owner wrote it.
    let own_plugin = entry.author.is_some() && entry.author == catalog.owner;
    if !owner.is_empty() && (!owner.eq_ignore_ascii_case(market_owner) || own_plugin) {
      out.push(avatar(owner));
    }
  }
  if let Some(url) = entry.homepage.as_deref().and_then(|h| reqwest::Url::parse(h).ok()) {
    let host = url.domain().unwrap_or_default().to_ascii_lowercase();
    let github =
      host == "github.com" || host.ends_with(".github.com") || host.ends_with(".github.io");
    if fetchable(&url) && !github {
      out.extend(site_icons(&host));
    }
  }
  out
}

/// MIME type of an image from its first bytes, for the formats accepted; `None` otherwise (an
/// HTML error page served with status 200 is common).
fn image_mime(bytes: &[u8]) -> Option<&'static str> {
  match bytes {
    [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
    [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
    [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
    [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
    [0, 0, 1, 0, ..] => Some("image/x-icon"),
    _ => None,
  }
}

/// The first candidate that is a real image, as a `data:` URL; `None` when none is.
async fn fetch_first(client: &reqwest::Client, urls: &[String]) -> Option<String> {
  for url in urls {
    let Ok(parsed) = reqwest::Url::parse(url) else { continue };
    if !fetchable(&parsed) {
      continue;
    }
    if let Ok(Some(bytes)) = download::fetch_optional(client, url, MAX_ICON_BYTES).await
      && let Some(mime) = image_mime(&bytes)
    {
      let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
      return Some(format!("data:{mime};base64,{b64}"));
    }
  }
  None
}

/// Cache file names for a candidate list: the same list (same entry, same catalog data) always
/// maps to the same files, and a changed homepage gets a fresh lookup.
fn cache_paths(dir: &Path, urls: &[String]) -> (PathBuf, PathBuf) {
  let mut h = Sha256::new();
  h.update(urls.join("\n").as_bytes());
  let key: String = h.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect();
  (dir.join(format!("{key}.txt")), dir.join(format!("{key}.none")))
}

/// What the cache knows: `Some(Some(url))` an icon, `Some(None)` a recent miss, `None` unknown.
fn read_cache(hit: &Path, miss: &Path) -> Option<Option<String>> {
  if let Ok(text) = std::fs::read_to_string(hit) {
    return Some(Some(text));
  }
  let age = std::fs::metadata(miss).and_then(|m| m.modified()).ok()?;
  let fresh = SystemTime::now().duration_since(age).is_ok_and(|a| a < MISS_TTL);
  fresh.then_some(None)
}

/// Icons of entries `names` of `catalog`, as `name → data: URL`; names without an icon are left
/// out (the UI shows its tile). Side effects: downloads, and writes `plugins/.icons/`.
pub async fn for_entries(
  data: &Path,
  client: &reqwest::Client,
  catalog: &Catalog,
  names: &[String],
) -> BTreeMap<String, String> {
  let jobs: Vec<(String, Vec<String>)> = names
    .iter()
    .take(MAX_PER_CALL)
    .filter_map(|n| catalog.plugins.iter().find(|p| &p.name == n))
    .map(|p| (p.name.clone(), candidates(catalog, p)))
    .collect();
  resolve(data, client, jobs).await
}

/// Finds the icon of each `(name, candidates)`: from the cache, else from the network. Names
/// without an icon are left out. Side effects: as [`for_entries`].
pub async fn resolve(
  data: &Path,
  client: &reqwest::Client,
  mut jobs: Vec<(String, Vec<String>)>,
) -> BTreeMap<String, String> {
  let dir = layout::plugins_icons_dir(data);
  let _ = std::fs::create_dir_all(&dir);
  jobs.retain(|(_, urls)| !urls.is_empty());
  futures_util::stream::iter(jobs)
    .map(|(name, urls)| {
      let dir = dir.clone();
      async move {
        let (hit, miss) = cache_paths(&dir, &urls);
        let icon = match read_cache(&hit, &miss) {
          Some(known) => known,
          None => {
            let found = fetch_first(client, &urls).await;
            // Cache writes are best effort: a failure only means asking again next time.
            match &found {
              Some(url) => {
                let _ = std::fs::write(&hit, url);
              }
              None => {
                let _ = std::fs::write(&miss, b"");
              }
            }
            found
          }
        };
        icon.map(|i| (name, i))
      }
    })
    .buffer_unordered(PARALLEL)
    .filter_map(|x| async move { x })
    .collect()
    .await
}

#[cfg(test)]
mod tests {
  use super::super::marketplace::{parse_catalog, tests::SHA};
  use super::*;

  /// Scenario: the avatar is used for a company's own repository and for the marketplace
  /// owner's plugins, not for third-party plugins kept in the marketplace repository; GitHub
  /// homepages give no favicon.
  #[test]
  fn candidates_follow_authorship() {
    let text = r#"{"owner":{"name":"Anthropic"},"plugins":[
      {"name":"own","author":{"name":"Anthropic"},"source":"./plugins/own",
       "homepage":"https://github.com/anthropics/x"},
      {"name":"linear","source":"./external_plugins/linear",
       "homepage":"https://github.com/anthropics/x/tree/main/external_plugins/linear"},
      {"name":"stripe","source":{"source":"url","url":"https://github.com/stripe/ai.git"},
       "homepage":"https://docs.stripe.com/mcp"},
      {"name":"local","source":"./plugins/local","homepage":"https://192.168.1.10/x"}
    ]}"#;
    let c = parse_catalog("m", "anthropics/market", SHA, text).unwrap();
    let of = |n: &str| candidates(&c, c.plugins.iter().find(|p| p.name == n).unwrap());
    assert_eq!(of("own"), ["https://github.com/anthropics.png?size=96"]);
    assert!(of("linear").is_empty());
    assert_eq!(
      of("stripe"),
      [
        "https://github.com/stripe.png?size=96",
        "https://docs.stripe.com/apple-touch-icon.png",
        "https://docs.stripe.com/favicon.ico",
      ]
    );
    assert!(of("local").is_empty(), "IP addresses are never fetched");
  }

  /// Scenario: a server typed in by the user shows its site's logo, a plugin from a GitHub link its
  /// owner's avatar; a local program or a local address gives nothing to look up.
  #[test]
  fn installed_plugins_have_candidates() {
    assert_eq!(
      installed_candidates(None, &["https://mcp.clickup.com/mcp"]),
      [
        "https://mcp.clickup.com/apple-touch-icon.png",
        "https://mcp.clickup.com/favicon.ico",
        "https://clickup.com/apple-touch-icon.png",
        "https://clickup.com/favicon.ico",
      ]
    );
    assert_eq!(installed_candidates(None, &["https://acme.com/mcp"]).len(), 2);
    assert_eq!(
      installed_candidates(Some("MicrosoftDocs/mcp"), &["https://x.example/mcp"]),
      ["https://github.com/MicrosoftDocs.png?size=96"]
    );
    assert!(installed_candidates(None, &["http://localhost:3000/mcp", "npx server"]).is_empty());
  }

  /// Scenario: only real images of the accepted formats become icons.
  #[test]
  fn only_known_images_are_kept() {
    assert_eq!(image_mime(b"\x89PNG\r\n\x1a\n...."), Some("image/png"));
    assert_eq!(image_mime(&[0, 0, 1, 0, 1, 0]), Some("image/x-icon"));
    assert_eq!(image_mime(b"<!doctype html>"), None);
    assert_eq!(image_mime(b"<svg xmlns="), None);
  }

  /// Scenario: a cached miss is not retried before its time; a hit is reused.
  #[test]
  fn cache_remembers_hits_and_misses() {
    let t = super::super::manifest::tests::Tmp::new("icons");
    let urls = vec!["https://a.example/x.png".to_string()];
    let (hit, miss) = cache_paths(&t.0, &urls);
    assert_eq!(read_cache(&hit, &miss), None);
    std::fs::write(&miss, b"").unwrap();
    assert_eq!(read_cache(&hit, &miss), Some(None));
    std::fs::write(&hit, "data:image/png;base64,AA").unwrap();
    assert_eq!(read_cache(&hit, &miss), Some(Some("data:image/png;base64,AA".into())));
  }
}
