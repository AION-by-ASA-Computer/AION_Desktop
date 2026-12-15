//! Discovery of every model on Hugging Face that can run on this computer, whatever its engine.
//!
//! Role: the curated catalog is a short, tested list; Hugging Face hosts hundreds of thousands of
//! GGUF repositories, plus MLX checkpoints (oMLX) and Strata packs. This module lets the user browse them (trending, most downloaded, most
//! liked, recently updated, or searched by name) and tells, for each one, how well it would run
//! on the detected hardware, so "what can I run?" has an answer without reading model cards.
//!
//! How the fit is known before downloading anything: the Hugging Face listing includes each
//! repository's GGUF metadata (parameter count, architecture, trained context). From the
//! parameters we derive the size of each standard quantization (bits per weight x parameters),
//! guess the KV-cache geometry from the model size, and run the same recommender used for the
//! curated catalog. These are estimates and the UI says so; opening a model reads the real file
//! sizes and the GGUF header ([`assess_repo`]) and recomputes everything exactly.
//!
//! Each card also says which engine the model needs ([`engines::route`]) and whether it can run
//! here: a GGUF whose architecture the pinned llama.cpp does not know is flagged instead of being
//! offered (it would crash at load time), and an MLX model is flagged on a computer without Apple
//! Silicon. The user can still see them; "only what runs here" hides them.
//!
//! Security: the WebView passes a pagination cursor back to the shell, which would otherwise be a
//! way to make the shell fetch any URL. Cursors are therefore validated to be Hugging Face
//! listing URLs before being used ([`valid_cursor`]).
//!
//! Used by: `models_hf_browse` and `models_hf_assess` (commands below), called from the Discover
//! tab of the Models screen.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};

use super::catalog::{Arch, License, Model, Quant, Source};
use super::engines::{self, Engine, Format, RepoSignals};
use super::hardware::Hardware;
use super::recommend::{self, Fit, Placement};
use super::{CatalogEntry, ModelsState, custom, download, hardware_snapshot};

/// Repositories requested per Hugging Face page.
const PAGE_SIZE: usize = 40;
/// Pages scanned for one UI request when filtering to models that fit: bounds the work and the
/// number of requests even if the hardware is so small that few models qualify.
const MAX_PAGES: usize = 6;
/// A request stops scanning once it has this many cards to show.
const WANT_CARDS: usize = 24;

/// Order of the listing.
#[derive(Debug, Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Sort {
  #[default]
  Trending,
  Downloads,
  Likes,
  Recent,
}

impl Sort {
  fn api(self) -> &'static str {
    match self {
      Sort::Trending => "trendingScore",
      Sort::Downloads => "downloads",
      Sort::Likes => "likes",
      Sort::Recent => "lastModified",
    }
  }
}

/// Which family of repositories a listing shows. Each one is served by a different engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Listing {
  /// GGUF models (llama.cpp).
  #[default]
  Gguf,
  /// MLX checkpoints (oMLX, Apple Silicon).
  Mlx,
  /// Strata packs (Strata).
  Strata,
}

/// Estimated outcome of running a model on this computer.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Estimate {
  pub fit: Fit,
  /// Quantization the recommender would pick, `None` when the model does not fit.
  pub quant: Option<String>,
  pub size_bytes: Option<u64>,
  pub context_tokens: Option<u64>,
  pub tokens_per_s: Option<f64>,
  pub placement: Option<Placement>,
  /// The speed used a generic memory bandwidth.
  pub approximate: bool,
}

/// One repository in the listing.
#[derive(Debug, Clone, Serialize)]
pub struct HfCard {
  pub repo: String,
  pub name: String,
  pub developer: String,
  pub downloads: u64,
  pub likes: u64,
  /// ISO timestamp of the last update, as Hugging Face reports it.
  pub updated: String,
  pub license: String,
  /// Needs a Hugging Face account and accepted terms: not downloadable from the app yet.
  pub gated: bool,
  pub params_b: f64,
  pub active_params_b: f64,
  pub moe: bool,
  pub architecture: String,
  /// Longest context the model was trained for.
  pub context_length: Option<u64>,
  pub capabilities: Vec<String>,
  pub estimate: Estimate,
  /// Engine the model needs and its file format.
  pub engine: Engine,
  pub format: Format,
  /// False for a GGUF whose architecture the pinned llama.cpp cannot load.
  pub arch_supported: bool,
  /// The engine exists for this computer and can load the model: what "runs here" means.
  pub runnable_here: bool,
}

/// One page of results.
#[derive(Debug, Serialize)]
pub struct BrowsePage {
  pub items: Vec<HfCard>,
  /// Pass back to get the next page; `None` at the end.
  pub next_cursor: Option<String>,
  /// How many repositories were examined (some are filtered out), for the UI's progress text.
  pub scanned: usize,
}

// --- estimation -----------------------------------------------------------------------------

/// Standard quantizations and their effective bits per weight (llama.cpp `k-quants` averages,
/// including the higher-precision tensors mixed in).
const QUANT_BITS: [(&str, u32, f64); 6] = [
  ("Q2_K", 2, 3.0),
  ("Q3_K_M", 3, 3.9),
  ("Q4_K_M", 4, 4.85),
  ("Q5_K_M", 5, 5.7),
  ("Q6_K", 6, 6.6),
  ("Q8_0", 8, 8.5),
];

/// Typical (parameters in billions -> layer count) points of today's dense models, used to
/// guess the KV-cache size of a model whose header has not been read.
const LAYERS_BY_SIZE: [(f64, f64); 7] =
  [(0.5, 24.0), (1.0, 16.0), (3.0, 28.0), (8.0, 32.0), (14.0, 40.0), (32.0, 64.0), (70.0, 80.0)];

/// Guesses the KV geometry from the parameter count: layers interpolated between known points,
/// 8 KV heads of 128 dimensions (the common grouped-query layout).
pub fn estimate_arch(params_b: f64, context: Option<u64>) -> Arch {
  let layers = match LAYERS_BY_SIZE.iter().position(|(p, _)| *p >= params_b) {
    None => 96.0,
    Some(0) => LAYERS_BY_SIZE[0].1,
    Some(i) => {
      let (p0, l0) = LAYERS_BY_SIZE[i - 1];
      let (p1, l1) = LAYERS_BY_SIZE[i];
      l0 + (l1 - l0) * (params_b - p0) / (p1 - p0)
    }
  };
  Arch {
    layers: layers.round() as u64,
    kv_heads: 8,
    head_dim: 128,
    max_context: context.unwrap_or(32_768),
  }
}

/// Builds a throw-away model whose quantizations have estimated sizes, to feed the recommender.
fn synthetic_model(params_b: f64, active_b: f64, context: Option<u64>) -> Model {
  Model {
    id: "estimate".into(),
    name: "estimate".into(),
    developer: String::new(),
    license: License { id: String::new(), requires_acceptance: false },
    total_params_b: params_b,
    active_params_b: active_b,
    capabilities: Vec::new(),
    tool_tested: false,
    editorial_rank: 0,
    source: Source { repo: String::new(), revision: String::new() },
    arch: estimate_arch(params_b, context),
    quants: QUANT_BITS
      .iter()
      .map(|(id, bits, bpw)| Quant {
        id: (*id).into(),
        bits: *bits,
        file: String::new(),
        size_bytes: (params_b * 1e9 * bpw / 8.0) as u64,
        sha256: String::new(),
        parts: Vec::new(),
      })
      .collect(),
    custom: true,
    arch_estimated: true,
    local_path: None,
    engine: Engine::LlamaCpp,
    strata_family: None,
  }
}

/// Estimated fit of a model with these parameters on this hardware.
pub fn estimate(hw: &Hardware, params_b: f64, active_b: f64, context: Option<u64>) -> Estimate {
  let model = synthetic_model(params_b, active_b, context);
  let rec = recommend::recommend_model(hw, &model, &|_, _| false);
  let chosen =
    rec.chosen_quant.as_ref().and_then(|id| rec.quants.iter().find(|q| &q.quant_id == id));
  Estimate {
    fit: rec.fit,
    quant: rec.chosen_quant.clone(),
    size_bytes: chosen.map(|q| q.size_bytes),
    context_tokens: chosen.and_then(|q| q.context_tokens),
    tokens_per_s: chosen.and_then(|q| q.est_tokens_per_s),
    placement: chosen.and_then(|q| q.placement),
    approximate: chosen.is_none_or(|q| q.speed_approximate),
  }
}

/// Active parameters from a name like `Qwen3-30B-A3B` or `...-a3b-...` (mixture of experts
/// advertise them this way). `None` for dense models.
pub fn active_params_from_name(name: &str) -> Option<f64> {
  let lower = name.to_ascii_lowercase();
  let bytes = lower.as_bytes();
  for (i, _) in lower.match_indices('a') {
    // Must start a token ("-a3b", "_a3b", " a3b") and be followed by digits and a 'b'.
    if i > 0 && bytes[i - 1].is_ascii_alphanumeric() {
      continue;
    }
    let rest = &lower[i + 1..];
    let num: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    if !num.is_empty() && rest[num.len()..].starts_with('b') {
      if let Ok(v) = num.parse::<f64>() {
        return Some(v);
      }
    }
  }
  None
}

// --- listing --------------------------------------------------------------------------------

/// Query fields requested from Hugging Face (everything a card shows, nothing heavier: the
/// chat template and file lists are left out on purpose).
const EXPAND: &str = "expand%5B%5D=gguf&expand%5B%5D=safetensors&expand%5B%5D=library_name&expand%5B%5D=downloads&expand%5B%5D=likes&expand%5B%5D=tags&expand%5B%5D=gated&expand%5B%5D=lastModified";

/// URL of the first page for a listing.
pub fn list_url(base: &str, sort: Sort, search: &str, listing: Listing) -> String {
  let q: String = search
    .chars()
    .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
    .collect();
  // Hugging Face tags select the family; Strata packs are not text-generation-tagged consistently.
  let filter = match listing {
    Listing::Gguf => "filter=gguf&pipeline_tag=text-generation",
    Listing::Mlx => "filter=mlx&pipeline_tag=text-generation",
    Listing::Strata => "filter=strata",
  };
  let mut url = format!(
    "{}/api/models?{filter}&sort={}&direction=-1&limit={PAGE_SIZE}&{EXPAND}",
    base.trim_end_matches('/'),
    sort.api()
  );
  if !q.trim().is_empty() {
    url.push_str(&format!("&search={}", q.trim().replace(' ', "+")));
  }
  url
}

/// A cursor is only accepted when it is a Hugging Face model-listing URL: otherwise the WebView
/// could point the shell at an arbitrary address.
pub fn valid_cursor(base: &str, cursor: &str) -> bool {
  cursor.starts_with(&format!("{}/api/models?", base.trim_end_matches('/')))
    && !cursor.contains(char::is_whitespace)
}

/// The URL in a `Link: <...>; rel="next"` header.
pub fn next_link(header: &str) -> Option<String> {
  header.split(',').find(|part| part.contains("rel=\"next\"")).and_then(|part| {
    let start = part.find('<')? + 1;
    let end = part.find('>')?;
    Some(part[start..end].to_owned())
  })
}

/// Builds a card from one entry of the listing. `None` for repositories without usable metadata
/// (no parameter count, or too small to be a language model).
pub fn card_from_listing(hw: &Hardware, v: &Value) -> Option<HfCard> {
  let repo = v["id"].as_str()?.to_owned();
  let gguf = &v["gguf"];
  let name = repo.rsplit('/').next().unwrap_or(&repo).to_owned();
  let tags: Vec<String> = v["tags"]
    .as_array()
    .map(|l| l.iter().filter_map(|t| t.as_str().map(str::to_owned)).collect())
    .unwrap_or_default();
  let architecture = gguf["architecture"].as_str().unwrap_or("").to_owned();

  // The engine decides where the parameter count comes from: GGUF metadata, safetensors metadata,
  // or the name (a Strata repository's GGUF is only a lookup table, so its count means nothing).
  let route = engines::route(&RepoSignals {
    repo: &repo,
    tags: &tags,
    files: &[],
    gguf_arch: (!architecture.is_empty()).then_some(architecture.as_str()),
    library: v["library_name"].as_str(),
  });
  let params_b = match route.engine {
    Engine::LlamaCpp => gguf["total"].as_f64()? / 1e9,
    Engine::Omlx => v["safetensors"]["total"]
      .as_f64()
      .map(|t| t / 1e9)
      .filter(|p| *p > 0.0)
      .unwrap_or_else(|| custom::params_from_name(&name)),
    Engine::Strata => custom::params_from_name(&name),
  };
  if params_b < 0.3 {
    return None;
  }
  let t: Vec<&str> = tags.iter().map(String::as_str).collect();
  let active = active_params_from_name(&name).filter(|a| *a < params_b);
  let moe = active.is_some() || t.contains(&"moe") || architecture.contains("moe");
  let active_params_b = active.unwrap_or(params_b);
  let lower = name.to_ascii_lowercase();
  let mut capabilities = Vec::new();
  if t.iter().any(|t| matches!(*t, "function-calling" | "tool-use" | "tools")) {
    capabilities.push("tools".to_owned());
  }
  if t.contains(&"reasoning") || lower.contains("thinking") || lower.contains("-r1") {
    capabilities.push("reasoning".to_owned());
  }
  let context_length = gguf["context_length"].as_u64();
  Some(HfCard {
    developer: repo.split('/').next().unwrap_or("").to_owned(),
    name,
    downloads: v["downloads"].as_u64().unwrap_or(0),
    likes: v["likes"].as_u64().unwrap_or(0),
    updated: v["lastModified"].as_str().unwrap_or("").to_owned(),
    license: t.iter().find_map(|t| t.strip_prefix("license:")).unwrap_or("unknown").to_owned(),
    gated: !v["gated"].is_null() && v["gated"] != false,
    params_b: (params_b * 10.0).round() / 10.0,
    active_params_b: (active_params_b * 10.0).round() / 10.0,
    moe,
    architecture,
    context_length,
    capabilities,
    estimate: estimate(hw, params_b, active_params_b, context_length),
    engine: route.engine,
    format: route.format,
    arch_supported: route.arch_supported,
    runnable_here: route.arch_supported
      && route.engine.supported_on(std::env::consts::OS, std::env::consts::ARCH),
    repo,
  })
}

/// Fetches pages until enough cards were collected (or the budget of pages is spent).
async fn browse(
  hw: &Hardware,
  sort: Sort,
  search: &str,
  only_fitting: bool,
  listing: Listing,
  cursor: Option<String>,
) -> Result<BrowsePage, String> {
  let base = download::endpoint();
  let base = base.trim_end_matches('/');
  let mut url = match cursor {
    Some(c) if valid_cursor(base, &c) => c,
    Some(_) => return Err("invalid cursor".into()),
    None => list_url(base, sort, search, listing),
  };
  let client = custom::client()?;
  let mut items = Vec::new();
  let mut scanned = 0;
  let mut next = None;
  for _ in 0..MAX_PAGES {
    let resp =
      client.get(&url).send().await.map_err(|e| format!("Hugging Face unreachable: {e}"))?;
    if !resp.status().is_success() {
      return Err(format!("Hugging Face answered HTTP {}", resp.status().as_u16()));
    }
    let link =
      resp.headers().get(reqwest::header::LINK).and_then(|h| h.to_str().ok()).and_then(next_link);
    let page: Value =
      resp.json().await.map_err(|e| format!("unexpected answer from Hugging Face: {e}"))?;
    let list = page.as_array().cloned().unwrap_or_default();
    scanned += list.len();
    items.extend(
      list
        .iter()
        .filter_map(|v| card_from_listing(hw, v))
        .filter(|c| !only_fitting || (c.estimate.fit != Fit::NotSuitable && c.runnable_here)),
    );
    next = link;
    match &next {
      Some(n) if items.len() < WANT_CARDS => url = n.clone(),
      _ => break,
    }
  }
  Ok(BrowsePage { items, next_cursor: next, scanned })
}

/// Command `models_hf_browse`: one page of repositories of the chosen family (GGUF by default)
/// with their estimated fit and the engine each needs. With `only_fitting` the shell keeps
/// scanning pages until it has enough models that fit and can run on this computer.
#[tauri::command]
pub async fn models_hf_browse(
  app: AppHandle,
  state: State<'_, ModelsState>,
  sort: Option<Sort>,
  search: Option<String>,
  only_fitting: Option<bool>,
  listing: Option<Listing>,
  cursor: Option<String>,
) -> Result<BrowsePage, String> {
  let hw = hardware_snapshot(&app, &state, false).await?;
  browse(
    &hw,
    sort.unwrap_or_default(),
    search.as_deref().unwrap_or(""),
    only_fitting.unwrap_or(false),
    listing.unwrap_or_default(),
    cursor,
  )
  .await
}

// --- exact assessment of one repository -----------------------------------------------------

/// Everything the UI needs to show a repository's real files and download one.
#[derive(Serialize)]
pub struct HfAssessment {
  /// Catalog-shaped entry (id, license, recommendation per quantization) computed from the
  /// real file sizes and the GGUF header. Not stored until the user adds a file.
  pub entry: CatalogEntry,
  /// File of each quantization, to pass to `models_custom_add_hf`.
  pub files: Vec<AssessedFile>,
  pub gated: bool,
  /// Engine the model needs, and whether it can load it (see [`engines::route`]).
  pub engine: Engine,
  pub arch_supported: bool,
  /// `general.architecture` of a GGUF, to explain why llama.cpp cannot load it.
  pub architecture: Option<String>,
  /// The engine exists for this computer and loads the model.
  pub runnable_here: bool,
  /// AION knows how to launch it (always true except Strata families it has no recipe for).
  pub launchable: bool,
}

#[derive(Serialize)]
pub struct AssessedFile {
  pub quant_id: String,
  pub path: String,
}

/// Command `models_hf_assess`: lists the repository's real files and how each would run here, and
/// which engine it needs. Multi-file (sharded) GGUF models are left out until supported; an MLX
/// checkpoint is one entry made of all its files; Strata packs are one entry per build.
#[tauri::command]
pub async fn models_hf_assess(
  app: AppHandle,
  state: State<'_, ModelsState>,
  repo: String,
) -> Result<HfAssessment, String> {
  let hw = hardware_snapshot(&app, &state, false).await?;
  let info = custom::inspect(&repo).await?;
  let files: Vec<custom::HfFile> = info.files.iter().filter(|f| !f.sharded).cloned().collect();
  if files.is_empty() && info.parts.is_empty() {
    return Err("this repository only has multi-file models, which are not supported yet".into());
  }
  // GGUF: the smallest file is enough to read the layout and the cheapest to fetch. MLX: the small
  // config.json. Strata: nothing to read (its packs carry no readable geometry).
  let (header, config) = match info.engine {
    Engine::LlamaCpp => {
      let smallest = files.iter().min_by_key(|f| f.size_bytes).expect("files is not empty");
      (custom::remote_header(&info, smallest).await, None)
    }
    Engine::Omlx => (None, custom::remote_config(&info).await),
    Engine::Strata => (None, None),
  };
  let model = custom::model_from_hf(&info, &files, header.as_ref(), config.as_ref());
  let dir = super::models_dir(&app)?;
  // A Strata model only counts as installed once it was added to the list, never when previewing.
  let rec = recommend::recommend_model(&hw, &model, &|m, q| {
    m.engine != Engine::Strata && download::is_installed(&dir, m, q)
  });
  let assessed = match info.engine {
    Engine::Omlx => model
      .quants
      .iter()
      .map(|q| AssessedFile { quant_id: q.id.clone(), path: String::new() })
      .collect(),
    _ => model
      .quants
      .iter()
      .filter_map(|q| {
        files
          .iter()
          .find(|f| f.path.rsplit('/').next() == Some(q.file.as_str()) || f.path == q.file)
          .map(|f| AssessedFile { quant_id: q.id.clone(), path: f.path.clone() })
      })
      .collect(),
  };
  let architecture =
    header.as_ref().map(|h| h.architecture.clone()).or_else(|| info.gguf_arch.clone());
  // The listing's architecture is authoritative for the routing; the header can only confirm it.
  let arch_supported = info.arch_supported
    && architecture
      .as_deref()
      .is_none_or(|a| info.engine != Engine::LlamaCpp || engines::llama_supports(a));
  Ok(HfAssessment {
    gated: info.gated,
    engine: info.engine,
    runnable_here: arch_supported
      && info.engine.supported_on(std::env::consts::OS, std::env::consts::ARCH),
    launchable: info.engine != Engine::Strata || model.strata_family.is_some(),
    architecture,
    arch_supported,
    entry: CatalogEntry { model, recommendation: rec },
    files: assessed,
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::models::hardware::{Backend, Finetune, Gpu};
  use serde_json::json;

  /// A 24 GB Apple Silicon Mac with published bandwidth, as in the recommender tests.
  fn mac() -> Hardware {
    Hardware {
      os: "macos".into(),
      arch: "aarch64".into(),
      cpu_name: "Apple M4 Pro".into(),
      physical_cores: Some(12),
      ram_total_bytes: 24 << 30,
      ram_available_bytes: 16 << 30,
      gpus: vec![Gpu {
        name: "Apple M4 Pro".into(),
        backend: Backend::Metal,
        unified: true,
        vram_total_bytes: None,
        vram_free_bytes: None,
        bandwidth_gbps: Some(273.0),
        bandwidth_approx: false,
      }],
      backend: Backend::Metal,
      disk_free_bytes: 500 << 30,
      models_dir: std::path::PathBuf::new(),
      cpu_bandwidth_gbps: Some(273.0),
      finetune: Finetune { eligible: true, code: "ok".into() },
      warnings: Vec::new(),
    }
  }

  #[test]
  fn reads_active_parameters_from_names() {
    assert_eq!(active_params_from_name("Qwen3-30B-A3B-Instruct-2507-GGUF"), Some(3.0));
    assert_eq!(active_params_from_name("gpt-oss-120b-a5.1b"), Some(5.1));
    assert_eq!(active_params_from_name("Llama-3.1-8B-Instruct"), None);
    assert_eq!(active_params_from_name("Phi-4-mini"), None, "an 'a' inside a word is not a marker");
  }

  #[test]
  fn arch_guess_grows_with_size() {
    assert_eq!(estimate_arch(8.0, None).layers, 32);
    assert!(estimate_arch(20.0, None).layers > 40 && estimate_arch(20.0, None).layers < 64);
    assert_eq!(estimate_arch(405.0, Some(131_072)).layers, 96);
    assert_eq!(estimate_arch(8.0, Some(131_072)).max_context, 131_072);
  }

  /// Scenario: on a 24 GB Mac an 8B model runs well, a 70B one does not fit at all.
  #[test]
  fn estimates_fit_by_size() {
    let hw = mac();
    let small = estimate(&hw, 8.2, 8.2, Some(40_960));
    assert_eq!(small.fit, Fit::Good);
    assert!(small.quant.is_some() && small.tokens_per_s.unwrap() > 10.0);
    let huge = estimate(&hw, 70.0, 70.0, None);
    assert_eq!(huge.fit, Fit::NotSuitable);
    assert!(huge.quant.is_none());
    // A 30B mixture of experts reads only 3B per token: faster than a dense 30B.
    let moe = estimate(&hw, 30.5, 3.0, None);
    let dense = estimate(&hw, 30.5, 30.5, None);
    if let (Some(a), Some(b)) = (moe.tokens_per_s, dense.tokens_per_s) {
      assert!(a > b);
    }
  }

  #[test]
  fn builds_a_card_from_a_listing_entry() {
    let hw = mac();
    let v = json!({"id":"unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF","downloads":1234,"likes":56,"gated":false,
      "lastModified":"2026-12-01T00:00:00.000Z","tags":["gguf","moe","license:apache-2.0","function-calling"],
      "gguf":{"total":30532122624u64,"architecture":"qwen3moe","context_length":262144}});
    let c = card_from_listing(&hw, &v).unwrap();
    assert_eq!(c.developer, "unsloth");
    assert!(c.moe && c.active_params_b == 3.0 && c.params_b == 30.5);
    assert_eq!(c.license, "apache-2.0");
    assert_eq!(c.capabilities, vec!["tools"]);
    assert!(!c.gated);
    // Without parameter metadata or tiny: ignored.
    assert!(card_from_listing(&hw, &json!({"id":"a/b","gguf":{}})).is_none());
    assert!(card_from_listing(&hw, &json!({"id":"a/b","gguf":{"total":1000}})).is_none());
    // Gated repositories are flagged.
    let g =
      card_from_listing(&hw, &json!({"id":"a/b","gated":"auto","gguf":{"total":8e9}})).unwrap();
    assert!(g.gated);
  }

  /// Scenario: only Hugging Face listing URLs are accepted as pagination cursors.
  #[test]
  fn cursors_are_restricted() {
    let base = "https://huggingface.co";
    assert!(valid_cursor(base, "https://huggingface.co/api/models?filter=gguf&cursor=abc"));
    assert!(!valid_cursor(base, "https://evil.example/api/models?x=1"));
    assert!(!valid_cursor(base, "https://huggingface.co.evil.example/api/models?x"));
    assert!(!valid_cursor(base, "http://127.0.0.1:8080/secret"));
    assert!(!valid_cursor(base, "https://huggingface.co/api/models?x=1 y"));
  }

  #[test]
  fn parses_link_header_and_urls() {
    let h = "<https://huggingface.co/api/models?filter=gguf&cursor=XYZ>; rel=\"next\"";
    assert_eq!(next_link(h).unwrap(), "https://huggingface.co/api/models?filter=gguf&cursor=XYZ");
    assert!(next_link("<https://x>; rel=\"prev\"").is_none());
    let u = list_url("https://huggingface.co/", Sort::Downloads, "qwen 3 <script>", Listing::Gguf);
    assert!(
      u.contains("sort=downloads")
        && u.contains("search=qwen+3+script")
        && u.contains("filter=gguf")
    );
    assert!(!u.contains('<'));
    // Each family is listed through its own Hugging Face tag.
    assert!(
      list_url("https://huggingface.co", Sort::Trending, "", Listing::Mlx).contains("filter=mlx")
    );
    assert!(
      list_url("https://huggingface.co", Sort::Trending, "", Listing::Strata)
        .contains("filter=strata")
    );
  }

  /// The listing says which engine each repository needs. The official Strata repository (whose
  /// GGUF is only a lookup table) goes to Strata, an MLX checkpoint to oMLX, a normal GGUF to
  /// llama.cpp, and a GGUF with an architecture the pinned llama.cpp lacks is flagged, not offered.
  #[test]
  fn cards_carry_their_engine() {
    let hw = mac();
    let strata = json!({"id":"strata-engine/Qwen4-35B-A3B-Strata","tags":["gguf","strata","moe","license:apache-2.0"],
      "gguf":{"total":20480395008u64,"architecture":"strata-ple"}});
    let c = card_from_listing(&hw, &strata).unwrap();
    assert_eq!((c.engine, c.format), (Engine::Strata, Format::Strata));
    // 35B total from the name, 3B active: not the 20B of the lookup table.
    assert_eq!((c.params_b, c.active_params_b, c.moe), (35.0, 3.0, true));

    let mlx = json!({"id":"mlx-community/Qwen3-8B-4bit","library_name":"mlx","tags":["mlx","safetensors"],"safetensors":{"total":8190735360u64}});
    let c = card_from_listing(&hw, &mlx).unwrap();
    assert_eq!((c.engine, c.format, c.params_b), (Engine::Omlx, Format::Mlx, 8.2));

    let ok = json!({"id":"unsloth/Qwen3-8B-GGUF","tags":["gguf"],"gguf":{"total":8e9,"architecture":"qwen3"}});
    let c = card_from_listing(&hw, &ok).unwrap();
    assert_eq!((c.engine, c.arch_supported), (Engine::LlamaCpp, true));
    assert!(c.runnable_here);

    let newer = json!({"id":"someone/New-9B-GGUF","tags":["gguf"],"gguf":{"total":9e9,"architecture":"brand-new-arch"}});
    let c = card_from_listing(&hw, &newer).unwrap();
    assert!(
      !c.arch_supported && !c.runnable_here,
      "an unknown architecture must not be offered as runnable"
    );
  }

  /// Smoke test against the real Hugging Face API and this machine's hardware (network needed):
  /// `cargo test live_listing -- --ignored --nocapture`.
  #[tokio::test]
  #[ignore]
  async fn live_listing() {
    let hw = crate::models::hardware::detect(&std::env::temp_dir());
    for (sort, only) in [(Sort::Trending, false), (Sort::Downloads, true)] {
      let page = browse(&hw, sort, "", only, Listing::Gguf, None).await.unwrap();
      println!(
        "--- {sort:?} only_fitting={only}: {} cards from {} scanned, next={}",
        page.items.len(),
        page.scanned,
        page.next_cursor.is_some()
      );
      for c in page.items.iter().take(8) {
        println!(
          "{:<55} {:>6.1}B {:?} {:?} {:?} tok/s",
          c.repo,
          c.params_b,
          c.estimate.fit,
          c.estimate.quant,
          c.estimate.tokens_per_s.map(|t| t.round())
        );
      }
      assert!(!page.items.is_empty());
    }
  }
}
