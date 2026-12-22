//! Download of a plugin from GitHub at an exact commit, handed to the regular two-step import.
//!
//! Role: first piece of the plugin marketplace (`docs/piano-marketplace-plugin.md`, phase 1). A
//! marketplace entry names a GitHub repository, a commit and optionally a folder; this module
//! fetches `https://codeload.github.com/<owner>/<repo>/zip/<commit>`, unpacks only that folder
//! (`import::extract_repo_subdir`) and passes it to [`import::inspect`], so the user gets the same
//! preview, warnings and agent choice as for a zip picked by hand. Nothing downloaded runs or
//! reaches an agent before the user confirms.
//!
//! Why an exact commit (a 40-hex SHA) and never a branch: what is installed is exactly what the
//! preview showed (or what AION reviewed); if the author changes the plugin later, it does not
//! change silently on this computer, it becomes an update to accept. A branch or tag is turned
//! into a commit first ([`resolve_ref`], one call to the GitHub API).
//!
//! Defenses on top of those of the import: owner, repository, commit and folder are validated
//! before they reach a URL or a path; the download stops at [`MAX_ARCHIVE_BYTES`] whatever the
//! server announces; the archive lives in a temporary staging folder removed on every path.
//!
//! Errors (stable codes, translated by the UI): `source_invalid`, `download_failed`,
//! `download_too_large`, plus those of the import.
//! Used by: `mod.rs` (`plugin_github_inspect`, `plugin_link_inspect`), `marketplace.rs`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

use super::store::PluginSource;
use super::{Inspection, import, manifest, skill};
use crate::layout;
use crate::store::{Result, StoreError};

/// Where GitHub serves a commit as a zip. Not the REST API, so not subject to its 60 requests per
/// hour limit for clients without a token.
pub const GITHUB_ARCHIVE_BASE: &str = "https://codeload.github.com";

/// The GitHub REST API: only used to turn a branch or tag into a commit. Without a token it allows
/// 60 requests per hour per IP, which is why downloads and catalogs never go through it.
pub const GITHUB_API_BASE: &str = "https://api.github.com";

/// Where GitHub serves one file of a repository at a commit (the marketplace catalogs).
pub const GITHUB_RAW_BASE: &str = "https://raw.githubusercontent.com";

/// The three GitHub hosts this module talks to; tests point them at a local server.
#[derive(Debug, Clone)]
pub struct Endpoints {
  pub api: String,
  pub raw: String,
  pub codeload: String,
}

impl Endpoints {
  /// The real GitHub.
  pub fn github() -> Self {
    Self {
      api: GITHUB_API_BASE.into(),
      raw: GITHUB_RAW_BASE.into(),
      codeload: GITHUB_ARCHIVE_BASE.into(),
    }
  }
}

/// Largest repository archive accepted (200 MB). The plugin itself is bounded by the import
/// (`import::MAX_BYTES`); this bound only protects the disk and the network from a huge repository
/// that holds a small plugin in one of its folders.
pub const MAX_ARCHIVE_BYTES: u64 = 200 * 1024 * 1024;

/// A plugin on GitHub at an exact commit, validated. Build it with [`GithubSource::new`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GithubSource {
  owner: String,
  repo: String,
  /// Full commit SHA, lowercase.
  commit: String,
  /// Folder of the plugin inside the repository, `/`-separated, empty for the root.
  subdir: String,
}

fn source_invalid(msg: impl Into<String>) -> StoreError {
  StoreError::new("source_invalid", msg)
}

fn download_failed(msg: impl Into<String>) -> StoreError {
  StoreError::new("download_failed", msg)
}

impl GithubSource {
  /// Checks every part before it is used in a URL or a path.
  ///
  /// `repo` accepts `owner/name`, `https://github.com/owner/name` or the same with `.git`, as
  /// marketplaces write it. `commit` must be a full 40-hex SHA (a branch name is refused: see the
  /// module doc). `subdir` may start with `./` and end with `/`; it must not contain `..`, empty
  /// segments, backslashes or drive letters. Errors: `source_invalid`.
  pub fn new(repo: &str, commit: &str, subdir: &str) -> Result<Self> {
    let (owner, name) = parse_repo(repo)?;
    let commit = commit.trim().to_ascii_lowercase();
    if !is_full_sha(&commit) {
      return Err(source_invalid(format!("{commit:?} is not a full commit SHA")));
    }
    Ok(Self { owner, repo: name, commit, subdir: clean_subdir(subdir)? })
  }

  /// What the registry keeps about this download (`installed.json`, shown by the UI).
  pub fn record(&self, marketplace: Option<String>) -> PluginSource {
    PluginSource {
      marketplace,
      repo: format!("{}/{}", self.owner, self.repo),
      commit: self.commit.clone(),
      path: self.subdir.clone(),
    }
  }

  /// URL of the zip of this commit under `base` ([`GITHUB_ARCHIVE_BASE`], or a test server).
  fn archive_url(&self, base: &str) -> String {
    format!("{}/{}/{}/zip/{}", base.trim_end_matches('/'), self.owner, self.repo, self.commit)
  }

  /// Name of the folder handed to the import: the last segment of `subdir`, or the repository
  /// name. The import turns it into the plugin id when the plugin has no `name` in its manifest.
  fn folder_name(&self) -> &str {
    self.subdir.rsplit('/').next().filter(|s| !s.is_empty()).unwrap_or(&self.repo)
  }
}

/// `owner/name`, `https://github.com/owner/name` or the same with `.git` → `(owner, name)`.
/// Errors: `source_invalid` for anything else (other hosts, extra path segments, bad characters).
pub fn parse_repo(repo: &str) -> Result<(String, String)> {
  let trimmed = repo.trim().trim_end_matches('/');
  let path = trimmed
    .strip_prefix("https://github.com/")
    .or_else(|| trimmed.strip_prefix("http://github.com/"))
    .unwrap_or(trimmed);
  let path = path.strip_suffix(".git").unwrap_or(path);
  match path.split_once('/') {
    Some((owner, name)) if valid_owner(owner) && valid_repo(name) => {
      Ok((owner.to_string(), name.to_string()))
    }
    _ => Err(source_invalid(format!("{repo:?} is not a GitHub repository"))),
  }
}

/// A full commit SHA: 40 hexadecimal characters.
pub fn is_full_sha(s: &str) -> bool {
  s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A branch or tag name safe to put in an API path: the characters git allows in practice, no
/// `..`, at most 200 characters.
pub fn valid_ref(s: &str) -> bool {
  !s.is_empty()
    && s.len() <= 200
    && !s.contains("..")
    && !s.starts_with('/')
    && !s.ends_with('/')
    && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/'))
}

/// Turns `git_ref` (a branch or tag; `None` = the default branch) of `owner/name` into its commit.
///
/// One call to the GitHub API (`GET /repos/<o>/<r>/commits/<ref>` answering only the SHA). Errors:
/// `source_invalid` (the ref or repository does not exist, or is private: GitHub answers 404/422),
/// `download_failed` (network, rate limit of 60 calls per hour reached: HTTP 403/429).
pub async fn resolve_ref(
  client: &reqwest::Client,
  api: &str,
  owner: &str,
  repo: &str,
  git_ref: Option<&str>,
) -> Result<String> {
  let git_ref = git_ref.unwrap_or("HEAD");
  if !valid_ref(git_ref) {
    return Err(source_invalid(format!("invalid branch or tag {git_ref:?}")));
  }
  let url = format!("{}/repos/{owner}/{repo}/commits/{git_ref}", api.trim_end_matches('/'));
  let resp = client
    .get(&url)
    .header(reqwest::header::ACCEPT, "application/vnd.github.sha")
    .send()
    .await
    .map_err(|e| download_failed(describe(&e)))?;
  let status = resp.status();
  if status == reqwest::StatusCode::NOT_FOUND || status == reqwest::StatusCode::UNPROCESSABLE_ENTITY
  {
    return Err(source_invalid(format!("{owner}/{repo} has no branch or tag {git_ref:?}")));
  }
  if !status.is_success() {
    return Err(download_failed(format!("GitHub answered HTTP {status} for {url}")));
  }
  let text = resp.text().await.map_err(|e| download_failed(describe(&e)))?;
  let sha = text.trim().to_ascii_lowercase();
  if is_full_sha(&sha) {
    Ok(sha)
  } else {
    Err(download_failed("GitHub did not answer with a commit"))
  }
}

/// Fetches a small file into memory, stopping at `max` bytes; `None` for a file that does not
/// exist (HTTP 404), so the callers tell "not a marketplace" or "no icon there" apart from a
/// network failure. Errors: `download_failed` (network, other HTTP status), `download_too_large`.
pub async fn fetch_optional(
  client: &reqwest::Client,
  url: &str,
  max: usize,
) -> Result<Option<Vec<u8>>> {
  let resp = client.get(url).send().await.map_err(|e| download_failed(describe(&e)))?;
  let status = resp.status();
  if status == reqwest::StatusCode::NOT_FOUND {
    return Ok(None);
  }
  if !status.is_success() {
    return Err(download_failed(format!("HTTP {status} for {url}")));
  }
  if resp.content_length().is_some_and(|n| n > max as u64) {
    return Err(StoreError::new("download_too_large", format!("{url} is too big")));
  }
  let mut out = Vec::new();
  let mut stream = resp.bytes_stream();
  while let Some(chunk) = stream.next().await {
    let chunk = chunk.map_err(|e| download_failed(describe(&e)))?;
    if out.len() + chunk.len() > max {
      return Err(StoreError::new("download_too_large", format!("{url} is too big")));
    }
    out.extend_from_slice(&chunk);
  }
  Ok(Some(out))
}

/// A display name turned into a plugin id: `"Notion"` → `notion`, `"My Tools!"` → `my-tools`.
/// `None` when nothing usable is left. Used for pasted links, where no marketplace gives the id.
pub fn slug(name: &str) -> Option<String> {
  let mut out = String::new();
  for c in name.trim().chars() {
    if c.is_ascii_alphanumeric() {
      out.push(c.to_ascii_lowercase());
    } else if !out.ends_with('-') && !out.is_empty() {
      out.push('-');
    }
  }
  let out = out.trim_end_matches('-').chars().take(64).collect::<String>();
  let out = out.trim_end_matches('-').to_string();
  skill::is_valid_name(&out).then_some(out)
}

/// GitHub user or organization: letters, digits and single hyphens, at most 39 characters.
fn valid_owner(s: &str) -> bool {
  !s.is_empty()
    && s.len() <= 39
    && !s.starts_with('-')
    && !s.ends_with('-')
    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// GitHub repository name: letters, digits, `.`, `_`, `-`, at most 100 characters, not `.`/`..`.
fn valid_repo(s: &str) -> bool {
  !s.is_empty()
    && s.len() <= 100
    && s != "."
    && s != ".."
    && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Normalizes a folder inside the repository: `./plugins/foo/` becomes `plugins/foo`. Refuses
/// anything that could leave the repository or be read differently on Windows.
pub fn clean_subdir(raw: &str) -> Result<String> {
  let s = raw.trim();
  let s = s.strip_prefix("./").unwrap_or(s).trim_end_matches('/');
  if s.is_empty() || s == "." {
    return Ok(String::new());
  }
  if s.len() > 512 {
    return Err(source_invalid("the plugin folder path is too long"));
  }
  let ok = s.split('/').all(|seg| {
    !seg.is_empty()
      && seg != "."
      && seg != ".."
      && !seg.contains(['\\', ':'])
      && !seg.chars().any(char::is_control)
  });
  if ok { Ok(s.to_string()) } else { Err(source_invalid(format!("unsafe plugin folder {raw:?}"))) }
}

/// The HTTP client of the downloads: system proxy and certificate store (corporate networks), a
/// stalled connection does not hang forever.
pub fn client() -> Result<reqwest::Client> {
  reqwest::Client::builder()
    .user_agent(concat!("AION-Desktop/", env!("CARGO_PKG_VERSION")))
    .connect_timeout(Duration::from_secs(30))
    .read_timeout(Duration::from_secs(60))
    .build()
    .map_err(|e| download_failed(format!("cannot create the HTTP client: {e}")))
}

/// Streams `url` into `dest`, stopping at [`MAX_ARCHIVE_BYTES`].
///
/// The announced `Content-Length` is checked first (cheap refusal), then the bytes really
/// received (a server may announce nothing or lie). Errors: `download_failed` (network, status,
/// disk), `download_too_large`.
async fn fetch_archive(client: &reqwest::Client, url: &str, dest: &Path) -> Result<()> {
  let resp = client.get(url).send().await.map_err(|e| download_failed(describe(&e)))?;
  let status = resp.status();
  if !status.is_success() {
    // 404 is the common case: a commit that no longer exists, or a private repository.
    return Err(download_failed(format!("GitHub answered HTTP {status} for {url}")));
  }
  if resp.content_length().is_some_and(|n| n > MAX_ARCHIVE_BYTES) {
    return Err(StoreError::new("download_too_large", "the repository archive is too big"));
  }
  let mut file = tokio::fs::File::create(dest)
    .await
    .map_err(|e| download_failed(format!("cannot write the archive: {e}")))?;
  let mut received: u64 = 0;
  let mut stream = resp.bytes_stream();
  while let Some(chunk) = stream.next().await {
    let chunk = chunk.map_err(|e| download_failed(describe(&e)))?;
    received += chunk.len() as u64;
    if received > MAX_ARCHIVE_BYTES {
      return Err(StoreError::new("download_too_large", "the repository archive is too big"));
    }
    file
      .write_all(&chunk)
      .await
      .map_err(|e| download_failed(format!("cannot write the archive: {e}")))?;
  }
  file.flush().await.map_err(|e| download_failed(format!("cannot write the archive: {e}")))?;
  Ok(())
}

/// A reqwest error with its causes (proxy, DNS, TLS…), which are the useful part.
fn describe(e: &reqwest::Error) -> String {
  let mut msg = e.to_string();
  let mut src = std::error::Error::source(e);
  while let Some(cause) = src {
    msg.push_str(": ");
    msg.push_str(&cause.to_string());
    src = cause.source();
  }
  msg
}

/// Downloads `source` and stages it like a picked folder: returns the import preview.
///
/// `id` is the plugin id to use (the marketplace entry name); `None` takes the manifest's `name`
/// made into an id (`"Notion"` → `notion`, see [`slug`]), or the folder name. `marketplace` is
/// recorded with the source in the registry on install. `base` is [`GITHUB_ARCHIVE_BASE`] (a test
/// server in tests). Side effects: a temporary folder `plugins/.staging/dl-<uuid>/` holds the
/// archive and the unpacked plugin while this runs and is removed before returning, whatever
/// happens; on success the import leaves its own staging folder, as for any import. Errors: those
/// of [`fetch_archive`], `import::extract_repo_subdir` and [`import::inspect`].
pub async fn inspect_github(
  data: PathBuf,
  client: &reqwest::Client,
  base: &str,
  source: GithubSource,
  id: Option<String>,
  marketplace: Option<String>,
) -> Result<Inspection> {
  let tmp = layout::plugins_staging_dir(&data, &format!("dl-{}", uuid::Uuid::new_v4().simple()))?;
  tokio::fs::create_dir_all(&tmp).await?;
  let result = async {
    let archive = tmp.join("archive.zip");
    fetch_archive(client, &source.archive_url(base), &archive).await?;
    // Unpacking and hashing are blocking file work: off the async runtime.
    let tmp_for_blocking = tmp.clone();
    tokio::task::spawn_blocking(move || {
      let folder = tmp_for_blocking.join("content").join(source.folder_name());
      import::extract_repo_subdir(&archive, &folder, &source.subdir)?;
      // Without a marketplace name, a display name in the manifest (`"Notion"`) becomes the id
      // instead of being refused: the user pasted a link and cannot rename the plugin.
      let id = id.or_else(|| manifest::load(&folder).ok()?.name.as_deref().and_then(slug));
      import::inspect_as(&data, &folder, id.as_deref(), Some(source.record(marketplace)))
    })
    .await
    .map_err(|e| StoreError::new("internal", e.to_string()))?
  }
  .await;
  let _ = tokio::fs::remove_dir_all(&tmp).await;
  result
}

/// A GitHub link as the user pastes it, split into repository and what follows `/tree/`.
#[derive(Debug, PartialEq, Eq)]
struct Link {
  owner: String,
  repo: String,
  /// Segments after `/tree/`: a branch, tag or commit followed by the plugin's folder. Which
  /// segments are the ref is only known by asking GitHub (a branch may contain `/`).
  tree: Vec<String>,
}

/// Reads `owner/repo`, `https://github.com/owner/repo[.git]` or
/// `https://github.com/owner/repo/tree/<ref>/<folder>`. Query and fragment are ignored.
/// Errors: `source_invalid`.
fn parse_link(text: &str) -> Result<Link> {
  let t = text.trim();
  let t = t.split(['?', '#']).next().unwrap_or_default().trim_end_matches('/');
  let rest = t
    .strip_prefix("https://")
    .or_else(|| t.strip_prefix("http://"))
    .map(|r| r.strip_prefix("www.").unwrap_or(r))
    .map(|r| r.strip_prefix("github.com/").ok_or(()))
    .unwrap_or(Ok(t))
    .map_err(|_| source_invalid(format!("{text:?} is not a GitHub link")))?;
  let mut parts = rest.split('/');
  let owner = parts.next().unwrap_or_default();
  let repo = parts.next().unwrap_or_default();
  let (owner, repo) = parse_repo(&format!("{owner}/{repo}"))?;
  let tree: Vec<String> = match parts.next() {
    None => Vec::new(),
    Some("tree") => parts.map(str::to_string).collect(),
    Some(_) => return Err(source_invalid(format!("{text:?} is not a repository or folder link"))),
  };
  Ok(Link { owner, repo, tree })
}

/// Turns a pasted link into an exact source: the ref (if any) is resolved to a commit with the
/// GitHub API, trying the shortest ref first (`tree/main/plugins/x` → ref `main`, folder
/// `plugins/x`), then longer ones for branch names with `/`. Errors: `source_invalid` (bad link,
/// unknown repository or ref), `download_failed`.
pub async fn resolve_link(client: &reqwest::Client, api: &str, text: &str) -> Result<GithubSource> {
  let link = parse_link(text)?;
  let repo = format!("{}/{}", link.owner, link.repo);
  if link.tree.is_empty() {
    let commit = resolve_ref(client, api, &link.owner, &link.repo, None).await?;
    return GithubSource::new(&repo, &commit, "");
  }
  // At most 4 tries: enough for `feature/team/x`, bounded so a long folder path costs little of
  // the 60 API calls per hour.
  let mut last = None;
  for k in 1..=link.tree.len().min(4) {
    let git_ref = link.tree[..k].join("/");
    let folder = link.tree[k..].join("/");
    if is_full_sha(&git_ref) {
      return GithubSource::new(&repo, &git_ref, &folder);
    }
    match resolve_ref(client, api, &link.owner, &link.repo, Some(&git_ref)).await {
      Ok(commit) => return GithubSource::new(&repo, &commit, &folder),
      Err(e) if e.code == "source_invalid" => last = Some(e),
      Err(e) => return Err(e),
    }
  }
  Err(last.unwrap_or_else(|| source_invalid("no branch or tag in the link")))
}

#[cfg(test)]
mod tests {
  use std::io::Write;

  use tokio::io::{AsyncReadExt, AsyncWriteExt};
  use tokio::net::TcpListener;

  use super::super::manifest::tests::{Tmp, skill_md};
  use super::*;

  const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

  /// Zip bytes from `(name, content)`, like GitHub's: every entry under one wrapper folder.
  fn repo_zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut zw = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    for (name, content) in entries {
      zw.start_file(format!("repo-{SHA}/{name}"), opts).unwrap();
      zw.write_all(content.as_bytes()).unwrap();
    }
    zw.finish().unwrap().into_inner()
  }

  /// Serves `body` with `status` to one request and returns the base URL; the request line is
  /// sent back through the returned receiver so a test can check the path asked for.
  async fn serve(
    status: &'static str,
    body: Vec<u8>,
  ) -> (String, tokio::sync::oneshot::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
      let (mut sock, _) = listener.accept().await.unwrap();
      let mut buf = vec![0u8; 4096];
      let n = sock.read(&mut buf).await.unwrap();
      let line = String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or_default().to_string();
      let _ = tx.send(line);
      let head =
        format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
      sock.write_all(head.as_bytes()).await.unwrap();
      sock.write_all(&body).await.unwrap();
      let _ = sock.shutdown().await;
    });
    (format!("http://{addr}"), rx)
  }

  /// Scenario: the accepted ways of naming a repository, and the folder normalization.
  #[test]
  fn source_parses_marketplace_forms() {
    let a = GithubSource::new("https://github.com/acme/tools.git", SHA, "./plugins/foo/").unwrap();
    assert_eq!(
      (a.owner.as_str(), a.repo.as_str(), a.subdir.as_str()),
      ("acme", "tools", "plugins/foo")
    );
    assert_eq!(a.folder_name(), "foo");
    let b = GithubSource::new("acme/tools", &SHA.to_uppercase(), "").unwrap();
    assert_eq!(b.commit, SHA, "the commit is normalized to lowercase");
    assert_eq!(b.folder_name(), "tools", "a root plugin is named after the repository");
  }

  /// Scenario: anything that could escape a URL segment or the repository folder is refused.
  #[test]
  fn source_refuses_unsafe_values() {
    for (repo, commit, sub) in [
      ("https://gitlab.com/a/b", SHA, ""), // not GitHub: parsed as owner "https:"
      ("acme", SHA, ""),                   // no repository
      ("acme/../x", SHA, ""),              // path in the name
      ("acme/tools", "main", ""),          // a branch, not a commit
      ("acme/tools", &SHA[..39], ""),      // short SHA
      ("acme/tools", SHA, "../etc"),       // leaves the repository
      ("acme/tools", SHA, "a//b"),         // empty segment
      ("acme/tools", SHA, "a\\b"),         // Windows separator
      ("acme/tools", SHA, "C:/x"),         // drive letter
    ] {
      let err = GithubSource::new(repo, commit, sub).unwrap_err();
      assert_eq!(err.code, "source_invalid", "{repo} {commit} {sub}");
    }
  }

  /// Scenario: a plugin in a folder of a larger repository is downloaded at the exact commit,
  /// only that folder is staged, and the preview describes it.
  #[tokio::test]
  async fn downloads_and_stages_the_plugin_folder() {
    let data = Tmp::new("dl-ok");
    let zip = repo_zip(&[
      ("README.md", "the repository"),
      ("plugins/foo/.claude-plugin/plugin.json", r#"{"name":"foo","version":"1.2.0"}"#),
      ("plugins/foo/skills/hello/SKILL.md", &skill_md("hello")),
      ("plugins/other/skills/x/SKILL.md", &skill_md("x")),
    ]);
    let (base, request) = serve("200 OK", zip).await;
    let source = GithubSource::new("acme/tools", SHA, "plugins/foo").unwrap();
    let found = inspect_github(data.0.clone(), &reqwest::Client::new(), &base, source, None, None)
      .await
      .unwrap();
    assert_eq!(request.await.unwrap(), format!("GET /acme/tools/zip/{SHA} HTTP/1.1"));
    assert_eq!(found.plugin.id, "foo");
    assert_eq!(found.plugin.skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["hello"]);
    // Only the import's own staging folder is left: the download folder is gone.
    let left: Vec<_> = std::fs::read_dir(layout::plugins_staging_root(&data.0))
      .unwrap()
      .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
      .collect();
    assert_eq!(left, std::slice::from_ref(&found.staging_id));
  }

  /// Scenario: a manifest with a display name (`"Notion"`) gets an id made from it when nothing
  /// else names the plugin (a pasted link), and the marketplace entry name wins when given.
  #[tokio::test]
  async fn display_name_or_marketplace_name_is_the_id() {
    let zip = || {
      repo_zip(&[
        (".claude-plugin/plugin.json", r#"{"name":"Notion"}"#),
        (".mcp.json", r#"{"notion":{"type":"http","url":"https://mcp.notion.com/mcp"}}"#),
      ])
    };
    let data = Tmp::new("dl-id");
    let client = reqwest::Client::new();
    let (base, _) = serve("200 OK", zip()).await;
    let source = GithubSource::new("acme/notion", SHA, "").unwrap();
    let found = inspect_github(data.0.clone(), &client, &base, source, None, None).await.unwrap();
    assert_eq!(found.plugin.id, "notion");
    let (base, _) = serve("200 OK", zip()).await;
    let source = GithubSource::new("acme/notion", SHA, "").unwrap();
    let found =
      inspect_github(data.0.clone(), &client, &base, source, Some("notion-mkt".into()), None)
        .await
        .unwrap();
    assert_eq!(found.plugin.id, "notion-mkt");
  }

  /// Scenario: the link forms users paste, and the ones refused.
  #[test]
  fn links_are_parsed() {
    let l = parse_link("https://github.com/acme/tools/tree/main/plugins/foo/?tab=x").unwrap();
    assert_eq!((l.owner.as_str(), l.repo.as_str()), ("acme", "tools"));
    assert_eq!(l.tree, ["main", "plugins", "foo"]);
    assert!(parse_link("acme/tools").unwrap().tree.is_empty());
    assert!(parse_link("https://www.github.com/acme/tools.git").unwrap().tree.is_empty());
    for bad in ["https://gitlab.com/a/b", "https://github.com/acme/tools/blob/main/x", "acme"] {
      assert_eq!(parse_link(bad).unwrap_err().code, "source_invalid", "{bad}");
    }
  }

  /// Scenario: a folder link on a branch with `/` in its name: the shortest ref GitHub knows
  /// wins, the rest is the folder; a repository link uses the default branch.
  #[tokio::test]
  async fn links_resolve_to_a_commit() {
    let base = super::super::marketplace::tests::serve_routes(vec![
      ("/repos/acme/tools/commits/feature/x".into(), 200, SHA.into()),
      ("/repos/acme/tools/commits/HEAD".into(), 200, SHA.to_uppercase().into()),
    ])
    .await;
    let client = reqwest::Client::new();
    let s = resolve_link(&client, &base, "https://github.com/acme/tools/tree/feature/x/plug")
      .await
      .unwrap();
    assert_eq!((s.commit.as_str(), s.subdir.as_str()), (SHA, "plug"));
    let s = resolve_link(&client, &base, "acme/tools").await.unwrap();
    assert_eq!((s.commit.as_str(), s.subdir.as_str()), (SHA, ""));
    let err = resolve_link(&client, &base, "acme/tools/tree/nope/x").await.unwrap_err();
    assert_eq!(err.code, "source_invalid");
  }

  /// Scenario: display names become ids; names with nothing usable give none.
  #[test]
  fn slug_makes_ids() {
    assert_eq!(slug("Notion").as_deref(), Some("notion"));
    assert_eq!(slug("  My Tools! v2 ").as_deref(), Some("my-tools-v2"));
    assert_eq!(slug("!!!"), None);
  }

  /// Scenario: the marketplace names a folder that the commit does not have.
  #[tokio::test]
  async fn missing_folder_is_invalid_and_cleaned_up() {
    let data = Tmp::new("dl-missing");
    let (base, _) = serve("200 OK", repo_zip(&[("README.md", "x")])).await;
    let source = GithubSource::new("acme/tools", SHA, "plugins/foo").unwrap();
    let err = inspect_github(data.0.clone(), &reqwest::Client::new(), &base, source, None, None)
      .await
      .unwrap_err();
    assert_eq!(err.code, "plugin_invalid");
    assert_eq!(std::fs::read_dir(layout::plugins_staging_root(&data.0)).unwrap().count(), 0);
  }

  /// Scenario: GitHub answers 404 (commit gone, private repository).
  #[tokio::test]
  async fn http_error_is_download_failed() {
    let data = Tmp::new("dl-404");
    let (base, _) = serve("404 Not Found", b"nope".to_vec()).await;
    let source = GithubSource::new("acme/tools", SHA, "").unwrap();
    let err = inspect_github(data.0.clone(), &reqwest::Client::new(), &base, source, None, None)
      .await
      .unwrap_err();
    assert_eq!(err.code, "download_failed");
  }

  /// Scenario: a server announcing an archive over the limit is refused before any byte is kept.
  #[tokio::test]
  async fn announced_size_over_limit_is_refused() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
      let (mut sock, _) = listener.accept().await.unwrap();
      let mut buf = vec![0u8; 4096];
      let _ = sock.read(&mut buf).await;
      let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", MAX_ARCHIVE_BYTES + 1);
      let _ = sock.write_all(head.as_bytes()).await;
    });
    let dest = Tmp::new("dl-big");
    let err =
      fetch_archive(&reqwest::Client::new(), &format!("http://{addr}/x"), &dest.0.join("a.zip"))
        .await
        .unwrap_err();
    assert_eq!(err.code, "download_too_large");
  }

  /// Scenario: an entry of the repository that tries to leave the destination makes the whole
  /// download fail, even when it is outside the plugin's folder.
  #[tokio::test]
  async fn unsafe_entry_anywhere_is_refused() {
    let data = Tmp::new("dl-unsafe");
    let mut zw = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    zw.start_file(format!("repo-{SHA}/plugins/foo/SKILL.md"), opts).unwrap();
    zw.write_all(skill_md("foo").as_bytes()).unwrap();
    zw.start_file("../evil.txt", opts).unwrap();
    zw.write_all(b"x").unwrap();
    let (base, _) = serve("200 OK", zw.finish().unwrap().into_inner()).await;
    let source = GithubSource::new("acme/tools", SHA, "plugins/foo").unwrap();
    let err = inspect_github(data.0.clone(), &reqwest::Client::new(), &base, source, None, None)
      .await
      .unwrap_err();
    assert!(
      ["plugin_unsafe_path", "plugin_invalid"].contains(&err.code.as_str()),
      "got {}",
      err.code
    );
    assert!(!&data.0.join("plugins").join(".staging").join("evil.txt").exists());
  }

  /// Scenario (manual, needs the network): real marketplace entries download and stage. Run with
  /// `cargo test --lib plugins::download::tests::live_github -- --ignored --nocapture`. Covers the
  /// three source shapes of the Claude marketplace: a folder of the marketplace repository itself
  /// (MCP only), a whole repository at a commit (skills + MCP), a folder of a large repository.
  #[tokio::test]
  #[ignore = "contacts github.com"]
  async fn live_github() {
    let cases = [
      (
        "anthropics/claude-plugins-official",
        "c9308d8f85c0dd11919e9c9620743e5246980241",
        "external_plugins/linear",
      ),
      (
        "https://github.com/makenotion/claude-code-notion-plugin.git",
        "9847f2aa1a15f25df35ed1fb7b4557dbb60cd651",
        "",
      ),
      (
        "https://github.com/stripe/ai.git",
        "deae744bc0cbf6034b4b6f22f51c690b71a4e779",
        "providers/claude/plugin",
      ),
    ];
    let client = client().unwrap();
    for ((repo, sha, path), id) in cases.into_iter().zip(["linear", "notion", "stripe"]) {
      let data = Tmp::new("dl-live");
      let source = GithubSource::new(repo, sha, path).unwrap();
      let found =
        inspect_github(data.0.clone(), &client, GITHUB_ARCHIVE_BASE, source, Some(id.into()), None)
          .await
          .unwrap();
      println!(
        "{repo} {path}: id={} skills={} servers={} unsupported={:?} warnings={:?}",
        found.plugin.id,
        found.plugin.skills.len(),
        found.plugin.mcp_servers.len(),
        found.plugin.unsupported,
        found.warnings
      );
    }
  }
}
