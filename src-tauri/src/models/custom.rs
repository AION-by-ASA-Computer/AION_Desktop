//! Custom models: search and add models from Hugging Face (GGUF, MLX or Strata), or import a local file.
//!
//! Role: the catalog we ship is small and curated; users also want "that model from Hugging
//! Face" or a GGUF they already have. This module turns both into ordinary catalog [`Model`]s
//! (flagged `custom`), so recommendations, downloads, launch and deletion work on them exactly
//! like on the embedded ones. They are persisted in `<models dir>/custom.json`.
//!
//! Sizing a model we do not know needs its KV geometry: it is read from the GGUF header (first
//! megabytes of the remote file through an HTTP `Range` request, or the local file), see
//! [`super::gguf`]. When it cannot be read a conservative default is used and the model is
//! flagged `arch_estimated`.
//!
//! Which engine a repository needs is decided here, once, by [`engines::route`] from its tags, its
//! files and its GGUF architecture; the resulting [`Model`] carries it, so launching it later never
//! has to guess. GGUF repositories become one quant per file; an MLX repository becomes one quant
//! made of all its files (`Quant::parts`); a Strata repository becomes one quant per pack build,
//! with no files (Strata downloads them itself).
//!
//! Hugging Face access uses the public API only (no token): gated repositories are reported
//! as such and cannot be downloaded yet.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::catalog::{Arch, FALLBACK_ARCH, License, Model, Part, Quant, Source, is_safe_rel_path};
use super::engines::{self, Engine, RepoSignals};
use super::{download, gguf};

/// How many bytes of a remote GGUF we fetch to read its header. The tokenizer vocabulary
/// dominates the header (a few MB); 16 MiB covers all common models.
const HEADER_PREFIX_BYTES: u64 = 16 << 20;

/// One `.gguf` file of a Hugging Face repository, as the UI lists it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HfFile {
  pub path: String,
  pub size_bytes: u64,
  pub sha256: String,
  /// Quantization name guessed from the file name (`Q4_K_M`, `F16`...).
  pub quant: String,
  /// Part of a multi-file model (`-00001-of-00003`): not supported yet.
  pub sharded: bool,
}

/// A repository with its usable files.
#[derive(Debug, Clone, Serialize)]
pub struct HfRepo {
  pub repo: String,
  /// Commit hash the files were listed at (pinned for the download).
  pub revision: String,
  pub license: String,
  pub gated: bool,
  /// Selectable files: the GGUF files, or the Strata pack builds (`quant` = build name). Empty for
  /// an MLX repository, which is downloaded whole (see `parts`).
  pub files: Vec<HfFile>,
  /// Engine the repository needs and whether it can load the model (see [`engines::route`]).
  pub engine: Engine,
  pub arch_supported: bool,
  /// `general.architecture` reported by Hugging Face for GGUF repositories.
  pub gguf_arch: Option<String>,
  /// Every file of an MLX checkpoint (weights, config, tokenizer); empty otherwise.
  pub parts: Vec<Part>,
  /// Parameter count in billions when Hugging Face reports it (safetensors total), else 0.
  pub params_b: f64,
}

/// One search hit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HfHit {
  pub id: String,
  #[serde(default)]
  pub downloads: u64,
  #[serde(default)]
  pub likes: u64,
  #[serde(default)]
  pub gated: serde_json::Value,
}

/// Lower-case slug for ids and folder names: `Owner/Repo_Name` -> `owner-repo-name`.
pub fn slug(s: &str) -> String {
  let mut out = String::new();
  for c in s.to_ascii_lowercase().chars() {
    if c.is_ascii_alphanumeric() || c == '.' {
      out.push(c);
    } else if !out.ends_with('-') {
      out.push('-');
    }
  }
  out.trim_matches('-').to_owned()
}

/// Quantization label from a GGUF file name: the last `-`/`.`-separated piece of the stem
/// (`Qwen3-8B-Q4_K_M.gguf` -> `Q4_K_M`, `model.IQ3_XS.gguf` -> `IQ3_XS`).
pub fn quant_label(file: &str) -> String {
  let base = file.rsplit('/').next().unwrap_or(file);
  let stem = base.strip_suffix(".gguf").unwrap_or(base);
  stem.rsplit(['-', '.']).next().unwrap_or(stem).to_ascii_uppercase()
}

/// Approximate bits per weight from a label, for display and the parameter estimate.
fn label_bits(label: &str) -> u32 {
  let digits: String = label
    .trim_start_matches("IQ")
    .trim_start_matches('Q')
    .chars()
    .take_while(char::is_ascii_digit)
    .collect();
  match label {
    "F16" | "BF16" => 16,
    "F32" => 32,
    _ => digits.parse().unwrap_or(4),
  }
}

/// True for names like `x-00001-of-00003.gguf`.
fn is_shard(path: &str) -> bool {
  path.contains("-of-")
    && path.rsplit('-').nth(2).is_some_and(|p| p.chars().all(|c| c.is_ascii_digit()))
}

/// Parses the file list of `/api/models/<repo>/tree/<rev>?recursive=true`. Keeps `.gguf` files
/// with a known SHA-256, drops projector files (`mmproj`, vision add-ons) which are not models.
pub fn parse_tree(json: &serde_json::Value) -> Vec<HfFile> {
  let mut files: Vec<HfFile> = json
    .as_array()
    .into_iter()
    .flatten()
    .filter(|e| e["type"] == "file")
    .filter_map(|e| {
      let path = e["path"].as_str()?;
      if !path.to_ascii_lowercase().ends_with(".gguf")
        || path.to_ascii_lowercase().contains("mmproj")
      {
        return None;
      }
      Some(HfFile {
        path: path.to_owned(),
        size_bytes: e["lfs"]["size"].as_u64().or_else(|| e["size"].as_u64())?,
        sha256: e["lfs"]["oid"].as_str()?.to_owned(),
        quant: quant_label(path),
        sharded: is_shard(path),
      })
    })
    .collect();
  files.sort_by_key(|f| f.size_bytes);
  files
}

/// Strata pack builds of a repository from its tree: one entry per build (`Compact`, `Balanced`,
/// `Ultra`...), keeping the newest version of each. Auxiliary files (draft layer, vision reader,
/// Loop adapter) are not models and are left out. `quant` carries the build name, which is also
/// what `strata launch --model` expects.
pub fn parse_strata_builds(json: &serde_json::Value) -> Vec<HfFile> {
  // build name -> (version, file)
  let mut best: std::collections::BTreeMap<String, (u32, HfFile)> =
    std::collections::BTreeMap::new();
  for e in json.as_array().into_iter().flatten().filter(|e| e["type"] == "file") {
    let Some(path) = e["path"].as_str() else { continue };
    let lower = path.to_ascii_lowercase();
    if !lower.ends_with(".strata")
      || ["mtp", "vision", "loop", "draft"].iter().any(|x| lower.contains(x))
      || path.contains('/')
    {
      continue;
    }
    let Some(size) = e["lfs"]["size"].as_u64().or_else(|| e["size"].as_u64()) else { continue };
    // `<Model>-<Build>[-v<N>].strata`: the build is the last piece that is not a version tag.
    let stem = &path[..path.len() - ".strata".len()];
    let mut pieces: Vec<&str> = stem.split('-').collect();
    let version =
      pieces.last().and_then(|p| p.strip_prefix('v')).and_then(|n| n.parse::<u32>().ok());
    if version.is_some() {
      pieces.pop();
    }
    let Some(build) = pieces.last().filter(|b| !b.is_empty()) else { continue };
    let v = version.unwrap_or(0);
    let file = HfFile {
      path: path.to_owned(),
      size_bytes: size,
      sha256: e["lfs"]["oid"].as_str().unwrap_or("").to_owned(),
      quant: (*build).to_owned(),
      sharded: false,
    };
    match best.get(*build) {
      Some((old, _)) if *old >= v => {}
      _ => {
        best.insert((*build).to_owned(), (v, file));
      }
    }
  }
  let mut out: Vec<HfFile> = best.into_values().map(|(_, f)| f).collect();
  out.sort_by_key(|f| f.size_bytes);
  out
}

/// All files of an MLX checkpoint worth downloading: weights, configuration and tokenizer, never
/// documentation, images or Python code (a repository's own `.py` would be code we never run).
/// `None` when it lacks safetensors weights or a `config.json`.
pub fn parse_mlx_parts(json: &serde_json::Value) -> Option<Vec<Part>> {
  const WANTED: [&str; 7] =
    [".safetensors", ".json", ".model", ".txt", ".jinja", ".tiktoken", ".bpe"];
  let parts: Vec<Part> = json
    .as_array()
    .into_iter()
    .flatten()
    .filter(|e| e["type"] == "file")
    .filter_map(|e| {
      let path = e["path"].as_str()?;
      let lower = path.to_ascii_lowercase();
      if !is_safe_rel_path(path)
        || lower.starts_with("readme")
        || !WANTED.iter().any(|x| lower.ends_with(x))
      {
        return None;
      }
      Some(Part {
        path: path.to_owned(),
        size_bytes: e["lfs"]["size"].as_u64().or_else(|| e["size"].as_u64())?,
        sha256: e["lfs"]["oid"].as_str().unwrap_or("").to_owned(),
      })
    })
    .collect();
  let has = |name: &str| parts.iter().any(|p| p.path == name);
  (parts.iter().any(|p| p.path.ends_with(".safetensors"))
    && has("config.json")
    && parts.len() <= 400)
    .then_some(parts)
}

/// Parameters in billions from a model name (`Qwen4-35B-A3B-Strata` -> 35, `Llama-3.2-1B` -> 1.0).
/// The first `<number>B` token that is not an active-parameter tag (`A3B`) wins; 0 when none.
pub fn params_from_name(name: &str) -> f64 {
  let lower = name.to_ascii_lowercase();
  for tok in lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '.') {
    if let Some(num) = tok.strip_suffix('b')
      && !num.is_empty()
      && num.chars().all(|c| c.is_ascii_digit() || c == '.')
      && let Ok(v) = num.parse::<f64>()
    {
      return v;
    }
  }
  0.0
}

/// KV-cache geometry from an MLX/transformers `config.json`: layers, KV heads and head size. Vision
/// models keep the language model under `text_config`. `None` when a needed key is missing.
pub fn arch_from_config(cfg: &serde_json::Value) -> Option<Arch> {
  let c = if cfg["text_config"].is_object() { &cfg["text_config"] } else { cfg };
  let layers = c["num_hidden_layers"].as_u64()?;
  let heads = c["num_attention_heads"].as_u64()?;
  let kv_heads = c["num_key_value_heads"].as_u64().unwrap_or(heads);
  let head_dim =
    c["head_dim"].as_u64().or_else(|| c["hidden_size"].as_u64().map(|h| h / heads.max(1)))?;
  Some(Arch {
    layers,
    kv_heads,
    head_dim,
    max_context: c["max_position_embeddings"].as_u64().unwrap_or(32_768),
  })
}

/// Label of an MLX checkpoint's precision from its name (`4bit`, `8bit`, `bf16`...), else `mlx`.
pub fn mlx_label(repo: &str) -> String {
  let lower = repo.rsplit('/').next().unwrap_or(repo).to_ascii_lowercase();
  for tok in lower.split(|c: char| !c.is_ascii_alphanumeric()) {
    if matches!(tok, "bf16" | "fp16" | "f16")
      || (tok.ends_with("bit") && tok[..tok.len() - 3].parse::<u32>().is_ok())
    {
      return tok.to_owned();
    }
  }
  "mlx".to_owned()
}

/// Bits per weight of an MLX label, for the display and the speed estimate.
fn mlx_bits(label: &str) -> u32 {
  label.strip_suffix("bit").and_then(|n| n.parse().ok()).unwrap_or(16)
}

/// The `strata launch --family` of the repositories whose family AION knows how to launch. Only
/// families verified against Strata's own source are listed; any other Strata repository is shown
/// but cannot be launched from AION yet (the user can run it from Strata itself).
pub fn strata_family_for(repo: &str) -> Option<&'static str> {
  match repo.to_ascii_lowercase().as_str() {
    "strata-engine/qwen4-35b-a3b-strata" => Some("qwen4-35b-a3b"),
    _ => None,
  }
}

pub(super) fn client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .user_agent(concat!("AION-Desktop/", env!("CARGO_PKG_VERSION")))
    .timeout(std::time::Duration::from_secs(30))
    .build()
    .map_err(|e| e.to_string())
}

pub(super) async fn get_json(c: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
  let r = c.get(url).send().await.map_err(|e| format!("Hugging Face unreachable: {e}"))?;
  match r.status().as_u16() {
    200 => r.json().await.map_err(|e| format!("unexpected answer from Hugging Face: {e}")),
    401 | 403 => Err(
      "this repository is private or gated and needs an access token (not supported yet)".into(),
    ),
    404 => Err("repository not found on Hugging Face".into()),
    s => Err(format!("Hugging Face answered HTTP {s}")),
  }
}

/// Only `owner/name` made of safe characters is accepted: the value ends up inside a URL path.
pub fn valid_repo(repo: &str) -> bool {
  let mut parts = repo.split('/');
  let ok = |p: &str| {
    !p.is_empty()
      && p.len() <= 96
      && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
  };
  matches!((parts.next(), parts.next(), parts.next()), (Some(a), Some(b), None) if ok(a) && ok(b))
}

/// Searches Hugging Face for GGUF repositories, most downloaded first.
pub async fn search(query: &str) -> Result<Vec<HfHit>, String> {
  let q: String = query
    .chars()
    .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '/'))
    .collect();
  let url = format!(
    "{}/api/models?search={}&filter=gguf&sort=downloads&direction=-1&limit=12",
    download::endpoint().trim_end_matches('/'),
    q.trim().replace(' ', "+")
  );
  let v = get_json(&client()?, &url).await?;
  serde_json::from_value(v).map_err(|e| e.to_string())
}

/// Lists a repository's files at its current commit and decides which engine it needs.
///
/// Errors: `no_gguf`-style messages for a repository that has nothing the matching engine can
/// use (no GGUF, no Strata build, no complete MLX checkpoint).
pub async fn inspect(repo: &str) -> Result<HfRepo, String> {
  if !valid_repo(repo) {
    return Err("expected a repository like owner/name".into());
  }
  let base = download::endpoint().trim_end_matches('/').to_owned();
  let c = client()?;
  let fields = ["sha", "tags", "gated", "library_name", "cardData", "gguf", "safetensors"]
    .map(|f| format!("expand%5B%5D={f}"))
    .join("&");
  let info = get_json(&c, &format!("{base}/api/models/{repo}?{fields}")).await?;
  let revision = info["sha"].as_str().ok_or("Hugging Face did not return a revision")?.to_owned();
  let tree =
    get_json(&c, &format!("{base}/api/models/{repo}/tree/{revision}?recursive=true")).await?;

  let tags: Vec<String> = info["tags"]
    .as_array()
    .map(|l| l.iter().filter_map(|t| t.as_str().map(str::to_owned)).collect())
    .unwrap_or_default();
  let paths: Vec<String> = tree
    .as_array()
    .into_iter()
    .flatten()
    .filter(|e| e["type"] == "file")
    .filter_map(|e| e["path"].as_str().map(str::to_owned))
    .collect();
  let gguf_arch = info["gguf"]["architecture"].as_str().map(str::to_owned);
  let route = engines::route(&RepoSignals {
    repo,
    tags: &tags,
    files: &paths,
    gguf_arch: gguf_arch.as_deref(),
    library: info["library_name"].as_str(),
  });

  let (files, parts) = match route.engine {
    Engine::LlamaCpp => (parse_tree(&tree), Vec::new()),
    Engine::Strata => (parse_strata_builds(&tree), Vec::new()),
    Engine::Omlx => (Vec::new(), parse_mlx_parts(&tree).unwrap_or_default()),
  };
  if files.is_empty() && parts.is_empty() {
    return Err(match route.engine {
      Engine::LlamaCpp => "no GGUF file found in this repository".into(),
      Engine::Strata => "no Strata build (.strata file) found in this repository".into(),
      Engine::Omlx => {
        "this repository is not a complete MLX checkpoint (weights and config.json are needed)"
          .into()
      }
    });
  }
  Ok(HfRepo {
    repo: repo.to_owned(),
    revision,
    license: info["cardData"]["license"].as_str().unwrap_or("unknown").to_owned(),
    gated: !info["gated"].is_null() && info["gated"] != false,
    files,
    engine: route.engine,
    arch_supported: route.arch_supported,
    gguf_arch,
    parts,
    params_b: info["safetensors"]["total"]
      .as_f64()
      .map(|t| (t / 1e8).round() / 10.0)
      .unwrap_or(0.0),
  })
}

/// `config.json` of an MLX repository (a few KB), to size its KV cache. `None` if unreadable.
pub(super) async fn remote_config(repo: &HfRepo) -> Option<serde_json::Value> {
  let url = format!(
    "{}/{}/resolve/{}/config.json",
    download::endpoint().trim_end_matches('/'),
    repo.repo,
    repo.revision
  );
  client().ok()?.get(url).send().await.ok()?.error_for_status().ok()?.json().await.ok()
}

/// Reads the KV geometry of a remote GGUF from its first bytes. `None` if unreadable.
pub(super) async fn remote_header(repo: &HfRepo, file: &HfFile) -> Option<gguf::GgufInfo> {
  let url = format!(
    "{}/{}/resolve/{}/{}",
    download::endpoint().trim_end_matches('/'),
    repo.repo,
    repo.revision,
    file.path
  );
  let r = client()
    .ok()?
    .get(url)
    .header(
      reqwest::header::RANGE,
      format!("bytes=0-{}", HEADER_PREFIX_BYTES.min(file.size_bytes) - 1),
    )
    .timeout(std::time::Duration::from_secs(90))
    .send()
    .await
    .ok()?;
  let bytes = r.bytes().await.ok()?;
  gguf::read_header(&bytes[..]).ok()
}

/// Builds a catalog entry from a repository and the chosen files (merging quants of one repo
/// into one model). Pure: everything read from the network (GGUF header, MLX `config.json`) is
/// passed in. The result carries the engine the repository needs.
pub fn model_from_hf(
  repo: &HfRepo,
  files: &[HfFile],
  header: Option<&gguf::GgufInfo>,
  config: Option<&serde_json::Value>,
) -> Model {
  match repo.engine {
    Engine::LlamaCpp => model_from_gguf(repo, files, header),
    Engine::Strata => model_from_strata(repo, files),
    Engine::Omlx => model_from_mlx(repo, config),
  }
}

/// Fields every Hugging Face model shares; the engine-specific builders fill in the rest.
fn base_model(
  repo: &HfRepo,
  name: String,
  params_b: f64,
  active_b: f64,
  arch: Arch,
  estimated: bool,
  quants: Vec<Quant>,
) -> Model {
  Model {
    id: format!("hf-{}", slug(&repo.repo)),
    name,
    developer: repo.repo.split('/').next().unwrap_or("").to_owned(),
    license: License {
      id: repo.license.clone(),
      requires_acceptance: !matches!(repo.license.as_str(), "apache-2.0" | "mit"),
    },
    total_params_b: params_b,
    active_params_b: active_b,
    capabilities: Vec::new(),
    tool_tested: false,
    editorial_rank: 0,
    source: Source { repo: repo.repo.clone(), revision: repo.revision.clone() },
    arch,
    quants,
    custom: true,
    arch_estimated: estimated,
    local_path: None,
    engine: repo.engine,
    strata_family: None,
  }
}

/// A GGUF repository: one quant per chosen file, geometry from the GGUF header.
fn model_from_gguf(repo: &HfRepo, files: &[HfFile], header: Option<&gguf::GgufInfo>) -> Model {
  let (arch, estimated) = match header.and_then(|h| h.arch.clone()) {
    Some(a) => (a, false),
    None => (FALLBACK_ARCH, true),
  };
  let mut quants: Vec<Quant> = files
    .iter()
    .map(|f| Quant {
      id: f.quant.clone(),
      bits: label_bits(&f.quant),
      file: f.path.rsplit('/').next().unwrap_or(&f.path).to_owned(),
      size_bytes: f.size_bytes,
      sha256: f.sha256.clone(),
      parts: Vec::new(),
    })
    .collect();
  quants.sort_by_key(|q| q.size_bytes);
  // Parameters are not in the header keys we read: estimate them from the smallest file.
  let first = &quants[0];
  let params_b =
    ((first.size_bytes as f64 * 8.0) / (first.bits as f64 + 0.5) / 1e9 * 10.0).round() / 10.0;
  let name = header
    .and_then(|h| h.name.clone())
    .unwrap_or_else(|| repo.repo.rsplit('/').next().unwrap_or(&repo.repo).to_owned());
  // Assumed dense: for a MoE this under-estimates speed (conservative).
  base_model(repo, name, params_b, params_b, arch, estimated, quants)
}

/// A Strata repository: one quant per pack build. Strata downloads and verifies the files itself
/// at launch, so the quants carry no hash and no file list; the size is the pack's.
fn model_from_strata(repo: &HfRepo, files: &[HfFile]) -> Model {
  let name = repo.repo.rsplit('/').next().unwrap_or(&repo.repo).to_owned();
  let total = params_from_name(&name);
  let active = super::discover::active_params_from_name(&name)
    .filter(|a| *a < total || total == 0.0)
    .unwrap_or(total);
  let mut quants: Vec<Quant> = files
    .iter()
    .map(|f| Quant {
      id: f.quant.clone(),
      bits: 4,
      file: f.path.clone(),
      size_bytes: f.size_bytes,
      sha256: String::new(),
      parts: Vec::new(),
    })
    .collect();
  quants.sort_by_key(|q| q.size_bytes);
  let mut m = base_model(repo, name, total, active, FALLBACK_ARCH, true, quants);
  m.strata_family = strata_family_for(&repo.repo).map(str::to_owned);
  m
}

/// An MLX repository: a single quant made of every file of the checkpoint.
fn model_from_mlx(repo: &HfRepo, config: Option<&serde_json::Value>) -> Model {
  let name = repo.repo.rsplit('/').next().unwrap_or(&repo.repo).to_owned();
  let label = mlx_label(&repo.repo);
  let size: u64 = repo.parts.iter().map(|p| p.size_bytes).sum();
  let (arch, estimated) = match config.and_then(arch_from_config) {
    Some(a) => (a, false),
    None => (FALLBACK_ARCH, true),
  };
  // Parameters: Hugging Face's safetensors count, else the name, else derived from the size.
  let named = params_from_name(&name);
  let params_b = if repo.params_b > 0.0 {
    repo.params_b
  } else if named > 0.0 {
    named
  } else {
    ((size as f64 * 8.0) / (mlx_bits(&label) as f64 + 0.5) / 1e9 * 10.0).round() / 10.0
  };
  let active =
    super::discover::active_params_from_name(&name).filter(|a| *a < params_b).unwrap_or(params_b);
  let quant = Quant {
    id: label.clone(),
    bits: mlx_bits(&label),
    file: String::new(),
    size_bytes: size,
    sha256: String::new(),
    parts: repo.parts.clone(),
  };
  base_model(repo, name, params_b, active, arch, estimated, vec![quant])
}

/// Engine a stored model really needs, judged from its repository name alone (no network).
///
/// Models added before the engine was recorded (or by an older build) are stored as llama.cpp
/// models; a repository such as `strata-engine/...` is recognisable by its name and must go to
/// its own engine instead of crashing llama.cpp at load time. Local files and models that already
/// name a non-default engine are returned as they are.
pub fn effective_engine(m: &Model) -> Engine {
  if m.engine != Engine::LlamaCpp || !m.custom || m.local_path.is_some() {
    return m.engine;
  }
  engines::route(&RepoSignals {
    repo: &m.source.repo,
    tags: &[],
    files: &[],
    gguf_arch: None,
    library: None,
  })
  .engine
}

/// Fetches what is needed to size the model (GGUF header or MLX config) and builds the entry.
pub async fn build_from_hf(repo: &str, wanted: &[String]) -> Result<Model, String> {
  let info = inspect(repo).await?;
  if !info.arch_supported {
    return Err(format!(
      "unsupported_arch:{}: this llama.cpp build cannot load this model",
      info.gguf_arch.as_deref().unwrap_or("unknown")
    ));
  }
  // Strata and MLX repositories are used whole (every build / every file): there is nothing for
  // the caller to choose among files, so `wanted` only filters GGUF repositories.
  let files: Vec<HfFile> = if info.engine == Engine::Strata {
    info.files.clone()
  } else {
    info.files.iter().filter(|f| wanted.contains(&f.path)).cloned().collect()
  };
  if info.engine != Engine::Omlx && files.is_empty() {
    return Err("none of the selected files exists in the repository".into());
  }
  if files.iter().any(|f| f.sharded) {
    return Err("multi-file (sharded) models are not supported yet".into());
  }
  let header = match (info.engine, files.first()) {
    (Engine::LlamaCpp, Some(f)) => remote_header(&info, f).await,
    _ => None,
  };
  let config = if info.engine == Engine::Omlx { remote_config(&info).await } else { None };
  Ok(model_from_hf(&info, &files, header.as_ref(), config.as_ref()))
}

/// Builds a model from a GGUF file on disk, used in place (never copied or deleted by the app).
pub fn model_from_local(path: &Path) -> Result<Model, String> {
  let ext_ok = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("gguf"));
  if !ext_ok || !path.is_file() {
    return Err("select an existing .gguf file".into());
  }
  let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
  let file = std::fs::File::open(path).map_err(|e| format!("cannot open the file: {e}"))?;
  let header = gguf::read_header(std::io::BufReader::new(file))
    .map_err(|e| format!("not a valid GGUF file: {e}"))?;
  // A file llama.cpp cannot load would only crash at launch: say so now.
  if !engines::llama_supports(&header.architecture) {
    return Err(format!(
      "unsupported_arch:{}: this llama.cpp build cannot load this model",
      header.architecture
    ));
  }
  let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("model.gguf").to_owned();
  let label = quant_label(&fname);
  let (arch, estimated): (Arch, bool) = match header.arch.clone() {
    Some(a) => (a, false),
    None => (FALLBACK_ARCH, true),
  };
  let params_b =
    ((size as f64 * 8.0) / (label_bits(&label) as f64 + 0.5) / 1e9 * 10.0).round() / 10.0;
  Ok(Model {
    id: format!("local-{}", slug(fname.strip_suffix(".gguf").unwrap_or(&fname))),
    name: header.name.unwrap_or_else(|| fname.clone()),
    developer: "Local file".into(),
    license: License { id: "unknown".into(), requires_acceptance: false },
    total_params_b: params_b,
    active_params_b: params_b,
    capabilities: Vec::new(),
    tool_tested: false,
    editorial_rank: 0,
    source: Source { repo: String::new(), revision: String::new() },
    arch,
    quants: vec![Quant {
      id: label.clone(),
      bits: label_bits(&label),
      file: fname,
      size_bytes: size,
      sha256: String::new(),
      parts: Vec::new(),
    }],
    custom: true,
    arch_estimated: estimated,
    local_path: Some(path.display().to_string()),
    engine: Engine::LlamaCpp,
    strata_family: None,
  })
}

/// On-disk list of custom models.
#[derive(Serialize, Deserialize, Default)]
struct CustomFile {
  models: Vec<Model>,
}

/// Loads `custom.json`; a missing or unreadable file means "no custom models".
pub fn load(models_dir: &Path) -> Vec<Model> {
  std::fs::read_to_string(models_dir.join("custom.json"))
    .ok()
    .and_then(|s| serde_json::from_str::<CustomFile>(&s).ok())
    .map(|f| f.models)
    .unwrap_or_default()
}

/// Saves `custom.json` (atomically: write a temp file, then rename).
pub fn save(models_dir: &Path, models: &[Model]) -> Result<(), String> {
  std::fs::create_dir_all(models_dir).map_err(|e| e.to_string())?;
  let tmp = models_dir.join("custom.json.tmp");
  let json = serde_json::to_string_pretty(&CustomFile { models: models.to_vec() })
    .map_err(|e| e.to_string())?;
  std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
  std::fs::rename(&tmp, models_dir.join("custom.json")).map_err(|e| e.to_string())
}

/// Inserts `model`, merging quants when a custom model with the same id exists.
pub fn upsert(list: &mut Vec<Model>, model: Model) {
  match list.iter_mut().find(|m| m.id == model.id) {
    Some(existing) => {
      for q in model.quants {
        if !existing.quants.iter().any(|e| e.id == q.id) {
          existing.quants.push(q);
        }
      }
      existing.quants.sort_by_key(|q| q.size_bytes);
    }
    None => list.push(model),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  /// A GGUF repository on llama.cpp, with no files listed (tests add what they need).
  fn plain_repo(name: &str) -> HfRepo {
    HfRepo {
      repo: name.into(),
      revision: "r".repeat(40),
      license: "mit".into(),
      gated: false,
      files: vec![],
      engine: Engine::LlamaCpp,
      arch_supported: true,
      gguf_arch: None,
      parts: vec![],
      params_b: 0.0,
    }
  }

  /// Quant labels come from the last separator-delimited piece of the file name.
  #[test]
  fn quant_labels() {
    assert_eq!(quant_label("Qwen3-8B-Q4_K_M.gguf"), "Q4_K_M");
    assert_eq!(quant_label("model.IQ3_XS.gguf"), "IQ3_XS");
    assert_eq!(quant_label("sub/gemma-3-4b-it-UD-Q4_K_XL.gguf"), "Q4_K_XL");
    assert_eq!(label_bits("Q4_K_M"), 4);
    assert_eq!(label_bits("IQ3_XS"), 3);
    assert_eq!(label_bits("BF16"), 16);
  }

  /// The tree parser keeps LFS .gguf files, drops mmproj and non-GGUF files, flags shards and
  /// sorts by size.
  #[test]
  fn parses_hf_tree() {
    let tree = json!([
      {"type":"file","path":"README.md","size":10},
      {"type":"file","path":"m-Q8_0.gguf","size":9,"lfs":{"oid":"bb","size":9000}},
      {"type":"file","path":"m-Q4_K_M.gguf","size":9,"lfs":{"oid":"aa","size":5000}},
      {"type":"file","path":"mmproj-F16.gguf","size":9,"lfs":{"oid":"cc","size":600}},
      {"type":"file","path":"big-00001-of-00003.gguf","size":9,"lfs":{"oid":"dd","size":7000}},
      {"type":"directory","path":"sub"}
    ]);
    let files = parse_tree(&tree);
    assert_eq!(
      files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
      ["m-Q4_K_M.gguf", "big-00001-of-00003.gguf", "m-Q8_0.gguf"]
    );
    assert!(files[1].sharded && !files[0].sharded);
    assert_eq!(files[0].sha256, "aa");
  }

  /// Repo names are validated before they reach a URL.
  #[test]
  fn repo_validation() {
    assert!(valid_repo("unsloth/Qwen3-8B-GGUF"));
    assert!(!valid_repo("../etc/passwd"));
    assert!(!valid_repo("a/b/c"));
    assert!(!valid_repo("owner/na me"));
  }

  /// A custom model built without a readable header is flagged as estimated and uses the
  /// conservative geometry; with a header it is exact. Quants of one repo are merged by id.
  #[test]
  fn model_building_and_merge() {
    let repo = plain_repo("o/R-GGUF");
    let f = |p: &str, size| HfFile {
      path: p.into(),
      size_bytes: size,
      sha256: "a".repeat(64),
      quant: quant_label(p),
      sharded: false,
    };
    let q4 = f("R-Q4_K_M.gguf", 4_000_000_000);
    let q8 = f("R-Q8_0.gguf", 8_000_000_000);
    let m = model_from_hf(&repo, std::slice::from_ref(&q8), None, None);
    assert!(m.arch_estimated && m.custom && !m.license.requires_acceptance);
    assert_eq!(m.id, "hf-o-r-gguf");
    let info = gguf::GgufInfo {
      name: Some("Real".into()),
      architecture: "llama".into(),
      arch: Some(Arch { layers: 10, kv_heads: 2, head_dim: 64, max_context: 4096 }),
    };
    let exact = model_from_hf(&repo, std::slice::from_ref(&q4), Some(&info), None);
    assert!(!exact.arch_estimated);
    assert_eq!(exact.name, "Real");
    let mut list = vec![m];
    upsert(&mut list, exact);
    assert_eq!(list.len(), 1);
    assert_eq!(
      list[0].quants.iter().map(|q| q.id.as_str()).collect::<Vec<_>>(),
      ["Q4_K_M", "Q8_0"]
    );
  }

  /// Persistence round-trip through custom.json.
  #[test]
  fn save_and_load_roundtrip() {
    let dir = std::env::temp_dir().join(format!("aion-custom-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    assert!(load(&dir).is_empty());
    let repo = plain_repo("o/R");
    let m = model_from_hf(
      &repo,
      &[HfFile {
        path: "R-Q4_K_M.gguf".into(),
        size_bytes: 1,
        sha256: "a".repeat(64),
        quant: "Q4_K_M".into(),
        sharded: false,
      }],
      None,
      None,
    );
    save(&dir, std::slice::from_ref(&m)).unwrap();
    assert_eq!(load(&dir)[0].id, m.id);
  }

  /// The official Strata repository's tree (as listed on Hugging Face): the builds are found with
  /// the newest version of each, and the draft layer, vision reader, Loop file and the PLE lookup
  /// table are not offered as models.
  #[test]
  fn strata_builds_are_the_newest_of_each() {
    let f =
      |p: &str, size: u64| json!({"type":"file","path":p,"size":9,"lfs":{"oid":"ab","size":size}});
    let tree = json!([
      f("Qwen4-35B-A3B-Compact.strata", 11),
      f("Qwen4-35B-A3B-Compact-v3.strata", 12),
      f("Qwen4-35B-A3B-Balanced.strata", 22),
      f("Qwen4-35B-A3B-Balanced-v3.strata", 23),
      f("Qwen4-35B-A3B-Ultra.strata", 28),
      f("Qwen4-35B-A3B-MTP.strata", 1),
      f("Qwen4-35B-A3B-MTP-ptq-e45bb9529f2e.strata", 1),
      f("Qwen4-35B-A3B-Vision.strata", 1),
      f("Qwen4-35B-A3B-PLE-Q4.gguf", 11),
      f("Qwen4-35B-A3B-Loop.safetensors", 1)
    ]);
    let builds = parse_strata_builds(&tree);
    assert_eq!(
      builds.iter().map(|b| (b.quant.as_str(), b.path.as_str())).collect::<Vec<_>>(),
      [
        ("Compact", "Qwen4-35B-A3B-Compact-v3.strata"),
        ("Balanced", "Qwen4-35B-A3B-Balanced-v3.strata"),
        ("Ultra", "Qwen4-35B-A3B-Ultra.strata")
      ]
    );
    // The model built from them goes to Strata, launchable (known family), nothing to download.
    let repo = HfRepo {
      repo: "strata-engine/Qwen4-35B-A3B-Strata".into(),
      engine: Engine::Strata,
      ..plain_repo("x/y")
    };
    let m = model_from_hf(&repo, &builds, None, None);
    assert_eq!((m.engine, m.strata_family.as_deref()), (Engine::Strata, Some("qwen4-35b-a3b")));
    assert_eq!(
      m.quants.iter().map(|q| q.id.as_str()).collect::<Vec<_>>(),
      ["Compact", "Balanced", "Ultra"]
    );
    assert_eq!((m.total_params_b, m.active_params_b), (35.0, 3.0));
    assert!(m.quants.iter().all(|q| q.sha256.is_empty() && q.parts.is_empty()));
  }

  /// An MLX checkpoint keeps weights, config and tokenizer, and drops README, images and Python
  /// code; it is refused without weights or without config.json; unsafe paths never get in.
  #[test]
  fn mlx_checkpoint_files() {
    let f = |p: &str, size: u64| json!({"type":"file","path":p,"size":size});
    let lfs =
      |p: &str, size: u64| json!({"type":"file","path":p,"size":9,"lfs":{"oid":"cd","size":size}});
    let tree = json!([
      f("config.json", 700),
      f("tokenizer.json", 9000),
      f("tokenizer_config.json", 800),
      lfs("model.safetensors", 4_000_000_000),
      f("model.safetensors.index.json", 500),
      f("README.md", 5),
      f("modeling_custom.py", 5),
      lfs("assets/cat.png", 5),
      f("../evil.json", 5)
    ]);
    let parts = parse_mlx_parts(&tree).unwrap();
    let names: Vec<&str> = parts.iter().map(|p| p.path.as_str()).collect();
    assert_eq!(
      names,
      [
        "config.json",
        "tokenizer.json",
        "tokenizer_config.json",
        "model.safetensors",
        "model.safetensors.index.json"
      ]
    );
    assert_eq!(parts[3].sha256, "cd");
    assert!(parts[0].sha256.is_empty(), "plain files have no SHA-256, only a size");
    assert!(parse_mlx_parts(&json!([f("config.json", 5)])).is_none(), "no weights");
    assert!(parse_mlx_parts(&json!([lfs("model.safetensors", 5)])).is_none(), "no config.json");
  }

  /// MLX model entry: one quant with all parts, KV geometry from config.json (text_config for
  /// vision models), precision label from the name.
  #[test]
  fn mlx_model_entry() {
    let repo = HfRepo {
      repo: "mlx-community/Qwen3-8B-4bit".into(),
      engine: Engine::Omlx,
      parts: vec![
        Part { path: "config.json".into(), size_bytes: 10, sha256: String::new() },
        Part { path: "model.safetensors".into(), size_bytes: 4_600_000_000, sha256: "ab".into() },
      ],
      params_b: 8.2,
      ..plain_repo("x/y")
    };
    let cfg = json!({"text_config": {"num_hidden_layers": 36, "num_attention_heads": 32, "num_key_value_heads": 8, "hidden_size": 4096, "max_position_embeddings": 40960}});
    let m = model_from_hf(&repo, &[], None, Some(&cfg));
    assert_eq!(m.engine, Engine::Omlx);
    assert_eq!(m.arch, Arch { layers: 36, kv_heads: 8, head_dim: 128, max_context: 40960 });
    assert!(!m.arch_estimated);
    assert_eq!(
      (m.quants.len(), m.quants[0].id.as_str(), m.quants[0].size_bytes),
      (1, "4bit", 4_600_000_010)
    );
    assert_eq!(m.quants[0].parts.len(), 2);
    assert_eq!(m.total_params_b, 8.2);
    assert_eq!(mlx_label("a/Model-bf16"), "bf16");
    assert_eq!(mlx_label("a/Model"), "mlx");
  }

  /// Parameter counts from names: the total, never the active-parameter tag.
  #[test]
  fn parameters_from_names() {
    assert_eq!(params_from_name("Qwen4-35B-A3B-Strata"), 35.0);
    assert_eq!(params_from_name("Llama-3.2-1B-Instruct"), 1.0);
    assert_eq!(params_from_name("gemma-3-27b-it"), 27.0);
    assert_eq!(params_from_name("no-size-here"), 0.0);
  }

  /// Read-only check against the real Hugging Face API (network needed): the official Strata
  /// repository is routed to Strata with its builds, an MLX checkpoint to oMLX with its files, and
  /// a GGUF to llama.cpp: `cargo test live_routing -- --ignored --nocapture`.
  #[tokio::test]
  #[ignore]
  async fn live_routing() {
    let strata = inspect("strata-engine/Qwen4-35B-A3B-Strata").await.unwrap();
    println!(
      "strata: {:?} builds {:?}",
      strata.engine,
      strata.files.iter().map(|f| (&f.quant, f.size_bytes)).collect::<Vec<_>>()
    );
    assert_eq!(strata.engine, Engine::Strata);
    assert!(strata.files.len() >= 3);

    let mlx = inspect("mlx-community/Qwen3-0.6B-4bit").await.unwrap();
    println!(
      "mlx: {:?} {} files {} bytes params {}",
      mlx.engine,
      mlx.parts.len(),
      mlx.parts.iter().map(|p| p.size_bytes).sum::<u64>(),
      mlx.params_b
    );
    assert_eq!(mlx.engine, Engine::Omlx);
    assert!(mlx.parts.iter().any(|p| p.path == "config.json"));
    let cfg = remote_config(&mlx).await;
    println!("mlx arch: {:?}", cfg.as_ref().and_then(arch_from_config));

    let gguf = inspect("unsloth/Qwen3-0.6B-GGUF").await.unwrap();
    println!("gguf: {:?} supported={} arch={:?}", gguf.engine, gguf.arch_supported, gguf.gguf_arch);
    assert_eq!(gguf.engine, Engine::LlamaCpp);
    assert!(gguf.arch_supported);
  }

  /// Scenario: the Strata model downloaded by an older build (stored as a llama.cpp model with a
  /// single GGUF "quant") must be recognised as a Strata model from its repository name, while an
  /// ordinary GGUF model, a local file and an already-correct entry are left alone.
  #[test]
  fn stale_engine_is_detected_from_the_repository() {
    let stale = |repo: &str, local: Option<&str>, engine: Engine| {
      let mut m = model_from_hf(
        &plain_repo(repo),
        &[HfFile {
          path: "A-Q4.gguf".into(),
          size_bytes: 1_000_000_000,
          sha256: "a".repeat(64),
          quant: "Q4".into(),
          sharded: false,
        }],
        None,
        None,
      );
      m.engine = engine;
      m.local_path = local.map(str::to_owned);
      m
    };
    assert_eq!(
      effective_engine(&stale("strata-engine/Qwen4-35B-A3B-Strata", None, Engine::LlamaCpp)),
      Engine::Strata
    );
    assert_eq!(
      effective_engine(&stale("unsloth/Qwen3-8B-GGUF", None, Engine::LlamaCpp)),
      Engine::LlamaCpp
    );
    assert_eq!(
      effective_engine(&stale(
        "strata-engine/Qwen4-35B-A3B-Strata",
        Some("/x/y.gguf"),
        Engine::LlamaCpp
      )),
      Engine::LlamaCpp,
      "a file the user imported stays on llama.cpp"
    );
    assert_eq!(effective_engine(&stale("mlx-community/X-4bit", None, Engine::Omlx)), Engine::Omlx);
  }

  /// The exact entry an older build wrote for the Strata repository (copied from a real
  /// `custom.json`: no `engine` field, a single GGUF "quant" that is only Strata's lookup table).
  const STALE_ENTRY: &str = r#"{"models":[{"id":"hf-strata-engine-qwen4-35b-a3b-strata","name":"Qwen4-35B-A3B PLE (IQ4_NL)","developer":"strata-engine",
    "license":{"id":"apache-2.0","requires_acceptance":false},"total_params_b":20.5,"active_params_b":20.5,"capabilities":[],"tool_tested":false,"editorial_rank":0,
    "source":{"repo":"strata-engine/Qwen4-35B-A3B-Strata","revision":"7075570aadec5c33168c9295521d032bc2b83c48"},
    "arch":{"layers":36,"kv_heads":8,"head_dim":128,"max_context":32768},
    "quants":[{"id":"Q4","bits":4,"file":"Qwen4-35B-A3B-PLE-Q4.gguf","size_bytes":11520226288,"sha256":"2d98fe1c307fa80497dfc5e10ac47afddee0154a210f420431fe51831cda2c60"}],
    "custom":true,"arch_estimated":true,"local_path":null}]}"#;

  /// Scenario (the reported bug): the Strata model saved by the earlier build still loads, it is
  /// recognised as a Strata model (so it is started with Strata instead of llama.cpp, which fails
  /// with "unknown model architecture: strata-ple"), and the file inside it really is an
  /// architecture the pinned llama.cpp cannot load.
  #[test]
  fn the_reported_strata_model_is_routed_to_strata() {
    let file: CustomFile =
      serde_json::from_str(STALE_ENTRY).expect("the old format must keep loading");
    let m = &file.models[0];
    assert_eq!(m.engine, Engine::LlamaCpp, "stored without an engine, it defaults to llama.cpp");
    assert_eq!(effective_engine(m), Engine::Strata);
    assert!(!engines::llama_supports("strata-ple"), "this is why llama.cpp could never start it");
  }

  /// Real-network check of the whole repair (network needed): rebuilding the reported entry from
  /// its repository gives a Strata model with launchable builds and no stray GGUF quant:
  /// `cargo test live_stale_repair -- --ignored --nocapture`.
  #[tokio::test]
  #[ignore]
  async fn live_stale_repair() {
    let stale: CustomFile = serde_json::from_str(STALE_ENTRY).unwrap();
    let fresh = build_from_hf(&stale.models[0].source.repo, &[]).await.unwrap();
    println!(
      "{} engine={:?} family={:?} builds={:?}",
      fresh.id,
      fresh.engine,
      fresh.strata_family,
      fresh.quants.iter().map(|q| (&q.id, q.size_bytes)).collect::<Vec<_>>()
    );
    assert_eq!(fresh.id, stale.models[0].id, "the repaired entry replaces the old one");
    assert_eq!(fresh.engine, Engine::Strata);
    assert_eq!(fresh.strata_family.as_deref(), Some("qwen4-35b-a3b"));
    assert_eq!(
      fresh.quants.iter().map(|q| q.id.as_str()).collect::<Vec<_>>(),
      ["Compact", "Balanced", "Ultra"]
    );
  }
}
