//! "Which model, which quantization, how fast, with how much context" for THIS computer.
//!
//! Role: the recommender behind the catalog screen's badges ("adatto al tuo PC" / "lento" /
//! "non adatto"). Each model has a ladder of quants (smallest to largest file) and for each
//! model we pick
//!   1. the largest quant that fits in memory, has room on disk and is estimated at
//!      >= [`TARGET_TOKENS_PER_S`] tokens/s;
//!   2. else the largest within 90% of the fastest quant that fits;
//!   3. else (no speed can be estimated) the smallest that fits.
//!
//! Models whose chosen quant reaches the target come first, then slower usable ones, then the
//! ones that do not fit; each group is ordered by the catalog's editorial rank.
//!
//! Everything here is a pure function of ([`Hardware`], [`Catalog`], installed files): no I/O,
//! so it is fully unit-tested. The speed model is an ESTIMATE (memory-bandwidth bound decode);
//! the UI must present it as such, and a measured benchmark after download can replace it later.

use serde::Serialize;

use super::catalog::{Catalog, Model, Quant};
use super::hardware::{Backend, Hardware};

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;

/// Decode speed below which a chat feels sluggish (a common rule of thumb for interactive use).
pub const TARGET_TOKENS_PER_S: f64 = 10.0;
/// Largest context we serve even when the model supports more: KV cache grows linearly and
/// quality drops long before 256K on small models.
pub const MAX_SERVED_CONTEXT: u64 = 131_072;
/// Smallest context we consider usable for an assistant with tools (system prompt + tool
/// definitions + history). A coding agent would need more; AION is a general assistant.
pub const MIN_SERVED_CONTEXT: u64 = 16_384;
/// Context depth at which speed is estimated: a "long conversation", not an empty one.
const SPEED_CONTEXT_DEPTH: u64 = 8_192;
/// Share of unified memory / system RAM we allow the model to use. macOS limits GPU-wired
/// memory to roughly two thirds to three quarters of RAM, and the OS and apps need the rest.
const RAM_USABLE_FRACTION: f64 = 0.70;
/// Share of dedicated VRAM we allow (display, driver and other apps use some).
const VRAM_USABLE_FRACTION: f64 = 0.90;
/// Fixed runtime overhead (compute buffers, llama-server itself) added to weights + KV cache.
const RUNTIME_OVERHEAD_BYTES: f64 = 0.6 * GIB;
/// Disk space always left free after a download.
const DISK_RESERVE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Fraction of the theoretical bandwidth that llama.cpp realistically achieves while decoding.
/// A calibration constant: to be replaced by measured values once AION benchmarks exist.
const GPU_EFFICIENCY: f64 = 0.65;
const CPU_EFFICIENCY: f64 = 0.55;
/// Generic system-RAM bandwidth when the CPU is not in our table (dual-channel DDR4/DDR5 laptop
/// or desktop, deliberately on the low side). Results using it are flagged as approximate.
const DEFAULT_CPU_BANDWIDTH_GBPS: f64 = 40.0;

/// How a quant runs on this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
  /// Everything in dedicated VRAM.
  Gpu,
  /// Everything in Apple unified memory.
  Unified,
  /// Part of the layers in VRAM, the rest in system RAM (slower).
  Hybrid,
  /// Everything in system RAM, CPU only.
  Cpu,
}

/// Suitability of a model on this computer (what the badge shows).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Fit {
  /// Chosen quant is estimated at >= 10 tokens/s.
  Good,
  /// Fits, but slower than the target (or speed unknown).
  Slow,
  /// No quant fits memory and disk.
  NotSuitable,
}

/// Assessment of one quant on this computer.
#[derive(Debug, Clone, Serialize)]
pub struct QuantAssessment {
  pub quant_id: String,
  pub size_bytes: u64,
  /// Memory + disk both OK.
  pub fits: bool,
  /// Why it does not fit: `memory` or `disk`. `None` when it fits.
  pub blocked_by: Option<&'static str>,
  pub placement: Option<Placement>,
  /// Context the computer can serve for this quant (tokens). `None` if memory is too small.
  pub context_tokens: Option<u64>,
  /// Total memory the quant needs at `context_tokens`.
  pub memory_needed_bytes: Option<u64>,
  /// Estimated decode speed. `None` when bandwidth is unknown.
  pub est_tokens_per_s: Option<f64>,
  /// True when the estimate used a generic bandwidth instead of the chip's published one.
  pub speed_approximate: bool,
  /// Already downloaded (file present with the exact expected size).
  pub installed: bool,
}

/// Recommendation for one model.
#[derive(Debug, Clone, Serialize)]
pub struct ModelRecommendation {
  pub model_id: String,
  pub fit: Fit,
  /// Id of the chosen quant, `None` when [`Fit::NotSuitable`].
  pub chosen_quant: Option<String>,
  /// All quants, smallest to largest, so the UI can show the ladder.
  pub quants: Vec<QuantAssessment>,
}

/// Memory pools the model can use on this computer.
struct Budget {
  /// Bytes available to the accelerator (VRAM, or the unified pool). 0 for CPU-only.
  accel_bytes: f64,
  /// Bytes of system RAM usable by CPU layers. 0 when unified (same pool as `accel_bytes`).
  host_bytes: f64,
  unified: bool,
  accel_bw: Option<f64>,
  host_bw: Option<f64>,
  has_accel: bool,
}

fn budget(hw: &Hardware) -> Budget {
  let ram = hw.ram_total_bytes as f64 * RAM_USABLE_FRACTION;
  match hw.gpu() {
    Some(g) if g.unified => Budget {
      accel_bytes: ram,
      host_bytes: 0.0,
      unified: true,
      accel_bw: g.bandwidth_gbps,
      host_bw: g.bandwidth_gbps,
      has_accel: true,
    },
    Some(g) => Budget {
      accel_bytes: g.vram_total_bytes.map_or(0.0, |v| v as f64 * VRAM_USABLE_FRACTION),
      host_bytes: ram,
      unified: false,
      accel_bw: g.bandwidth_gbps,
      host_bw: hw.cpu_bandwidth_gbps,
      has_accel: g.vram_total_bytes.is_some(),
    },
    None => Budget {
      accel_bytes: 0.0,
      host_bytes: ram,
      unified: false,
      accel_bw: None,
      host_bw: hw.cpu_bandwidth_gbps,
      has_accel: false,
    },
  }
}

/// Where a workload of `need` bytes can live given the memory budget, and the share of it that
/// runs on the accelerator (1.0 = all, 0.0 = CPU only). `None` when it fits nowhere.
fn place(b: &Budget, need: f64) -> Option<(Placement, f64)> {
  if b.unified {
    (need <= b.accel_bytes).then_some((Placement::Unified, 1.0))
  } else if b.has_accel && need <= b.accel_bytes {
    Some((Placement::Gpu, 1.0))
  } else if b.has_accel && need <= b.accel_bytes + b.host_bytes {
    // Partial offload: the share of the model that fits in VRAM runs on the GPU.
    Some((Placement::Hybrid, (b.accel_bytes / need).clamp(0.0, 1.0)))
  } else if !b.has_accel && need <= b.host_bytes {
    Some((Placement::Cpu, 0.0))
  } else {
    None
  }
}

/// How one quant would run at a chosen context: used to launch llama-server and to check the
/// resources that are free right now.
#[derive(Debug, Clone, Copy)]
pub struct LaunchPlan {
  pub placement: Placement,
  /// Total bytes needed (weights + KV cache + runtime overhead).
  pub need_bytes: u64,
  /// Share of the model on the accelerator, 0.0..=1.0.
  pub gpu_share: f64,
}

/// True on a computer with no usable accelerator (no GPU, or one whose memory we cannot read):
/// llama.cpp then runs the whole model on the CPU in system RAM, memory-mapped, so the launch is
/// never refused up front (see [`plan_at`] and `resources::check`).
pub fn cpu_only(hw: &Hardware) -> bool {
  let b = budget(hw);
  !b.has_accel && !b.unified
}

/// Plan for `context` tokens, `None` when it does not fit this computer even when idle.
/// CPU-only computers always get a CPU plan: llama-server allocates on the CPU by itself, and a
/// model larger than the free RAM merely runs slower (mmap/paging), so there is nothing to refuse.
pub fn plan_at(hw: &Hardware, model: &Model, quant: &Quant, context: u64) -> Option<LaunchPlan> {
  let need = quant.size_bytes as f64
    + model.kv_bytes_per_token() as f64 * context as f64
    + RUNTIME_OVERHEAD_BYTES;
  if cpu_only(hw) {
    return Some(LaunchPlan { placement: Placement::Cpu, need_bytes: need as u64, gpu_share: 0.0 });
  }
  place(&budget(hw), need).map(|(placement, gpu_share)| LaunchPlan {
    placement,
    need_bytes: need as u64,
    gpu_share,
  })
}

/// Contexts the user may pick for `model`, largest first (see [`context_ladder`]).
pub fn context_options(model: &Model) -> Vec<u64> {
  context_ladder(model.arch.max_context)
}

/// Candidate contexts, largest first: the model's own (capped) context, then halvings of the
/// largest power of two below it, down to [`MIN_SERVED_CONTEXT`].
fn context_ladder(max_context: u64) -> Vec<u64> {
  let top = max_context.min(MAX_SERVED_CONTEXT);
  if top < MIN_SERVED_CONTEXT {
    return Vec::new(); // model's own context is below the usable floor: it never fits
  }
  let mut ladder = vec![top];
  // Largest power of two strictly below `top`, then halve down to the floor.
  let mut p = if top.is_power_of_two() { top / 2 } else { top.next_power_of_two() / 2 };
  while p >= MIN_SERVED_CONTEXT {
    ladder.push(p);
    p /= 2;
  }
  ladder
}

/// Assesses one quant of `model` on `hw`. `installed` is whether the file is already on disk
/// (then the disk-space check is skipped: the bytes are already there).
pub fn assess_quant(
  hw: &Hardware,
  model: &Model,
  quant: &Quant,
  installed: bool,
) -> QuantAssessment {
  let b = budget(hw);
  let size = quant.size_bytes as f64;
  let kv_per_tok = model.kv_bytes_per_token() as f64;

  // Disk: the download must fit, leaving a reserve. Skipped for files already installed.
  let disk_ok = installed || quant.size_bytes + DISK_RESERVE_BYTES <= hw.disk_free_bytes;

  // Memory: largest context whose weights + KV cache + overhead fit in some placement.
  let mut found: Option<(u64, f64, Placement, f64)> = None; // (ctx, needed, placement, gpu_share)
  for ctx in context_ladder(model.arch.max_context) {
    let need = size + kv_per_tok * ctx as f64 + RUNTIME_OVERHEAD_BYTES;
    if let Some((placement, share)) = place(&b, need) {
      found = Some((ctx, need, placement, share));
      break;
    }
  }

  let (context_tokens, memory_needed, placement, speed, approx) = match found {
    Some((ctx, need, placement, gpu_share)) => {
      // Bytes read from memory for each generated token: active weights + the KV cache at a
      // realistic conversation depth. Mixture-of-experts reads only the active fraction.
      let active_fraction = (model.active_params_b / model.total_params_b).clamp(0.0, 1.0);
      let bytes_per_token =
        size * active_fraction + kv_per_tok * SPEED_CONTEXT_DEPTH.min(ctx) as f64;
      let (speed, approx) = estimate_speed(&b, placement, gpu_share, bytes_per_token);
      (Some(ctx), Some(need as u64), Some(placement), speed, approx)
    }
    None => (None, None, None, None, false),
  };

  let fits = context_tokens.is_some() && disk_ok;
  QuantAssessment {
    quant_id: quant.id.clone(),
    size_bytes: quant.size_bytes,
    fits,
    blocked_by: if context_tokens.is_none() {
      Some("memory")
    } else if !disk_ok {
      Some("disk")
    } else {
      None
    },
    placement,
    context_tokens,
    memory_needed_bytes: memory_needed,
    est_tokens_per_s: speed,
    speed_approximate: approx,
    installed,
  }
}

/// Decode speed in tokens/s for a bandwidth-bound workload: `bandwidth x efficiency / bytes
/// read per token`. Returns `(speed, approximate)`; speed is `None` when the bandwidth of the
/// device that has to do the work is unknown AND no generic fallback applies (GPU unknown).
fn estimate_speed(
  b: &Budget,
  placement: Placement,
  gpu_share: f64,
  bytes_per_token: f64,
) -> (Option<f64>, bool) {
  let secs = |bytes: f64, gbps: f64, eff: f64| bytes / (gbps * 1e9 * eff);
  // CPU/host bandwidth: the table value, else a generic estimate (flagged approximate).
  let (host_bw, host_generic) = match b.host_bw {
    Some(bw) => (bw, false),
    None => (DEFAULT_CPU_BANDWIDTH_GBPS, true),
  };
  match placement {
    Placement::Unified | Placement::Gpu => match b.accel_bw {
      Some(bw) => (Some(1.0 / secs(bytes_per_token, bw, GPU_EFFICIENCY)), false),
      // Unknown GPU: do not invent a number (rule 3 of the module docs applies).
      None => (None, false),
    },
    Placement::Cpu => (Some(1.0 / secs(bytes_per_token, host_bw, CPU_EFFICIENCY)), host_generic),
    Placement::Hybrid => match b.accel_bw {
      Some(bw) => {
        let t = secs(bytes_per_token * gpu_share, bw, GPU_EFFICIENCY)
          + secs(bytes_per_token * (1.0 - gpu_share), host_bw, CPU_EFFICIENCY);
        (Some(1.0 / t), host_generic)
      }
      None => (None, false),
    },
  }
}

/// Picks the quant to recommend among assessments ordered smallest to largest. See the module
/// docs for the three rules. Returns the index into `quants`.
pub fn choose_quant(quants: &[QuantAssessment]) -> Option<usize> {
  let fitting: Vec<usize> = (0..quants.len()).filter(|&i| quants[i].fits).collect();
  if fitting.is_empty() {
    return None;
  }
  // Rule 1: largest that reaches the target speed.
  if let Some(&i) = fitting
    .iter()
    .rev()
    .find(|&&i| quants[i].est_tokens_per_s.is_some_and(|s| s >= TARGET_TOKENS_PER_S))
  {
    return Some(i);
  }
  // Rule 2: nothing reaches the target; take the largest within 90% of the fastest.
  let fastest =
    fitting.iter().filter_map(|&i| quants[i].est_tokens_per_s).fold(f64::NEG_INFINITY, f64::max);
  if fastest.is_finite() {
    return fitting
      .iter()
      .rev()
      .find(|&&i| quants[i].est_tokens_per_s.is_some_and(|s| s >= 0.9 * fastest))
      .copied();
  }
  // Rule 3: no speed estimate at all: be conservative, the smallest that fits.
  Some(fitting[0])
}

/// Recommendation for one model. `is_installed(model_id, quant)` tells which files exist.
pub fn recommend_model(
  hw: &Hardware,
  model: &Model,
  is_installed: &dyn Fn(&Model, &Quant) -> bool,
) -> ModelRecommendation {
  let quants: Vec<QuantAssessment> =
    model.quants.iter().map(|q| assess_quant(hw, model, q, is_installed(model, q))).collect();
  let chosen = choose_quant(&quants);
  let fit = match chosen {
    None => Fit::NotSuitable,
    Some(i) if quants[i].est_tokens_per_s.is_some_and(|s| s >= TARGET_TOKENS_PER_S) => Fit::Good,
    Some(_) => Fit::Slow,
  };
  ModelRecommendation {
    model_id: model.id.clone(),
    fit,
    chosen_quant: chosen.map(|i| quants[i].quant_id.clone()),
    quants,
  }
}

/// Recommendations for the whole catalog, best first: Good, then Slow, then NotSuitable, each
/// group by descending editorial rank (ties by name for a stable order).
pub fn recommend_all(
  hw: &Hardware,
  catalog: &Catalog,
  is_installed: &dyn Fn(&Model, &Quant) -> bool,
) -> Vec<ModelRecommendation> {
  let mut out: Vec<(u32, String, ModelRecommendation)> = catalog
    .models
    .iter()
    .map(|m| (m.editorial_rank, m.name.clone(), recommend_model(hw, m, is_installed)))
    .collect();
  let class = |f: Fit| match f {
    Fit::Good => 0,
    Fit::Slow => 1,
    Fit::NotSuitable => 2,
  };
  out.sort_by(|a, b| class(a.2.fit).cmp(&class(b.2.fit)).then(b.0.cmp(&a.0)).then(a.1.cmp(&b.1)));
  out.into_iter().map(|(_, _, r)| r).collect()
}

/// llama-server build label helper for the UI/logs.
#[allow(dead_code)]
pub fn backend_label(b: Backend) -> &'static str {
  match b {
    Backend::Metal => "Metal",
    Backend::Cuda => "CUDA",
    Backend::Vulkan => "Vulkan",
    Backend::Cpu => "CPU",
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::models::hardware::{Finetune, Gpu};
  use std::path::PathBuf;

  const G: u64 = 1024 * 1024 * 1024;

  fn hw(ram_gib: u64, gpu: Option<Gpu>, disk_gib: u64) -> Hardware {
    Hardware {
      os: "test".into(),
      arch: "x".into(),
      cpu_name: "cpu".into(),
      physical_cores: Some(8),
      ram_total_bytes: ram_gib * G,
      ram_available_bytes: ram_gib * G,
      backend: gpu.as_ref().map_or(Backend::Cpu, |g| g.backend),
      cpu_bandwidth_gbps: gpu.as_ref().filter(|g| g.unified).and_then(|g| g.bandwidth_gbps),
      gpus: gpu.into_iter().collect(),
      disk_free_bytes: disk_gib * G,
      models_dir: PathBuf::from("/m"),
      finetune: Finetune { eligible: false, code: "x".into() },
      warnings: vec![],
    }
  }

  fn apple(bw: f64) -> Gpu {
    Gpu {
      name: "Apple".into(),
      backend: Backend::Metal,
      unified: true,
      vram_total_bytes: None,
      vram_free_bytes: None,
      bandwidth_gbps: Some(bw),
      bandwidth_approx: false,
    }
  }

  fn nvidia(vram_gib: u64, bw: Option<f64>) -> Gpu {
    Gpu {
      name: "RTX".into(),
      backend: Backend::Cuda,
      unified: false,
      vram_total_bytes: Some(vram_gib * G),
      vram_free_bytes: None,
      bandwidth_gbps: bw,
      bandwidth_approx: false,
    }
  }

  fn rec<'a>(all: &'a [ModelRecommendation], id: &str) -> &'a ModelRecommendation {
    all.iter().find(|r| r.model_id == id).unwrap()
  }

  fn run(hw: &Hardware) -> Vec<ModelRecommendation> {
    recommend_all(hw, &Catalog::embedded(), &|_, _| false)
  }

  /// The context ladder starts at the model's own context (capped) and halves down to the
  /// floor: 40960 -> 40960, 32768, 16384; 262144 is capped to 131072.
  #[test]
  fn context_ladder_shape() {
    assert_eq!(context_ladder(40_960), vec![40_960, 32_768, 16_384]);
    assert_eq!(context_ladder(262_144), vec![131_072, 65_536, 32_768, 16_384]);
    assert_eq!(context_ladder(131_072), vec![131_072, 65_536, 32_768, 16_384]);
  }

  /// A 16 GiB M2-class Mac (100 GB/s): the 8B model fits and is fast enough; the 30B MoE does
  /// not fit in ~11 GiB of usable unified memory; nothing is "not suitable" for small models.
  #[test]
  fn mac_16gb_recommendation() {
    let all = run(&hw(16, Some(apple(100.0)), 200));
    let q8 = rec(&all, "qwen3-8b");
    assert_eq!(q8.fit, Fit::Good);
    let chosen = q8.quants.iter().find(|q| Some(&q.quant_id) == q8.chosen_quant.as_ref()).unwrap();
    assert!(chosen.est_tokens_per_s.unwrap() >= TARGET_TOKENS_PER_S);
    assert_eq!(chosen.placement, Some(Placement::Unified));
    assert_eq!(rec(&all, "qwen3-30b-a3b-instruct-2507").fit, Fit::NotSuitable);
  }

  /// A big GPU runs everything in VRAM, and the largest quant under the speed target is picked
  /// (rule 1): on a 24 GiB 1008 GB/s card the 14B model gets a high-bit quant, not Q3.
  #[test]
  fn rtx_4090_picks_largest_fast_quant() {
    let all = run(&hw(64, Some(nvidia(24, Some(1008.0))), 500));
    let r = rec(&all, "qwen3-14b");
    assert_eq!(r.fit, Fit::Good);
    assert_eq!(r.chosen_quant.as_deref(), Some("Q8_0"));
    assert_eq!(r.quants.last().unwrap().placement, Some(Placement::Gpu));
  }

  /// CPU-only 8 GiB PC with a generic bandwidth: small models are usable but slow, speeds are
  /// flagged approximate, and big models are not suitable. Good models sort before slow ones.
  #[test]
  fn cpu_only_8gb() {
    let all = run(&hw(8, None, 100));
    let small = rec(&all, "llama-3.2-3b-instruct");
    assert_ne!(small.fit, Fit::NotSuitable);
    let chosen =
      small.quants.iter().find(|q| Some(&q.quant_id) == small.chosen_quant.as_ref()).unwrap();
    assert_eq!(chosen.placement, Some(Placement::Cpu));
    assert!(chosen.speed_approximate);
    assert_eq!(rec(&all, "qwen3-14b").fit, Fit::NotSuitable);
    // Ordering: every NotSuitable model comes after every usable one.
    let first_bad = all.iter().position(|r| r.fit == Fit::NotSuitable).unwrap();
    assert!(all[first_bad..].iter().all(|r| r.fit == Fit::NotSuitable));
  }

  /// Not enough disk: a quant that would fit memory is blocked by disk, and an already
  /// installed file is not (its bytes are already on disk).
  #[test]
  fn disk_blocks_download_but_not_installed() {
    let h = hw(64, Some(nvidia(24, Some(1008.0))), 4);
    let catalog = Catalog::embedded();
    let m = catalog.model("qwen3-8b").unwrap();
    let q = m.quant("Q4_K_M").unwrap();
    let a = assess_quant(&h, m, q, false);
    assert!(!a.fits);
    assert_eq!(a.blocked_by, Some("disk"));
    assert!(assess_quant(&h, m, q, true).fits);
  }

  /// A GPU absent from the bandwidth table gives no speed estimate (never invented), so rule 3
  /// applies: the SMALLEST quant that fits, and the model is classed as slow/unknown, not good.
  #[test]
  fn unknown_gpu_uses_smallest_fitting_quant() {
    let all = run(&hw(32, Some(nvidia(16, None)), 200));
    let r = rec(&all, "qwen3-8b");
    assert_eq!(r.chosen_quant.as_deref(), Some("Q3_K_M"));
    assert_eq!(r.fit, Fit::Slow);
  }

  /// Hybrid placement: a 12 GiB card cannot hold the 30B MoE (18+ GiB) but system RAM can take
  /// the rest; it must be reported as hybrid, not as fully on GPU.
  #[test]
  fn hybrid_when_vram_is_not_enough() {
    let h = hw(64, Some(nvidia(12, Some(504.0))), 500);
    let catalog = Catalog::embedded();
    let m = catalog.model("qwen3-30b-a3b-instruct-2507").unwrap();
    let a = assess_quant(&h, m, m.quant("Q4_K_M").unwrap(), false);
    assert_eq!(a.placement, Some(Placement::Hybrid));
    assert!(a.fits);
  }

  /// `choose_quant` rule 2: nothing reaches 10 tok/s, so the largest within 90% of the fastest
  /// is chosen, not the fastest itself.
  #[test]
  fn rule_two_largest_within_ninety_percent_of_fastest() {
    let mk = |id: &str, speed: f64| QuantAssessment {
      quant_id: id.into(),
      size_bytes: 1,
      fits: true,
      blocked_by: None,
      placement: Some(Placement::Cpu),
      context_tokens: Some(32768),
      memory_needed_bytes: Some(1),
      est_tokens_per_s: Some(speed),
      speed_approximate: false,
      installed: false,
    };
    let quants = vec![mk("a", 8.0), mk("b", 7.5), mk("c", 6.0)];
    // fastest = 8.0 -> threshold 7.2 -> "b" is the largest at or above it.
    assert_eq!(choose_quant(&quants), Some(1));
  }
}
