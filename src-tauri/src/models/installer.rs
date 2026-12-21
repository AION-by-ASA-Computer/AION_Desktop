//! Installer of the llama.cpp inference engine (`llama-server`) for this computer.
//!
//! Role: the app does not ship the engine yet (AION's own engine builds will come with the AION
//! models). Until then the shell fetches the official llama.cpp release that matches the
//! detected hardware, so the user never has to know what Metal, CUDA or Vulkan builds are.
//! Steps: resolve the pinned release on GitHub -> pick the right asset for OS, CPU architecture
//! and GPU backend -> download it, checking SHA-256 against the digest GitHub publishes ->
//! extract it safely under `<app data>/runtime/engines/` -> run `llama-server --version` as a
//! sanity check -> record it in `installed.json`, which [`super::runtime::find_engine`] reads.
//!
//! Choices worth knowing:
//! * The release tag is pinned (`engine.json`), like pi: a new build is adopted deliberately.
//! * An asset without a published digest is refused: we never run a binary we cannot verify.
//! * CUDA builds are only chosen when the installed NVIDIA driver supports that CUDA version;
//!   otherwise the installer falls back to Vulkan, then CPU.
//! * Nothing is executed during extraction and archive entries cannot escape the target folder.
//!
//! The selection logic is pure and unit-tested against real asset names; the download path is
//! tested against a local HTTP server, so no test touches the network.

use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::hardware::Backend;
use crate::exec_path::prepare_child;

/// Event carrying an [`InstallProgress`] to the UI.
pub const EVENT: &str = "models://engine-install";
/// Pinned release, embedded at build time.
const PIN: &str = include_str!("engine.json");
/// Name of the engine binary inside the archives.
#[cfg(windows)]
pub const BINARY: &str = "llama-server.exe";
#[cfg(not(windows))]
pub const BINARY: &str = "llama-server";

/// Which llama.cpp release to install.
#[derive(Debug, Clone, Deserialize)]
pub struct Pin {
  pub repo: String,
  pub tag: String,
}

/// The pinned release; `AION_LLAMA_TAG` overrides the tag (for testing a newer build).
pub fn pinned() -> Pin {
  let mut pin: Pin = serde_json::from_str(PIN).expect("engine.json is malformed");
  if let Ok(tag) = std::env::var("AION_LLAMA_TAG") {
    // The tag ends up in a URL path: only the characters of real tags are accepted.
    if !tag.is_empty()
      && tag.len() <= 32
      && tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
      pin.tag = tag;
    }
  }
  pin
}

/// One downloadable file of a release.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Asset {
  pub name: String,
  pub size: u64,
  /// Lower-case hex SHA-256 published by GitHub (empty when the release has none).
  pub sha256: String,
  pub url: String,
}

/// What to download for this computer: the engine archive, plus (CUDA on Windows/Linux) the
/// archive with the CUDA runtime libraries the engine needs when the toolkit is not installed.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
  /// Human label of the build (`macos-arm64`, `win-cuda-12.4-x64`...).
  pub variant: String,
  pub assets: Vec<Asset>,
}

/// Extracts the assets from the GitHub release JSON.
pub fn parse_assets(release: &Value) -> Vec<Asset> {
  release["assets"]
    .as_array()
    .map(|list| {
      list
        .iter()
        .filter_map(|a| {
          Some(Asset {
            name: a["name"].as_str()?.to_owned(),
            size: a["size"].as_u64().unwrap_or(0),
            sha256: a["digest"]
              .as_str()
              .and_then(|d| d.strip_prefix("sha256:"))
              .unwrap_or("")
              .to_ascii_lowercase(),
            url: a["browser_download_url"].as_str()?.to_owned(),
          })
        })
        .collect()
    })
    .unwrap_or_default()
}

/// Parses `CUDA Version: 12.8` from the `nvidia-smi` header into `(12, 8)`.
pub fn parse_cuda_version(nvidia_smi: &str) -> Option<(u32, u32)> {
  let rest = nvidia_smi.split("CUDA Version:").nth(1)?;
  let ver: String =
    rest.trim_start().chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
  parse_version(&ver)
}

fn parse_version(v: &str) -> Option<(u32, u32)> {
  let mut it = v.split('.');
  Some((it.next()?.parse().ok()?, it.next().unwrap_or("0").parse().ok()?))
}

/// Highest CUDA version the installed NVIDIA driver supports (`None` without NVIDIA driver).
pub fn detect_cuda_version() -> Option<(u32, u32)> {
  let mut cmd = Command::new("nvidia-smi");
  prepare_child(&mut cmd);
  let out = cmd.stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
  parse_cuda_version(&String::from_utf8_lossy(&out.stdout))
}

/// Picks the release asset(s) for this computer. `cuda` is the driver's maximum CUDA version.
/// Returns `None` when the release has no build for this OS/architecture (e.g. Intel Macs).
pub fn select(
  os: &str,
  arch: &str,
  backend: Backend,
  cuda: Option<(u32, u32)>,
  assets: &[Asset],
) -> Option<Plan> {
  let a = match arch {
    "aarch64" | "arm64" => "arm64",
    "x86_64" | "amd64" => "x64",
    _ => return None,
  };
  // Name stem of this OS in llama.cpp asset names.
  let o = match os {
    "macos" => "macos",
    "linux" => "ubuntu",
    "windows" => "win",
    _ => return None,
  };
  // The engine archive for a platform suffix, e.g. `ubuntu-vulkan-x64`.
  let engine = |suffix: &str| -> Option<&Asset> {
    assets.iter().find(|x| {
      x.name.starts_with("llama-")
        && (x.name.ends_with(&format!("-bin-{suffix}.tar.gz"))
          || x.name.ends_with(&format!("-bin-{suffix}.zip")))
    })
  };
  let plan = |suffix: String, extra: Option<&Asset>| -> Option<Plan> {
    let mut list = vec![engine(&suffix)?.clone()];
    list.extend(extra.cloned());
    Some(Plan { variant: suffix, assets: list })
  };

  if o == "macos" {
    return plan(format!("macos-{a}"), None);
  }

  // NVIDIA: the newest CUDA build the driver can run, with its companion runtime archive.
  if backend == Backend::Cuda
    && let Some(driver) = cuda
  {
    let prefix = format!("-bin-{o}-cuda-");
    let tail = format!("-{a}.");
    let mut builds: Vec<((u32, u32), String)> = assets
      .iter()
      .filter(|x| x.name.starts_with("llama-"))
      .filter_map(|x| {
        let rest = x.name.split(&prefix).nth(1)?;
        let ver = parse_version(rest.split(&tail).next()?)?;
        (ver <= driver).then_some((ver, format!("{o}-cuda-{}.{}-{a}", ver.0, ver.1)))
      })
      .collect();
    builds.sort();
    if let Some((_, suffix)) = builds.pop() {
      let runtime = assets.iter().find(|x| {
        x.name.starts_with("cudart-")
          && (x.name.ends_with(&format!("-{suffix}.tar.gz"))
            || x.name.ends_with(&format!("-{suffix}.zip")))
      });
      if let Some(p) = plan(suffix, runtime) {
        return Some(p);
      }
    }
  }
  // Vulkan runs on NVIDIA, AMD and Intel GPUs, so it is the fallback for every discrete GPU.
  if backend != Backend::Cpu
    && let Some(p) = plan(format!("{o}-vulkan-{a}"), None)
  {
    return Some(p);
  }
  // Plain CPU build: `win-cpu-x64` on Windows, `ubuntu-x64` on Linux.
  plan(if o == "win" { format!("win-cpu-{a}") } else { format!("{o}-{a}") }, None)
}

// --- progress and state ---------------------------------------------------------------------

/// Phase of an installation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallState {
  Idle,
  Resolving,
  Downloading,
  Verifying,
  Extracting,
  Done,
  Failed,
}

/// Progress reported to the UI.
#[derive(Debug, Clone, Serialize)]
pub struct InstallProgress {
  pub state: InstallState,
  pub tag: String,
  pub variant: Option<String>,
  pub downloaded_bytes: u64,
  pub total_bytes: u64,
  pub error: Option<String>,
}

impl InstallProgress {
  pub fn idle() -> Self {
    InstallProgress {
      state: InstallState::Idle,
      tag: pinned().tag,
      variant: None,
      downloaded_bytes: 0,
      total_bytes: 0,
      error: None,
    }
  }
}

/// The installed engine, as recorded in `installed.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Installed {
  pub tag: String,
  pub variant: String,
  /// Path of the binary relative to the runtime folder.
  pub bin: String,
}

/// Reads the installed engine and checks that its binary still exists.
pub fn installed(runtime_dir: &Path) -> Option<(Installed, PathBuf)> {
  let rec: Installed =
    serde_json::from_str(&fs::read_to_string(runtime_dir.join("installed.json")).ok()?).ok()?;
  let path = runtime_dir.join(&rec.bin);
  path.is_file().then_some((rec, path))
}

// --- archives -------------------------------------------------------------------------------

/// True when a link target would point outside the extraction folder.
fn unsafe_link(target: &Path) -> bool {
  target.is_absolute()
    || target.components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)))
}

/// Extracts a `.tar.gz` or `.zip` into `dest`, refusing entries that would escape it.
pub fn extract(archive: &Path, dest: &Path) -> Result<(), String> {
  fs::create_dir_all(dest).map_err(|e| e.to_string())?;
  let name = archive.file_name().and_then(|n| n.to_str()).unwrap_or("");
  if name.ends_with(".zip") {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive).map_err(|e| e.to_string())?)
      .map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
      let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
      // `enclosed_name` is None for absolute paths and `..`: such entries are skipped.
      let Some(rel) = entry.enclosed_name() else { continue };
      let out = dest.join(rel);
      if entry.is_dir() {
        fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        continue;
      }
      if let Some(parent) = out.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
      }
      let mut f = fs::File::create(&out).map_err(|e| e.to_string())?;
      io::copy(&mut entry, &mut f).map_err(|e| e.to_string())?;
      #[cfg(unix)]
      if let Some(mode) = entry.unix_mode() {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&out, fs::Permissions::from_mode(mode & 0o777))
          .map_err(|e| e.to_string())?;
      }
    }
    Ok(())
  } else {
    let gz = flate2::read::GzDecoder::new(fs::File::open(archive).map_err(|e| e.to_string())?);
    let mut tar = tar::Archive::new(gz);
    for entry in tar.entries().map_err(|e| e.to_string())? {
      let mut entry = entry.map_err(|e| e.to_string())?;
      // Libraries are shipped as symlinks (`libllama.so -> libllama.so.0`): allow relative ones
      // that stay inside the folder, refuse anything pointing out of it.
      if entry.header().entry_type().is_symlink() || entry.header().entry_type().is_hard_link() {
        let target = entry.link_name().map_err(|e| e.to_string())?;
        if target.as_deref().is_some_and(unsafe_link) {
          return Err("the archive contains a link pointing outside its folder".into());
        }
      }
      // `unpack_in` returns false (and writes nothing) for paths that would escape `dest`.
      entry.unpack_in(dest).map_err(|e| e.to_string())?;
    }
    Ok(())
  }
}

/// Finds the engine binary inside an extracted release (it sits in a versioned subfolder).
pub fn find_binary(dir: &Path) -> Option<PathBuf> {
  fn walk(dir: &Path, depth: u32) -> Option<PathBuf> {
    for entry in fs::read_dir(dir).ok()?.flatten() {
      let path = entry.path();
      if path.is_file() && path.file_name().and_then(|n| n.to_str()) == Some(BINARY) {
        return Some(path);
      }
      if depth > 0
        && path.is_dir()
        && let Some(found) = walk(&path, depth - 1)
      {
        return Some(found);
      }
    }
    None
  }
  walk(dir, 3)
}

/// Runs `llama-server --version` and requires success: catches builds that cannot start on this
/// machine (missing driver, wrong architecture) before the user tries to load a model.
fn sanity_check(bin: &Path) -> Result<String, String> {
  let mut cmd = Command::new(bin);
  prepare_child(&mut cmd);
  let mut child = cmd
    .arg("--version")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|e| format!("cannot run the engine: {e}"))?;
  let start = Instant::now();
  loop {
    match child.try_wait().map_err(|e| e.to_string())? {
      Some(status) => {
        let mut text = String::new();
        if let Some(mut s) = child.stderr.take() {
          let _ = s.read_to_string(&mut text);
        }
        if let Some(mut s) = child.stdout.take() {
          let _ = s.read_to_string(&mut text);
        }
        return if status.success() {
          Ok(text.trim().to_owned())
        } else {
          Err(format!("the engine does not start on this computer: {}", text.trim()))
        };
      }
      None if start.elapsed() > Duration::from_secs(30) => {
        let _ = child.kill();
        return Err("the engine did not answer to --version".into());
      }
      None => std::thread::sleep(Duration::from_millis(100)),
    }
  }
}

// --- the installation -----------------------------------------------------------------------

/// Everything the installation needs; tests point `api_base` at a local server.
pub struct Options {
  pub runtime_dir: PathBuf,
  /// GitHub API root (`https://api.github.com`).
  pub api_base: String,
  pub repo: String,
  pub tag: String,
  pub os: String,
  pub arch: String,
  pub backend: Backend,
  pub cuda: Option<(u32, u32)>,
}

/// Downloads one asset into `dest`, hashing while writing. `on_bytes` gets each chunk size.
async fn download_asset(
  client: &reqwest::Client,
  asset: &Asset,
  dest: &Path,
  on_bytes: &mut (dyn FnMut(u64) + Send),
) -> Result<String, String> {
  let resp = client
    .get(&asset.url)
    .send()
    .await
    .and_then(|r| r.error_for_status())
    .map_err(|e| format!("download failed: {e}"))?;
  let mut file = tokio::fs::File::create(dest).await.map_err(|e| e.to_string())?;
  let mut hasher = Sha256::new();
  let mut stream = resp.bytes_stream();
  while let Some(chunk) = stream.next().await {
    let chunk = chunk.map_err(|e| format!("download interrupted: {e}"))?;
    hasher.update(&chunk);
    file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    on_bytes(chunk.len() as u64);
  }
  file.flush().await.map_err(|e| e.to_string())?;
  Ok(format!("{:x}", hasher.finalize()))
}

/// Installs the engine described by `opts`, reporting progress. On success the engine is
/// recorded in `installed.json` and older engine folders are removed.
pub async fn install(
  opts: Options,
  emit: &(dyn Fn(&InstallProgress) + Sync),
) -> Result<Installed, String> {
  let mut p = InstallProgress {
    state: InstallState::Resolving,
    tag: opts.tag.clone(),
    variant: None,
    downloaded_bytes: 0,
    total_bytes: 0,
    error: None,
  };
  emit(&p);

  let client =
    reqwest::Client::builder().user_agent("AION-Desktop").build().map_err(|e| e.to_string())?;
  let url = format!(
    "{}/repos/{}/releases/tags/{}",
    opts.api_base.trim_end_matches('/'),
    opts.repo,
    opts.tag
  );
  let release: Value = client
    .get(&url)
    .header("Accept", "application/vnd.github+json")
    .send()
    .await
    .and_then(|r| r.error_for_status())
    .map_err(|e| format!("cannot read the engine release: {e}"))?
    .json()
    .await
    .map_err(|e| e.to_string())?;
  let plan = select(&opts.os, &opts.arch, opts.backend, opts.cuda, &parse_assets(&release))
    .ok_or_else(|| {
      format!("no engine build for {}/{} in release {}", opts.os, opts.arch, opts.tag)
    })?;
  // Never run what cannot be verified.
  if let Some(a) = plan.assets.iter().find(|a| a.sha256.is_empty()) {
    return Err(format!("{} has no published checksum: refusing to install it", a.name));
  }

  p.variant = Some(plan.variant.clone());
  p.state = InstallState::Downloading;
  p.total_bytes = plan.assets.iter().map(|a| a.size).sum();
  emit(&p);

  // Work in a scratch folder next to the final one, so the final folder only ever appears complete.
  let engines = opts.runtime_dir.join("engines");
  let scratch = engines.join(format!(".installing-{}", std::process::id()));
  let _ = fs::remove_dir_all(&scratch);
  fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
  let result = async {
    let mut archives = Vec::new();
    for asset in &plan.assets {
      let file = scratch.join(&asset.name);
      let mut last = Instant::now() - Duration::from_secs(1);
      let digest = download_asset(&client, asset, &file, &mut |n| {
        p.downloaded_bytes += n;
        // Throttled: a progress event per network chunk would flood the WebView.
        if last.elapsed() > Duration::from_millis(250) {
          last = Instant::now();
          emit(&p);
        }
      })
      .await?;
      p.state = InstallState::Verifying;
      emit(&p);
      if digest != asset.sha256 {
        return Err(format!(
          "{} failed its integrity check (expected {}, got {})",
          asset.name, asset.sha256, digest
        ));
      }
      archives.push(file);
      p.state = InstallState::Downloading;
    }

    p.state = InstallState::Extracting;
    emit(&p);
    let unpacked = scratch.join("unpacked");
    let archives2 = archives.clone();
    let unpacked2 = unpacked.clone();
    // The engine archive goes first; the CUDA runtime is unpacked into the same folder as the
    // binary so the loader finds its libraries next to it.
    tokio::task::spawn_blocking(move || -> Result<(), String> {
      extract(&archives2[0], &unpacked2)?;
      if archives2.len() > 1 {
        let bin =
          find_binary(&unpacked2).ok_or("the engine archive does not contain llama-server")?;
        extract(&archives2[1], bin.parent().unwrap_or(&unpacked2))?;
      }
      Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    let bin = find_binary(&unpacked).ok_or("the engine archive does not contain llama-server")?;
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    let bin2 = bin.clone();
    tokio::task::spawn_blocking(move || sanity_check(&bin2)).await.map_err(|e| e.to_string())??;
    Ok::<PathBuf, String>(unpacked)
  }
  .await;

  let unpacked = match result {
    Ok(u) => u,
    Err(e) => {
      let _ = fs::remove_dir_all(&scratch);
      return Err(e);
    }
  };

  // Publish: move the unpacked folder to its final name, then record it.
  let final_dir = engines.join(format!("{}-{}", opts.tag, plan.variant));
  let _ = fs::remove_dir_all(&final_dir);
  fs::rename(&unpacked, &final_dir).map_err(|e| e.to_string())?;
  let _ = fs::remove_dir_all(&scratch);
  let bin = find_binary(&final_dir).ok_or("installed engine not found")?;
  let rel = bin
    .strip_prefix(&opts.runtime_dir)
    .map_err(|e| e.to_string())?
    .to_string_lossy()
    .replace('\\', "/");
  let rec = Installed { tag: opts.tag.clone(), variant: plan.variant.clone(), bin: rel };
  let tmp = opts.runtime_dir.join("installed.json.tmp");
  fs::write(&tmp, serde_json::to_vec_pretty(&rec).map_err(|e| e.to_string())?)
    .map_err(|e| e.to_string())?;
  fs::rename(&tmp, opts.runtime_dir.join("installed.json")).map_err(|e| e.to_string())?;
  // Older engine builds are no longer referenced: free the disk space.
  if let Ok(list) = fs::read_dir(&engines) {
    for e in list.flatten() {
      if e.path() != final_dir {
        let _ = fs::remove_dir_all(e.path());
      }
    }
  }
  p.state = InstallState::Done;
  emit(&p);
  Ok(rec)
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Asset names copied from a real llama.cpp release, to test the selection against them.
  fn assets() -> Vec<Asset> {
    [
      "cudart-llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz",
      "cudart-llama-b1-bin-ubuntu-cuda-13.5-x64.tar.gz",
      "cudart-llama-bin-win-cuda-12.4-x64.zip",
      "cudart-llama-bin-win-cuda-13.5-x64.zip",
      "llama-b1-bin-macos-arm64.tar.gz",
      "llama-b1-bin-ubuntu-arm64.tar.gz",
      "llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz",
      "llama-b1-bin-ubuntu-cuda-13.5-x64.tar.gz",
      "llama-b1-bin-ubuntu-vulkan-x64.tar.gz",
      "llama-b1-bin-ubuntu-x64.tar.gz",
      "llama-b1-bin-win-cpu-arm64.zip",
      "llama-b1-bin-win-cpu-x64.zip",
      "llama-b1-bin-win-cuda-12.4-x64.zip",
      "llama-b1-bin-win-cuda-13.5-x64.zip",
      "llama-b1-bin-win-vulkan-x64.zip",
      "llama-b1-ui.tar.gz",
    ]
    .iter()
    .map(|n| Asset {
      name: (*n).into(),
      size: 1,
      sha256: "ab".into(),
      url: format!("http://x/{n}"),
    })
    .collect()
  }

  fn names(p: &Plan) -> Vec<&str> {
    p.assets.iter().map(|a| a.name.as_str()).collect()
  }

  /// Scenario: every supported OS/GPU combination gets the matching build.
  #[test]
  fn selects_the_build_for_each_platform() {
    let a = assets();
    assert_eq!(
      select("macos", "aarch64", Backend::Metal, None, &a).unwrap().variant,
      "macos-arm64"
    );
    assert!(
      select("macos", "x86_64", Backend::Cpu, None, &a).is_none(),
      "no Intel Mac build in this release"
    );
    assert_eq!(select("linux", "x86_64", Backend::Cpu, None, &a).unwrap().variant, "ubuntu-x64");
    assert_eq!(select("linux", "aarch64", Backend::Cpu, None, &a).unwrap().variant, "ubuntu-arm64");
    assert_eq!(
      select("linux", "x86_64", Backend::Vulkan, None, &a).unwrap().variant,
      "ubuntu-vulkan-x64"
    );
    assert_eq!(select("windows", "x86_64", Backend::Cpu, None, &a).unwrap().variant, "win-cpu-x64");
    assert_eq!(
      select("windows", "x86_64", Backend::Vulkan, None, &a).unwrap().variant,
      "win-vulkan-x64"
    );
    assert!(select("freebsd", "x86_64", Backend::Cpu, None, &a).is_none());
  }

  /// Scenario: NVIDIA picks the newest CUDA build the driver supports, with its runtime archive,
  /// and falls back to Vulkan when the driver is too old or absent.
  #[test]
  fn cuda_follows_the_driver() {
    let a = assets();
    let p = select("windows", "x86_64", Backend::Cuda, Some((12, 6)), &a).unwrap();
    assert_eq!(p.variant, "win-cuda-12.4-x64");
    assert_eq!(
      names(&p),
      vec!["llama-b1-bin-win-cuda-12.4-x64.zip", "cudart-llama-bin-win-cuda-12.4-x64.zip"]
    );
    let p = select("linux", "x86_64", Backend::Cuda, Some((13, 5)), &a).unwrap();
    assert_eq!(
      names(&p),
      vec![
        "llama-b1-bin-ubuntu-cuda-13.5-x64.tar.gz",
        "cudart-llama-b1-bin-ubuntu-cuda-13.5-x64.tar.gz"
      ]
    );
    assert_eq!(
      select("linux", "x86_64", Backend::Cuda, Some((11, 8)), &a).unwrap().variant,
      "ubuntu-vulkan-x64"
    );
    assert_eq!(
      select("windows", "x86_64", Backend::Cuda, None, &a).unwrap().variant,
      "win-vulkan-x64"
    );
  }

  #[test]
  fn reads_cuda_version_and_digests() {
    assert_eq!(
      parse_cuda_version("| NVIDIA-SMI 550.54   Driver Version: 550.54   CUDA Version: 12.4     |"),
      Some((12, 4))
    );
    assert_eq!(parse_cuda_version("no gpu"), None);
    let release = serde_json::json!({"assets":[{"name":"a.zip","size":3,"digest":"sha256:ABCD","browser_download_url":"http://x/a.zip"},{"name":"b.zip","size":1,"browser_download_url":"http://x/b.zip"}]});
    let list = parse_assets(&release);
    assert_eq!(list[0].sha256, "abcd");
    assert_eq!(list[1].sha256, "", "an asset without digest keeps an empty checksum");
  }

  /// Builds a `.tar.gz` holding `llama-b1/llama-server` (a script that prints a version).
  fn fake_release_tar(dir: &Path) -> PathBuf {
    let path = dir.join("engine.tar.gz");
    let gz =
      flate2::write::GzEncoder::new(fs::File::create(&path).unwrap(), flate2::Compression::fast());
    let mut tar = tar::Builder::new(gz);
    let script = b"#!/bin/sh\necho 'version: test'\n";
    let mut h = tar::Header::new_gnu();
    h.set_size(script.len() as u64);
    h.set_mode(0o755);
    h.set_cksum();
    // Named like the real binary of this platform (`llama-server.exe` on Windows), which is what
    // `find_binary` looks for.
    tar.append_data(&mut h, format!("llama-b1/{BINARY}"), &script[..]).unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    path
  }

  /// Scenario: extraction puts the binary where `find_binary` expects it.
  #[test]
  fn extracts_and_finds_the_binary() {
    let tmp = tempdir("extract");
    let archive = fake_release_tar(&tmp);
    let out = tmp.join("out");
    extract(&archive, &out).unwrap();
    assert_eq!(find_binary(&out).unwrap(), out.join("llama-b1").join(BINARY));
  }

  /// Scenario: an archive with a link pointing out of the folder is refused.
  #[test]
  fn refuses_links_that_escape() {
    let tmp = tempdir("escape");
    let path = tmp.join("bad.tar.gz");
    let gz =
      flate2::write::GzEncoder::new(fs::File::create(&path).unwrap(), flate2::Compression::fast());
    let mut tar = tar::Builder::new(gz);
    let mut h = tar::Header::new_gnu();
    h.set_entry_type(tar::EntryType::Symlink);
    h.set_size(0);
    h.set_cksum();
    tar.append_link(&mut h, "evil", "../../etc/passwd").unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    assert!(extract(&path, &tmp.join("out")).is_err());
  }

  fn tempdir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("aion-installer-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
  }

  /// Serves `routes` (path -> body) over HTTP on a free local port until the process ends.
  /// Only the unix-only download tests below use it (they download a `.tar.gz` llama.cpp build).
  #[cfg(unix)]
  fn serve(routes: Vec<(String, Vec<u8>)>) -> String {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
      for stream in listener.incoming().flatten() {
        let routes = routes.clone();
        std::thread::spawn(move || {
          let mut s = stream;
          let mut buf = [0u8; 4096];
          let n = s.read(&mut buf).unwrap_or(0);
          let req = String::from_utf8_lossy(&buf[..n]).to_string();
          let path = req.split_whitespace().nth(1).unwrap_or("").to_owned();
          let body = routes.iter().find(|(p, _)| *p == path).map(|(_, b)| b.clone());
          let (status, body) = match body {
            Some(b) => ("200 OK", b),
            None => ("404 Not Found", Vec::new()),
          };
          let _ = write!(
            s,
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
          );
          let _ = s.write_all(&body);
        });
      }
    });
    format!("http://127.0.0.1:{port}")
  }

  /// GitHub release JSON with one asset, for the unix-only download tests.
  #[cfg(unix)]
  fn release_json(base: &str, name: &str, bytes: &[u8], digest: &str) -> Vec<u8> {
    serde_json::json!({"assets":[{"name":name,"size":bytes.len(),"digest":format!("sha256:{digest}"),"browser_download_url":format!("{base}/dl/{name}")}]}).to_string().into_bytes()
  }

  /// Scenario: full install from a (local) release: download, verify, extract, sanity-check,
  /// record. Unix only because the fake engine is a shell script.
  #[cfg(unix)]
  #[tokio::test]
  async fn installs_from_a_release() {
    let tmp = tempdir("install");
    let bytes = fs::read(fake_release_tar(&tmp)).unwrap();
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let name = "llama-b1-bin-ubuntu-x64.tar.gz";
    // Two servers: one serves the archive, the other the release JSON that points to it.
    let base = serve(vec![("/dl/llama-b1-bin-ubuntu-x64.tar.gz".into(), bytes.clone())]);
    let base2 = serve(vec![(
      "/repos/o/r/releases/tags/b1".into(),
      release_json(&base, name, &bytes, &digest),
    )]);

    let runtime = tmp.join("runtime");
    fs::create_dir_all(&runtime).unwrap();
    let opts = Options {
      runtime_dir: runtime.clone(),
      api_base: base2,
      repo: "o/r".into(),
      tag: "b1".into(),
      os: "linux".into(),
      arch: "x86_64".into(),
      backend: Backend::Cpu,
      cuda: None,
    };
    let events = std::sync::Mutex::new(Vec::new());
    let rec = install(opts, &|p| events.lock().unwrap().push(p.state)).await.unwrap();
    assert_eq!(rec.variant, "ubuntu-x64");
    let (_, bin) = installed(&runtime).expect("recorded");
    assert!(bin.is_file());
    let states = events.lock().unwrap().clone();
    assert!(
      states.contains(&InstallState::Downloading)
        && states.contains(&InstallState::Extracting)
        && states.last() == Some(&InstallState::Done)
    );
  }

  /// Scenario: a download whose hash differs from the published digest is rejected and leaves
  /// nothing installed.
  #[cfg(unix)]
  #[tokio::test]
  async fn rejects_a_tampered_download() {
    let tmp = tempdir("tamper");
    let bytes = fs::read(fake_release_tar(&tmp)).unwrap();
    let name = "llama-b1-bin-ubuntu-x64.tar.gz";
    let base = serve(vec![("/dl/llama-b1-bin-ubuntu-x64.tar.gz".into(), bytes.clone())]);
    let wrong = "0".repeat(64);
    let base2 = serve(vec![(
      "/repos/o/r/releases/tags/b1".into(),
      release_json(&base, name, &bytes, &wrong),
    )]);
    let runtime = tmp.join("runtime");
    fs::create_dir_all(&runtime).unwrap();
    let opts = Options {
      runtime_dir: runtime.clone(),
      api_base: base2,
      repo: "o/r".into(),
      tag: "b1".into(),
      os: "linux".into(),
      arch: "x86_64".into(),
      backend: Backend::Cpu,
      cuda: None,
    };
    let err = install(opts, &|_| {}).await.unwrap_err();
    assert!(err.contains("integrity"), "{err}");
    assert!(installed(&runtime).is_none());
  }

  /// Real installation of the pinned release into `AION_LIVE_RUNTIME` (network needed):
  /// `AION_LIVE_RUNTIME=/some/dir cargo test live_install -- --ignored --nocapture`.
  #[tokio::test]
  #[ignore]
  async fn live_install() {
    let runtime = PathBuf::from(std::env::var("AION_LIVE_RUNTIME").expect("set AION_LIVE_RUNTIME"));
    fs::create_dir_all(&runtime).unwrap();
    let hw = crate::models::hardware::detect(&runtime);
    let pin = pinned();
    let opts = Options {
      runtime_dir: runtime.clone(),
      api_base: "https://api.github.com".into(),
      repo: pin.repo,
      tag: pin.tag,
      os: std::env::consts::OS.into(),
      arch: std::env::consts::ARCH.into(),
      backend: hw.backend,
      cuda: detect_cuda_version(),
    };
    let rec =
      install(opts, &|p| println!("{:?} {}/{}", p.state, p.downloaded_bytes, p.total_bytes))
        .await
        .unwrap();
    println!("installed {rec:?}");
    assert!(installed(&runtime).is_some());
  }
}
