//! Plugin marketplaces in the Claude format: which ones the user follows, their catalogs, and the
//! install of one entry through the regular two-step import.
//!
//! Role: phase 2 of `docs/piano-marketplace-plugin.md`. A marketplace is a GitHub repository with
//! `.claude-plugin/marketplace.json` (the official one is `anthropics/claude-plugins-official`).
//! Rust reads the catalog, keeps only the fields the UI shows, and turns every entry's `source`
//! into an exact GitHub location (repository, commit, folder); `download.rs` then downloads it and
//! the import shows its preview. pi never installs anything: it only runs what is installed.
//!
//! Files (all under `plugins/`, see `layout.rs`):
//! - `marketplaces.json`: the marketplaces followed. Missing = the official one only, so a new
//!   install shows the Claude catalog; removing it is remembered (the file then lists none).
//! - `.marketplaces/<id>.json`: the last catalog read, with the commit it was read at. The UI works
//!   offline from it; relative sources (`./plugins/x`) are downloaded at that same commit, so the
//!   preview always matches the catalog the user browsed.
//!
//! Network: one GitHub API call per refresh (branch → commit), then `raw.githubusercontent.com`
//! for the catalog, never the API for content (60 calls per hour without a token).
//!
//! Errors (stable codes): `marketplace_invalid` (not a marketplace, damaged catalog),
//! `marketplace_exists`, `marketplace_not_found`, `source_unsupported` (an entry that runs a
//! command or comes from npm or another host), plus those of `download.rs` and the import.
//! Used by: `mod.rs` (the `marketplace_*` and `plugin_market_inspect` commands), `icons.rs`.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::download::{self, Endpoints, GithubSource};
use super::store::{now_secs, write_atomic};
use super::{Inspection, PERSONAL_PLUGIN, skill};
use crate::layout;
use crate::plugins_builtin::is_builtin;
use crate::store::{Result, StoreError, is_safe_id};

/// Id of the official Claude marketplace, followed by default.
pub const OFFICIAL_ID: &str = "claude-plugins-official";
/// Its repository.
pub const OFFICIAL_REPO: &str = "anthropics/claude-plugins-official";

/// Largest `marketplace.json` accepted (the official one is about 200 KB).
const MAX_CATALOG_BYTES: usize = 5 * 1024 * 1024;
/// Most entries kept from one catalog (the official one has about 320).
const MAX_ENTRIES: usize = 5000;
/// Longest description kept, in characters: the UI shows two lines, the plugin itself the rest.
const MAX_DESCRIPTION: usize = 1000;
/// Longest short text kept (name, category, author…), in characters.
const MAX_SHORT: usize = 120;

/// A marketplace the user follows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketSource {
  /// Local id (kebab-case), used in file names and recorded with installed plugins.
  pub id: String,
  /// `owner/name` on GitHub.
  pub repo: String,
  /// Branch or tag to follow; `None` = the repository's default branch.
  #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
  pub git_ref: Option<String>,
}

/// Content of `marketplaces.json`.
#[derive(Debug, Default, Serialize, Deserialize)]
struct SourcesFile {
  #[serde(default)]
  marketplaces: Vec<MarketSource>,
}

/// A catalog as read from a marketplace, reduced to what the UI uses.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
  pub id: String,
  pub repo: String,
  /// Commit the catalog was read at; relative sources are downloaded at this commit.
  pub commit: String,
  /// When it was read, Unix seconds.
  pub fetched_at: u64,
  /// The marketplace's own name and description.
  pub name: String,
  pub description: String,
  /// Who publishes it (`owner.name`), e.g. "Anthropic".
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub owner: Option<String>,
  pub plugins: Vec<MarketPlugin>,
  /// Old name → new name (`None` = withdrawn), to recognize installed plugins that were renamed.
  #[serde(default)]
  pub renames: BTreeMap<String, Option<String>>,
}

/// One entry of a catalog.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketPlugin {
  /// Entry name: also the plugin id once installed.
  pub name: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub display_name: Option<String>,
  pub description: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub category: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub author: Option<String>,
  /// Only `https` links are kept (the UI opens it in the browser, `icons.rs` uses its site).
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub homepage: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub version: Option<String>,
  #[serde(default)]
  pub tags: Vec<String>,
  pub source: EntrySource,
}

/// Where an entry's files are, as this app can fetch them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EntrySource {
  /// A folder of a GitHub repository. `commit` is known for relative sources and for most
  /// external ones (the official catalog pins them); otherwise `git_ref` is resolved on install.
  #[serde(rename_all = "camelCase")]
  Github {
    repo: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    commit: Option<String>,
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    git_ref: Option<String>,
    path: String,
  },
  /// Not installable here; `reason` is a stable code the UI explains: `command` (runs a program
  /// to find the plugin), `npm`/`pip` (package registries), `host` (not GitHub), `name` (the name
  /// is not a valid plugin id), `invalid` (malformed source).
  Unsupported { reason: String },
}

/// A followed marketplace with its cached catalog, as the UI lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketView {
  pub id: String,
  pub repo: String,
  /// `None` until the first successful refresh.
  #[serde(skip_serializing_if = "Option::is_none")]
  pub catalog: Option<Catalog>,
  /// Error code of the last refresh, when it failed (the cached catalog, if any, is still shown).
  #[serde(skip_serializing_if = "Option::is_none")]
  pub error: Option<String>,
  /// The official marketplace: always followed, so the UI offers no way to remove it.
  pub builtin: bool,
}

impl MarketView {
  /// The view of `source` with its catalog and the error of the last refresh.
  fn of(source: MarketSource, catalog: Option<Catalog>, error: Option<String>) -> Self {
    let builtin = source.id == OFFICIAL_ID;
    MarketView { id: source.id, repo: source.repo, catalog, error, builtin }
  }
}

fn marketplace_invalid(msg: impl Into<String>) -> StoreError {
  StoreError::new("marketplace_invalid", msg)
}

/// The official marketplace, always followed (see [`sources`]).
fn official() -> MarketSource {
  MarketSource { id: OFFICIAL_ID.into(), repo: OFFICIAL_REPO.into(), git_ref: None }
}

/// The marketplaces followed: the official one first, then those the user added.
///
/// The official marketplace cannot be removed: without it the catalog would be empty and the user
/// would have to know its repository to get it back. It is added here even when the file does not
/// list it, which also repairs a file written by an older build that allowed removing it. A missing
/// or damaged file means "only the official one" (a damaged file is logged); invalid entries are
/// skipped (the file is user data).
pub fn sources(data: &Path) -> Vec<MarketSource> {
  let path = layout::plugins_marketplaces_file(data);
  let file = match std::fs::read_to_string(&path) {
    Ok(text) => match serde_json::from_str::<SourcesFile>(&text) {
      Ok(f) => f,
      Err(e) => {
        log::warn!("{} is damaged, using the default marketplace: {e}", path.display());
        return vec![official()];
      }
    },
    Err(_) => return vec![official()],
  };
  let mut seen = HashSet::new();
  let mut list: Vec<MarketSource> = file
    .marketplaces
    .into_iter()
    .filter(|m| is_safe_id(&m.id) && download::parse_repo(&m.repo).is_ok())
    .filter(|m| m.git_ref.as_deref().is_none_or(download::valid_ref))
    .filter(|m| seen.insert(m.id.clone()))
    .collect();
  if !list.iter().any(|m| m.id == OFFICIAL_ID) {
    list.insert(0, official());
  }
  list
}

fn save_sources(data: &Path, list: &[MarketSource]) -> Result<()> {
  let file = SourcesFile { marketplaces: list.to_vec() };
  write_atomic(&layout::plugins_marketplaces_file(data), &serde_json::to_string_pretty(&file)?)
}

/// The cached catalog of marketplace `id`, if it was ever read and is still readable.
pub fn cached(data: &Path, id: &str) -> Option<Catalog> {
  if !is_safe_id(id) {
    return None;
  }
  let path = layout::plugins_market_cache_dir(data).join(format!("{id}.json"));
  serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn save_cache(data: &Path, catalog: &Catalog) -> Result<()> {
  let path = layout::plugins_market_cache_dir(data).join(format!("{}.json", catalog.id));
  write_atomic(&path, &serde_json::to_string(catalog)?)
}

/// The followed marketplaces with their cached catalogs. No network.
pub fn list(data: &Path) -> Vec<MarketView> {
  sources(data)
    .into_iter()
    .map(|s| {
      let catalog = cached(data, &s.id);
      MarketView::of(s, catalog, None)
    })
    .collect()
}

/// `s` cut to `max` characters (not bytes, so no UTF-8 boundary is split).
fn clip(s: &str, max: usize) -> String {
  s.trim().chars().take(max).collect()
}

/// A short text field of a JSON object, clipped; `None` when absent, empty or not a string.
fn short(obj: &Value, key: &str) -> Option<String> {
  obj.get(key).and_then(Value::as_str).map(|s| clip(s, MAX_SHORT)).filter(|s| !s.is_empty())
}

/// Turns an entry's `source` into what this app can fetch. `market_repo` and `commit` are the
/// marketplace's own repository and the commit its catalog was read at (for relative sources);
/// `plugin_root` is the catalog's `metadata.pluginRoot`, the base of bare relative names.
fn resolve_source(
  source: &Value,
  market_repo: &str,
  commit: &str,
  plugin_root: &str,
) -> EntrySource {
  let unsupported = |r: &str| EntrySource::Unsupported { reason: r.to_string() };
  match source {
    // "./plugins/x" (relative to the marketplace repository) or "x" (relative to pluginRoot).
    Value::String(rel) => {
      if rel.contains("://") {
        return unsupported("host");
      }
      let path = if rel.starts_with("./") || plugin_root.is_empty() {
        rel.clone()
      } else {
        format!("{}/{rel}", plugin_root.trim_end_matches('/'))
      };
      match download::clean_subdir(&path) {
        Ok(path) => EntrySource::Github {
          repo: market_repo.to_string(),
          commit: Some(commit.to_string()),
          git_ref: None,
          path,
        },
        Err(_) => unsupported("invalid"),
      }
    }
    Value::Object(obj) => {
      let kind = obj.get("source").and_then(Value::as_str).unwrap_or("");
      let repo = match kind {
        "url" | "git-subdir" => obj.get("url").and_then(Value::as_str).unwrap_or(""),
        "github" => obj.get("repo").and_then(Value::as_str).unwrap_or(""),
        "npm" | "pip" | "command" => return unsupported(kind),
        _ => return unsupported("invalid"),
      };
      let Ok((owner, name)) = download::parse_repo(repo) else {
        // A git URL on another host (GitLab, Bitbucket…): not supported yet.
        return unsupported(if repo.contains("://") { "host" } else { "invalid" });
      };
      let commit = obj.get("sha").and_then(Value::as_str).map(str::to_ascii_lowercase);
      let git_ref = obj.get("ref").and_then(Value::as_str).map(str::to_string);
      if commit.as_deref().is_some_and(|c| !download::is_full_sha(c))
        || git_ref.as_deref().is_some_and(|r| !download::valid_ref(r))
      {
        return unsupported("invalid");
      }
      let path = if kind == "git-subdir" {
        obj.get("path").and_then(Value::as_str).unwrap_or("")
      } else {
        ""
      };
      match download::clean_subdir(path) {
        Ok(path) => EntrySource::Github { repo: format!("{owner}/{name}"), commit, git_ref, path },
        Err(_) => unsupported("invalid"),
      }
    }
    _ => unsupported("invalid"),
  }
}

/// One catalog entry, or `None` when it has no name (nothing to show or install).
fn parse_entry(p: &Value, repo: &str, commit: &str, plugin_root: &str) -> Option<MarketPlugin> {
  let name = p.get("name").and_then(Value::as_str)?.trim().to_string();
  if name.is_empty() || name.len() > MAX_SHORT {
    return None;
  }
  // The entry name becomes the plugin id: it must follow the id rules here too.
  let valid_id = skill::is_valid_name(&name) && !is_builtin(&name) && name != PERSONAL_PLUGIN;
  let source = if valid_id {
    resolve_source(p.get("source").unwrap_or(&Value::Null), repo, commit, plugin_root)
  } else {
    EntrySource::Unsupported { reason: "name".into() }
  };
  let author = match p.get("author") {
    Some(Value::String(s)) => Some(clip(s, MAX_SHORT)),
    Some(obj @ Value::Object(_)) => short(obj, "name"),
    _ => None,
  };
  let homepage = short_url(p.get("homepage"));
  let tags = p
    .get("tags")
    .or_else(|| p.get("keywords"))
    .and_then(Value::as_array)
    .map(|a| a.iter().filter_map(Value::as_str).take(10).map(|t| clip(t, 40)).collect())
    .unwrap_or_default();
  Some(MarketPlugin {
    display_name: short(p, "displayName"),
    description: p
      .get("description")
      .and_then(Value::as_str)
      .map(|d| clip(d, MAX_DESCRIPTION))
      .unwrap_or_default(),
    category: short(p, "category"),
    author,
    homepage,
    version: short(p, "version"),
    tags,
    source,
    name,
  })
}

/// An `https` URL of reasonable length, or `None`: the UI only ever opens safe links.
fn short_url(v: Option<&Value>) -> Option<String> {
  let s = v?.as_str()?.trim();
  (s.starts_with("https://") && s.len() <= 500 && !s.chars().any(char::is_whitespace))
    .then(|| s.to_string())
}

/// Reads a `marketplace.json` read at `commit` of `repo`. Entries without a name are dropped;
/// a name met twice keeps its first entry. Errors: `marketplace_invalid`.
pub fn parse_catalog(id: &str, repo: &str, commit: &str, text: &str) -> Result<Catalog> {
  let v: Value = serde_json::from_str(text)
    .map_err(|e| marketplace_invalid(format!("marketplace.json is not valid JSON: {e}")))?;
  let plugins = v
    .get("plugins")
    .and_then(Value::as_array)
    .ok_or_else(|| marketplace_invalid("marketplace.json has no plugin list"))?;
  let plugin_root =
    v.get("metadata").and_then(|m| m.get("pluginRoot")).and_then(Value::as_str).unwrap_or("");
  let mut seen = HashSet::new();
  let entries = plugins
    .iter()
    .take(MAX_ENTRIES)
    .filter_map(|p| parse_entry(p, repo, commit, plugin_root))
    .filter(|p| seen.insert(p.name.clone()))
    .collect();
  let renames = v
    .get("renames")
    .and_then(Value::as_object)
    .map(|m| {
      m.iter()
        .take(MAX_ENTRIES)
        .map(|(k, v)| (clip(k, MAX_SHORT), v.as_str().map(|s| clip(s, MAX_SHORT))))
        .collect()
    })
    .unwrap_or_default();
  Ok(Catalog {
    id: id.to_string(),
    repo: repo.to_string(),
    commit: commit.to_string(),
    fetched_at: now_secs(),
    name: short(&v, "name").unwrap_or_else(|| id.to_string()),
    description: v
      .get("description")
      .or_else(|| v.get("metadata").and_then(|m| m.get("description")))
      .and_then(Value::as_str)
      .map(|d| clip(d, MAX_DESCRIPTION))
      .unwrap_or_default(),
    owner: v.get("owner").and_then(|o| short(o, "name")),
    plugins: entries,
    renames,
  })
}

/// Reads the current catalog of `source` from GitHub (without saving it). Errors:
/// `marketplace_invalid` (no `.claude-plugin/marketplace.json` at that commit, or damaged),
/// `source_invalid` (unknown repository or ref), `download_failed`, `download_too_large`.
async fn fetch_catalog(
  client: &reqwest::Client,
  ep: &Endpoints,
  source: &MarketSource,
) -> Result<Catalog> {
  let (owner, name) = download::parse_repo(&source.repo)?;
  let commit =
    download::resolve_ref(client, &ep.api, &owner, &name, source.git_ref.as_deref()).await?;
  let url = format!(
    "{}/{owner}/{name}/{commit}/.claude-plugin/marketplace.json",
    ep.raw.trim_end_matches('/')
  );
  let bytes = download::fetch_optional(client, &url, MAX_CATALOG_BYTES)
    .await?
    .ok_or_else(|| marketplace_invalid(format!("{owner}/{name} is not a plugin marketplace")))?;
  let text =
    String::from_utf8(bytes).map_err(|_| marketplace_invalid("marketplace.json is not text"))?;
  parse_catalog(&source.id, &format!("{owner}/{name}"), &commit, &text)
}

/// Reads again the catalog of every followed marketplace (or only `only`) and caches it.
///
/// A failure is reported per marketplace (`error`) with the previous catalog kept, so one
/// unreachable source does not empty the page. Side effects: writes `.marketplaces/<id>.json`.
pub async fn refresh(
  data: &Path,
  client: &reqwest::Client,
  ep: &Endpoints,
  only: Option<&str>,
) -> Vec<MarketView> {
  let mut out = Vec::new();
  for source in sources(data) {
    if only.is_some_and(|o| o != source.id) {
      let catalog = cached(data, &source.id);
      out.push(MarketView::of(source, catalog, None));
      continue;
    }
    let result = match fetch_catalog(client, ep, &source).await {
      Ok(catalog) => save_cache(data, &catalog).map(|_| catalog),
      Err(e) => Err(e),
    };
    out.push(match result {
      Ok(catalog) => MarketView::of(source, Some(catalog), None),
      Err(e) => {
        log::warn!("marketplace {} not refreshed: {} ({})", source.id, e.message, e.code);
        let catalog = cached(data, &source.id);
        MarketView::of(source, catalog, Some(e.code))
      }
    });
  }
  out
}

/// Starts following the marketplace at `repo` (`owner/name` or a GitHub link): reads its
/// catalog first, so a repository that is not a marketplace is refused before being saved.
///
/// The id is the marketplace's own `name` made into an id, or the repository name. Errors:
/// `marketplace_exists` (same repository or id already followed), those of [`fetch_catalog`].
/// Side effects: `marketplaces.json` and the catalog cache are written.
pub async fn add(
  data: &Path,
  client: &reqwest::Client,
  ep: &Endpoints,
  repo: &str,
) -> Result<MarketView> {
  let (owner, name) = download::parse_repo(repo)?;
  let full = format!("{owner}/{name}");
  let mut list = sources(data);
  if list.iter().any(|m| m.repo.eq_ignore_ascii_case(&full)) {
    return Err(StoreError::new("marketplace_exists", format!("{full} is already followed")));
  }
  let probe = MarketSource { id: String::new(), repo: full.clone(), git_ref: None };
  let mut catalog = fetch_catalog(client, ep, &probe).await?;
  let id = download::slug(&catalog.name)
    .or_else(|| download::slug(&name))
    .ok_or_else(|| marketplace_invalid("the marketplace has no usable name"))?;
  if list.iter().any(|m| m.id == id) {
    return Err(StoreError::new("marketplace_exists", format!("a marketplace named {id} exists")));
  }
  catalog.id = id.clone();
  save_cache(data, &catalog)?;
  let source = MarketSource { id, repo: full, git_ref: None };
  list.push(source.clone());
  save_sources(data, &list)?;
  Ok(MarketView::of(source, Some(catalog), None))
}

/// Stops following marketplace `id` and drops its cached catalog. Installed plugins stay. An
/// unknown id is not an error (a double click must not fail). Errors: `marketplace_builtin` for the
/// official marketplace, which is always followed (see [`sources`]).
pub fn remove(data: &Path, id: &str) -> Result<()> {
  if id == OFFICIAL_ID {
    return Err(StoreError::new(
      "marketplace_builtin",
      "the official marketplace is always followed",
    ));
  }
  let list = sources(data);
  let kept: Vec<MarketSource> = list.iter().filter(|m| m.id != id).cloned().collect();
  if kept.len() != list.len() {
    save_sources(data, &kept)?;
  }
  if is_safe_id(id) {
    let _ = std::fs::remove_file(layout::plugins_market_cache_dir(data).join(format!("{id}.json")));
  }
  Ok(())
}

/// Entry `name` of the cached catalog of `market`, following `renames` (an installed plugin may
/// carry an old name). Errors: `marketplace_not_found`, `plugin_not_found`.
pub fn entry(data: &Path, market: &str, name: &str) -> Result<(Catalog, MarketPlugin)> {
  let catalog = cached(data, market).ok_or_else(|| {
    StoreError::new("marketplace_not_found", format!("marketplace {market} has no catalog"))
  })?;
  let current = match catalog.renames.get(name) {
    Some(Some(new)) => new.clone(),
    _ => name.to_string(),
  };
  let found = catalog.plugins.iter().find(|p| p.name == current).cloned();
  match found {
    Some(p) => Ok((catalog, p)),
    None => Err(StoreError::new("plugin_not_found", format!("{name} is not in {market}"))),
  }
}

/// Downloads entry `name` of marketplace `market` and stages it: returns the import preview,
/// the plugin id being the entry name. A source pinned only to a branch is resolved to its
/// current commit first. Errors: `source_unsupported`, those of [`entry`], `download.rs` and the
/// import.
pub async fn inspect(
  data: &Path,
  client: &reqwest::Client,
  ep: &Endpoints,
  market: &str,
  name: &str,
) -> Result<Inspection> {
  let (_, plugin) = entry(data, market, name)?;
  let EntrySource::Github { repo, commit, git_ref, path } = plugin.source else {
    let EntrySource::Unsupported { reason } = plugin.source else { unreachable!() };
    return Err(StoreError::new(
      "source_unsupported",
      format!("{name} cannot be installed here ({reason})"),
    ));
  };
  let commit = match commit {
    Some(c) => c,
    None => {
      let (owner, repo_name) = download::parse_repo(&repo)?;
      download::resolve_ref(client, &ep.api, &owner, &repo_name, git_ref.as_deref()).await?
    }
  };
  let source = GithubSource::new(&repo, &commit, &path)?;
  download::inspect_github(
    data.to_path_buf(),
    client,
    &ep.codeload,
    source,
    Some(plugin.name),
    Some(market.to_string()),
  )
  .await
}

#[cfg(test)]
pub(super) mod tests {
  use std::io::Write;
  use std::sync::Arc;

  use tokio::io::{AsyncReadExt, AsyncWriteExt};
  use tokio::net::TcpListener;

  use super::super::config::tests::Fake;
  use super::super::manifest::tests::{Tmp, skill_md};
  use super::*;

  pub const SHA: &str = "1111111111111111111111111111111111111111";
  const EXT_SHA: &str = "2222222222222222222222222222222222222222";

  /// A tiny HTTP server answering every request from a `path → (status, body)` table (404
  /// otherwise), for as long as the test runs. Stands in for the three GitHub hosts at once.
  pub async fn serve_routes(routes: Vec<(String, u16, Vec<u8>)>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let routes = Arc::new(routes);
    tokio::spawn(async move {
      loop {
        let Ok((mut sock, _)) = listener.accept().await else { break };
        let routes = routes.clone();
        tokio::spawn(async move {
          let mut buf = vec![0u8; 8192];
          let n = sock.read(&mut buf).await.unwrap_or(0);
          let req = String::from_utf8_lossy(&buf[..n]).to_string();
          let path = req.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap_or("/");
          let (status, body) = routes
            .iter()
            .find(|(p, _, _)| p == path)
            .map(|(_, s, b)| (*s, b.clone()))
            .unwrap_or((404, b"not found".to_vec()));
          let head = format!(
            "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
          );
          let _ = sock.write_all(head.as_bytes()).await;
          let _ = sock.write_all(&body).await;
          let _ = sock.shutdown().await;
        });
      }
    });
    format!("http://{addr}")
  }

  /// Endpoints all pointing at the test server.
  pub fn local(base: &str) -> Endpoints {
    Endpoints { api: base.into(), raw: base.into(), codeload: base.into() }
  }

  /// Zip bytes of a repository archive: entries under the wrapper folder GitHub adds.
  fn repo_zip(sha: &str, entries: &[(&str, &str)]) -> Vec<u8> {
    let mut zw = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    for (name, content) in entries {
      zw.start_file(format!("repo-{sha}/{name}"), opts).unwrap();
      zw.write_all(content.as_bytes()).unwrap();
    }
    zw.finish().unwrap().into_inner()
  }

  /// A catalog with each kind of source the official marketplace uses, plus unsupported ones.
  fn catalog_json() -> String {
    format!(
      r#"{{
      "name": "acme-market", "description": "Acme plugins", "owner": {{"name": "Acme"}},
      "renames": {{"old-hello": "hello", "gone": null}},
      "plugins": [
        {{"name": "hello", "description": "Says hello", "author": {{"name": "Acme"}},
          "category": "productivity", "homepage": "https://acme.example/hello",
          "source": "./plugins/hello"}},
        {{"name": "remote", "description": "Elsewhere",
          "source": {{"source": "git-subdir", "url": "https://github.com/other/tools.git",
                      "path": "plugins/remote", "ref": "main", "sha": "{EXT_SHA}"}}}},
        {{"name": "branchy", "description": "Branch only",
          "source": {{"source": "url", "url": "https://github.com/other/branchy.git", "ref": "dev"}}}},
        {{"name": "runner", "description": "x",
          "source": {{"source": "command", "command": "xcrun something"}}}},
        {{"name": "gitlab", "description": "x",
          "source": {{"source": "url", "url": "https://gitlab.com/a/b.git"}}}},
        {{"name": "Bad Name", "description": "x", "source": "./plugins/bad"}},
        {{"name": "hello", "description": "duplicate", "source": "./plugins/dup"}},
        {{"description": "no name"}}
      ]}}"#
    )
  }

  /// Scenario: every source shape is resolved to a GitHub location or a reason it is not
  /// installable; duplicates and nameless entries are dropped; renames are kept.
  #[test]
  fn catalog_sources_are_resolved() {
    let c = parse_catalog("acme", "acme/market", SHA, &catalog_json()).unwrap();
    assert_eq!(c.name, "acme-market");
    assert_eq!(c.owner.as_deref(), Some("Acme"));
    let by = |n: &str| c.plugins.iter().find(|p| p.name == n).unwrap().source.clone();
    assert_eq!(
      by("hello"),
      EntrySource::Github {
        repo: "acme/market".into(),
        commit: Some(SHA.into()),
        git_ref: None,
        path: "plugins/hello".into()
      }
    );
    assert_eq!(
      by("remote"),
      EntrySource::Github {
        repo: "other/tools".into(),
        commit: Some(EXT_SHA.into()),
        git_ref: Some("main".into()),
        path: "plugins/remote".into()
      }
    );
    assert!(matches!(by("branchy"), EntrySource::Github { commit: None, .. }));
    assert_eq!(by("runner"), EntrySource::Unsupported { reason: "command".into() });
    assert_eq!(by("gitlab"), EntrySource::Unsupported { reason: "host".into() });
    assert_eq!(by("Bad Name"), EntrySource::Unsupported { reason: "name".into() });
    assert_eq!(c.plugins.len(), 6, "duplicate and nameless entries are dropped");
    assert_eq!(c.plugins[0].description, "Says hello", "the first of two same names wins");
    assert_eq!(c.renames.get("gone"), Some(&None));
  }

  /// Scenario: paths that would leave the marketplace repository are not installable.
  #[test]
  fn escaping_relative_sources_are_invalid() {
    let text =
      r#"{"plugins":[{"name":"x","source":"../../etc"},{"name":"y","source":"https://e.com/x"}]}"#;
    let c = parse_catalog("m", "a/b", SHA, text).unwrap();
    assert_eq!(c.plugins[0].source, EntrySource::Unsupported { reason: "invalid".into() });
    assert_eq!(c.plugins[1].source, EntrySource::Unsupported { reason: "host".into() });
    assert!(parse_catalog("m", "a/b", SHA, "{}").is_err());
  }

  /// Scenario: with no `marketplaces.json` the official marketplace is followed; removing it is
  /// remembered; adding one reads its catalog, and a repository without a catalog is refused.
  #[tokio::test]
  async fn sources_default_add_and_remove() {
    let data = Tmp::new("mkt-sources");
    assert_eq!(sources(&data.0), vec![official()]);
    assert_eq!(remove(&data.0, OFFICIAL_ID).unwrap_err().code, "marketplace_builtin");
    assert_eq!(sources(&data.0), vec![official()]);

    let base = serve_routes(vec![
      ("/repos/acme/market/commits/HEAD".into(), 200, SHA.into()),
      (format!("/acme/market/{SHA}/.claude-plugin/marketplace.json"), 200, catalog_json().into()),
      ("/repos/acme/empty/commits/HEAD".into(), 200, SHA.into()),
    ])
    .await;
    let client = reqwest::Client::new();
    let view =
      add(&data.0, &client, &local(&base), "https://github.com/acme/market").await.unwrap();
    assert_eq!(view.id, "acme-market");
    let views = list(&data.0);
    assert!(views[0].builtin && !views[1].builtin);
    assert_eq!(views[1].catalog.as_ref().unwrap().commit, SHA);
    let again = add(&data.0, &client, &local(&base), "acme/market").await.unwrap_err();
    assert_eq!(again.code, "marketplace_exists");
    let empty = add(&data.0, &client, &local(&base), "acme/empty").await.unwrap_err();
    assert_eq!(empty.code, "marketplace_invalid");
    assert_eq!(sources(&data.0).len(), 2);

    // A file without the official marketplace (written by an older build) gets it back first.
    std::fs::write(
      layout::plugins_marketplaces_file(&data.0),
      r#"{"marketplaces":[{"id":"acme-market","repo":"acme/market"}]}"#,
    )
    .unwrap();
    let ids: Vec<String> = sources(&data.0).into_iter().map(|m| m.id).collect();
    assert_eq!(ids, [OFFICIAL_ID, "acme-market"]);
    remove(&data.0, "acme-market").unwrap();
    assert_eq!(sources(&data.0), vec![official()]);
  }

  /// Scenario: a refresh that fails keeps the previous catalog and reports the error code.
  #[tokio::test]
  async fn failed_refresh_keeps_the_cache() {
    let data = Tmp::new("mkt-refresh");
    let base = serve_routes(vec![
      ("/repos/anthropics/claude-plugins-official/commits/HEAD".into(), 200, SHA.into()),
      (
        format!("/anthropics/claude-plugins-official/{SHA}/.claude-plugin/marketplace.json"),
        200,
        catalog_json().into(),
      ),
    ])
    .await;
    let client = reqwest::Client::new();
    let views = refresh(&data.0, &client, &local(&base), None).await;
    assert_eq!(views[0].catalog.as_ref().unwrap().plugins.len(), 6);
    let down = serve_routes(vec![]).await;
    let views = refresh(&data.0, &client, &local(&down), None).await;
    assert_eq!(views[0].error.as_deref(), Some("source_invalid"));
    assert!(views[0].catalog.is_some(), "the last good catalog is still shown");
  }

  /// Scenario: installing a catalog entry downloads the marketplace repository at the catalog's
  /// commit, uses the entry name as id, follows renames and records the source on install.
  #[tokio::test]
  async fn entry_installs_with_its_source() {
    let data = Tmp::new("mkt-install");
    let zip = repo_zip(
      SHA,
      &[
        ("plugins/hello/.claude-plugin/plugin.json", r#"{"name":"Hello World","version":"2.0.0"}"#),
        ("plugins/hello/skills/hi/SKILL.md", &skill_md("hi")),
      ],
    );
    let base = serve_routes(vec![
      ("/repos/anthropics/claude-plugins-official/commits/HEAD".into(), 200, SHA.into()),
      (
        format!("/anthropics/claude-plugins-official/{SHA}/.claude-plugin/marketplace.json"),
        200,
        catalog_json().into(),
      ),
      (format!("/anthropics/claude-plugins-official/zip/{SHA}"), 200, zip),
    ])
    .await;
    let client = reqwest::Client::new();
    let ep = local(&base);
    refresh(&data.0, &client, &ep, None).await;
    let found = inspect(&data.0, &client, &ep, OFFICIAL_ID, "old-hello").await.unwrap();
    assert_eq!(found.plugin.id, "hello");
    let keys = Fake::default();
    super::super::import::install(&data.0, &found.staging_id, vec![], &keys, &keys).unwrap();
    let installed = super::super::store::get(&data.0, "hello").unwrap();
    let source = installed.source.unwrap();
    assert_eq!(source.marketplace.as_deref(), Some(OFFICIAL_ID));
    assert_eq!((source.repo.as_str(), source.commit.as_str()), (OFFICIAL_REPO, SHA));
    assert_eq!(source.path, "plugins/hello");

    let err = inspect(&data.0, &client, &ep, OFFICIAL_ID, "runner").await.unwrap_err();
    assert_eq!(err.code, "source_unsupported");
    let err = inspect(&data.0, &client, &ep, "nope", "hello").await.unwrap_err();
    assert_eq!(err.code, "marketplace_not_found");
  }

  /// Scenario (manual, needs the network): the official catalog is read, every entry is
  /// classified, one entry of each source shape installs, and icons are found. Run with
  /// `cargo test --lib plugins::marketplace::tests::live_official -- --ignored --nocapture`.
  #[tokio::test]
  #[ignore = "contacts github.com and plugin sites"]
  async fn live_official() {
    let data = Tmp::new("mkt-live");
    let client = download::client().unwrap();
    let ep = Endpoints::github();
    let views = refresh(&data.0, &client, &ep, None).await;
    let catalog = views[0].catalog.clone().expect("official catalog");
    let mut reasons = BTreeMap::<String, usize>::new();
    for p in &catalog.plugins {
      let key = match &p.source {
        EntrySource::Github { commit: Some(_), .. } => "github".to_string(),
        EntrySource::Github { commit: None, .. } => "github-ref".to_string(),
        EntrySource::Unsupported { reason } => reason.clone(),
      };
      *reasons.entry(key).or_default() += 1;
    }
    println!(
      "{} @ {}: {} entries {reasons:?}",
      catalog.repo,
      catalog.commit,
      catalog.plugins.len()
    );
    for name in ["linear", "notion", "stripe"] {
      let found = inspect(&data.0, &client, &ep, OFFICIAL_ID, name).await.unwrap();
      println!(
        "{name}: skills={} servers={}",
        found.plugin.skills.len(),
        found.plugin.mcp_servers.len()
      );
    }
    let names: Vec<String> = catalog.plugins.iter().take(40).map(|p| p.name.clone()).collect();
    let icons = super::super::icons::for_entries(
      &data.0,
      &super::super::icons::client().unwrap(),
      &catalog,
      &names,
    )
    .await;
    println!(
      "icons for {} of the first {}: {:?}",
      icons.len(),
      names.len(),
      icons.keys().collect::<Vec<_>>()
    );
  }

  /// Compatibility audit (manual, downloads the whole official catalog, several GB): every
  /// installable entry goes through the real download and import, and what AION would see
  /// (skills, servers and their problems, ignored parts, errors) is written as JSON to the file
  /// named by `AION_AUDIT_OUT`. Used to plan which plugins need work
  /// (`docs/analisi-compatibilita-plugin.md`). Run with
  /// `AION_AUDIT_OUT=audit.json cargo test --lib plugins::marketplace::tests::live_audit -- --ignored`.
  #[tokio::test(flavor = "multi_thread")]
  #[ignore = "downloads the whole official catalog"]
  async fn live_audit() {
    use futures_util::StreamExt;
    let out = std::env::var("AION_AUDIT_OUT").expect("AION_AUDIT_OUT");
    let data = Tmp::new("mkt-audit");
    let client = download::client().unwrap();
    let ep = Endpoints::github();
    let catalog = refresh(&data.0, &client, &ep, None).await[0].catalog.clone().unwrap();
    let names: Vec<String> = catalog.plugins.iter().map(|p| p.name.clone()).collect();
    let results: Vec<serde_json::Value> = futures_util::stream::iter(names)
      .map(|name| {
        let (data, client, ep) = (&data, &client, &ep);
        async move {
          match inspect(&data.0, client, ep, OFFICIAL_ID, &name).await {
            Ok(found) => {
              let _ = super::super::import::discard(&data.0, &found.staging_id);
              serde_json::json!({"name": name, "plugin": found.plugin, "warnings": found.warnings})
            }
            Err(e) => serde_json::json!({"name": name, "error": e.code, "message": e.message}),
          }
        }
      })
      .buffer_unordered(4)
      .collect()
      .await;
    std::fs::write(out, serde_json::to_string_pretty(&results).unwrap()).unwrap();
  }
}
