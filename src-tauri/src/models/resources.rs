//! Live resource readings and the "can I start this model right now?" check.
//!
//! Role: [`super::recommend`] answers "does this model fit this computer?" from the hardware
//! totals. This module answers the different question the user has at launch time: "is there
//! enough FREE memory right now?", because a browser or another model may already be using it.
//! It feeds the pre-launch check on the Ready list, the live resource bar of the Models
//! screen (`models://resources` events) and the guard in `models_runtime_start`.

use serde::Serialize;
use sysinfo::{Pid, ProcessesToUpdate, System};

use super::catalog::{Model, Quant};
use super::hardware::{self, Hardware};
use super::recommend::{self, LaunchPlan, Placement};

/// Memory readings at one instant.
#[derive(Debug, Clone, Serialize, Default)]
pub struct LiveResources {
  pub ram_total_bytes: u64,
  pub ram_available_bytes: u64,
  /// Free/total VRAM of the first discrete GPU, when a driver tool reports it.
  pub vram_total_bytes: Option<u64>,
  pub vram_free_bytes: Option<u64>,
  /// Resident memory of the llama-server process, when one is running.
  pub engine_rss_bytes: Option<u64>,
}

/// Reads the current resources. Blocking (spawns `nvidia-smi` on NVIDIA PCs): call it from a
/// blocking task. `engine_pid` is the llama-server process to measure, if any.
pub fn sample(engine_pid: Option<u32>) -> LiveResources {
  let mut sys = System::new();
  sys.refresh_memory();
  let engine_rss_bytes = engine_pid.and_then(|pid| {
    let pid = Pid::from_u32(pid);
    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    sys.process(pid).map(|p| p.memory())
  });
  let gpu = hardware::live_gpus().into_iter().find(|g| g.vram_total_bytes.is_some());
  LiveResources {
    ram_total_bytes: sys.total_memory(),
    ram_available_bytes: sys.available_memory(),
    vram_total_bytes: gpu.as_ref().and_then(|g| g.vram_total_bytes),
    vram_free_bytes: gpu.as_ref().and_then(|g| g.vram_free_bytes),
    engine_rss_bytes,
  }
}

/// How comfortable the launch would be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
  /// Free memory exceeds the need with a 10% margin.
  Ok,
  /// It fits, but almost nothing is left: other apps may need to be closed.
  Tight,
  /// Not enough free memory right now (or the model does not fit this computer at all).
  Insufficient,
}

/// Result of the pre-launch check, shown on the Ready card and enforced by the shell.
#[derive(Debug, Clone, Serialize)]
pub struct ResourceCheck {
  pub level: Level,
  pub context_tokens: u64,
  pub placement: Option<Placement>,
  /// Bytes the model needs at this context (weights + KV cache + overhead).
  pub need_bytes: u64,
  /// Free bytes in the pool the model will use (VRAM, unified memory or RAM).
  pub free_bytes: u64,
  /// Pool the figures refer to: `vram`, `unified` or `ram`.
  pub pool: &'static str,
  /// Largest smaller context that would be Ok, when this one is not (a hint for the UI).
  pub suggested_context: Option<u64>,
}

/// Checks `quant` of `model` at `context` against `live`. `reclaimable` is memory that will be
/// released before the launch (the model that is running now and will be stopped first).
pub fn check(
  hw: &Hardware,
  live: &LiveResources,
  model: &Model,
  quant: &Quant,
  context: u64,
  reclaimable: u64,
) -> ResourceCheck {
  let level_for = |need: f64, free: f64| {
    if need <= free * 0.90 {
      Level::Ok
    } else if need <= free {
      Level::Tight
    } else {
      Level::Insufficient
    }
  };

  // Evaluate one context: (level, plan, free bytes, pool).
  let eval = |ctx: u64| -> (Level, Option<LaunchPlan>, u64, &'static str) {
    let Some(plan) = recommend::plan_at(hw, model, quant, ctx) else {
      return (Level::Insufficient, None, live.ram_available_bytes, "ram");
    };
    let need = plan.need_bytes as f64;
    let (level, free, pool) = match plan.placement {
      // One shared pool: whatever the OS reports as available.
      Placement::Unified | Placement::Cpu => {
        let free = (live.ram_available_bytes + reclaimable) as f64;
        (
          level_for(need, free),
          free,
          if plan.placement == Placement::Unified { "unified" } else { "ram" },
        )
      }
      Placement::Gpu | Placement::Hybrid => {
        // Discrete GPU: llama.cpp's own memory fit (we pass no `-ngl`) puts in VRAM what is free
        // right now and spills the rest to system RAM. So the check mirrors that instead of the
        // idle-time plan: on Windows the desktop and other apps always hold some VRAM, and
        // demanding the plan's GPU share from the FREE VRAM would flag nearly every model.
        //
        // VRAM readings missing (driver tool did not answer this time): assume the budget the plan
        // was made with, never 0 (that would turn a transient read failure into "insufficient").
        let vram_free = (live
          .vram_free_bytes
          .or(live.vram_total_bytes)
          .unwrap_or((need * plan.gpu_share) as u64)
          + reclaimable) as f64;
        let ram_free = (live.ram_available_bytes + reclaimable) as f64;
        // Keep 10% of the free VRAM as headroom for the driver and the display.
        let gpu_part = need.min(vram_free * 0.90);
        let cpu_part = need - gpu_part;
        if cpu_part <= 0.0 {
          (level_for(need, vram_free), vram_free, "vram")
        } else {
          // Whatever does not fit in VRAM must fit in the free system RAM.
          (level_for(cpu_part, ram_free), ram_free, "ram")
        }
      }
    };
    // CPU-only: llama-server loads the model into system RAM by itself (memory-mapped), so low
    // free memory only means slower or swapping, never a refused start: warn ("tight"), don't block.
    let level = if level == Level::Insufficient && recommend::cpu_only(hw) { Level::Tight } else { level };
    (level, Some(plan), free as u64, pool)
  };

  let (level, plan, free_bytes, pool) = eval(context);
  // When the chosen context is not comfortable, look for the largest smaller one that is.
  let suggested_context = (level != Level::Ok)
    .then(|| {
      recommend::context_options(model)
        .into_iter()
        .filter(|&c| c < context)
        .find(|&c| eval(c).0 == Level::Ok)
    })
    .flatten();

  ResourceCheck {
    level,
    context_tokens: context,
    placement: plan.map(|p| p.placement),
    need_bytes: plan.map_or(0, |p| p.need_bytes),
    free_bytes,
    pool,
    suggested_context,
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::models::catalog::Catalog;
  use crate::models::hardware::{Backend, Finetune, Gpu};
  use std::path::PathBuf;

  const G: u64 = 1024 * 1024 * 1024;

  fn mac(ram_gib: u64) -> Hardware {
    let gpu = Gpu {
      name: "Apple".into(),
      backend: Backend::Metal,
      unified: true,
      vram_total_bytes: None,
      vram_free_bytes: None,
      bandwidth_gbps: Some(100.0),
      bandwidth_approx: false,
    };
    Hardware {
      os: "t".into(),
      arch: "a".into(),
      cpu_name: "c".into(),
      physical_cores: None,
      ram_total_bytes: ram_gib * G,
      ram_available_bytes: ram_gib * G,
      gpus: vec![gpu],
      backend: Backend::Metal,
      disk_free_bytes: 500 * G,
      models_dir: PathBuf::new(),
      cpu_bandwidth_gbps: Some(100.0),
      finetune: Finetune { eligible: false, code: "x".into() },
      warnings: vec![],
    }
  }

  fn live(avail_gib: u64) -> LiveResources {
    LiveResources {
      ram_total_bytes: 32 * G,
      ram_available_bytes: avail_gib * G,
      ..Default::default()
    }
  }

  /// With plenty of free memory the launch is Ok; when other apps ate it, the same model
  /// becomes Insufficient and a smaller context is suggested if one would be comfortable.
  #[test]
  fn free_memory_decides_the_level() {
    let hw = mac(32);
    let c = Catalog::embedded();
    let m = c.model("qwen3-8b").unwrap();
    let q = m.quant("Q4_K_M").unwrap();
    assert_eq!(check(&hw, &live(24), m, q, 32_768, 0).level, Level::Ok);
    let low = check(&hw, &live(7), m, q, 40_960, 0);
    assert_eq!(low.level, Level::Insufficient);
    // Any suggestion must be a smaller context than the one that failed.
    assert!(low.suggested_context.is_none_or(|c| c < 40_960));
  }

  /// The memory of the model being replaced counts as free (it is stopped before the launch).
  #[test]
  fn reclaimable_memory_is_counted() {
    let hw = mac(32);
    let c = Catalog::embedded();
    let m = c.model("qwen3-8b").unwrap();
    let q = m.quant("Q8_0").unwrap();
    let without = check(&hw, &live(8), m, q, 16_384, 0);
    let with = check(&hw, &live(8), m, q, 16_384, 8 * G);
    assert_eq!(without.level, Level::Insufficient);
    assert_ne!(with.level, Level::Insufficient);
  }

  /// A model that cannot fit this computer even when idle is Insufficient with no placement.
  #[test]
  fn model_that_never_fits() {
    let hw = mac(8);
    let c = Catalog::embedded();
    let m = c.model("qwen3-30b-a3b-instruct-2507").unwrap();
    let r = check(&hw, &live(8), m, m.quant("Q4_K_M").unwrap(), 32_768, 0);
    assert_eq!(r.level, Level::Insufficient);
    assert!(r.placement.is_none());
  }

  /// A discrete GPU whose VRAM is partly used by the desktop must not make a small model
  /// "insufficient": what does not fit in free VRAM goes to system RAM.
  #[test]
  fn discrete_gpu_with_busy_vram_spills_to_ram() {
    let mut hw = mac(16);
    hw.gpus = vec![Gpu {
      name: "RTX".into(),
      backend: Backend::Cuda,
      unified: false,
      vram_total_bytes: Some(6 * G),
      vram_free_bytes: Some(6 * G),
      bandwidth_gbps: None,
      bandwidth_approx: false,
    }];
    let c = Catalog::embedded();
    let m = c.model("qwen3-8b").unwrap();
    let q = m.quant("Q4_K_M").unwrap();
    // Only 3 GiB of VRAM free (the desktop holds the rest), plenty of RAM.
    let busy = LiveResources {
      ram_total_bytes: 16 * G,
      ram_available_bytes: 10 * G,
      vram_total_bytes: Some(6 * G),
      vram_free_bytes: Some(3 * G),
      engine_rss_bytes: None,
    };
    assert_ne!(check(&hw, &busy, m, q, 16_384, 0).level, Level::Insufficient);
    // The driver tool failed this time: no VRAM reading must not mean "no VRAM".
    let unknown = LiveResources { ram_total_bytes: 16 * G, ram_available_bytes: 10 * G, ..Default::default() };
    assert_ne!(check(&hw, &unknown, m, q, 16_384, 0).level, Level::Insufficient);
  }

  /// CPU-only computer (no GPU): the launch is never blocked, even with little free RAM or a
  /// model larger than the RAM budget; it is only flagged as tight.
  #[test]
  fn cpu_only_is_never_insufficient() {
    let mut hw = mac(16);
    hw.gpus.clear();
    let c = Catalog::embedded();
    let m = c.model("qwen3-30b-a3b-instruct-2507").unwrap();
    let q = m.quant("Q4_K_M").unwrap();
    let low = LiveResources { ram_total_bytes: 16 * G, ram_available_bytes: 2 * G, ..Default::default() };
    let r = check(&hw, &low, m, q, 32_768, 0);
    assert_eq!(r.level, Level::Tight);
    assert_eq!(r.placement, Some(Placement::Cpu));
  }
}
