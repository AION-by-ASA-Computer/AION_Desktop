//! Hardware detection for local models: RAM, CPU, GPU/VRAM, free disk space.
//!
//! Role: answers "what can this PC run?" for the Models screens (docs/architettura.md, "Modelli
//! locali: schermate / Hardware"). The snapshot feeds [`super::recommend`], which sizes models
//! against it, and picks the llama-server build (Metal, CUDA, Vulkan or CPU).
//!
//! Design rules:
//! * "CPU" means *no accelerator this app can use*, not proof that the PC has no GPU.
//! * Unified memory (Apple Silicon) is ONE pool: it is never added to system RAM.
//! * Detection never touches the UI thread: callers run [`detect`] on a blocking task, because
//!   it may spawn `nvidia-smi` (bounded by a timeout).
//! * Anything we cannot read stays `None`/empty instead of being guessed.
//!
//! Support status: macOS (Apple Silicon) and NVIDIA through `nvidia-smi` on Windows/Linux are
//! implemented; AMD on Linux reads sysfs. AMD/Intel GPUs on Windows are NOT detected yet (the
//! snapshot says so in `warnings`) and such PCs are treated as CPU-only, which is conservative.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sysinfo::{Disks, System};

const GIB: u64 = 1024 * 1024 * 1024;

/// Published memory-bandwidth table (see `bandwidth.json` for provenance).
const BANDWIDTH_JSON: &str = include_str!("bandwidth.json");

/// llama-server build the shell should run on this PC (docs: "La shell sceglie la build in
/// base all'hardware rilevato").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
  Metal,
  Cuda,
  Vulkan,
  Cpu,
}

/// One accelerator as seen by this app.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Gpu {
  pub name: String,
  pub backend: Backend,
  /// True for Apple Silicon: the GPU shares the system RAM pool, there is no separate VRAM.
  pub unified: bool,
  /// Dedicated VRAM in bytes. `None` for unified memory or when the driver did not say.
  pub vram_total_bytes: Option<u64>,
  /// Free VRAM right now, when the driver reports it (varies with other running apps).
  pub vram_free_bytes: Option<u64>,
  /// Published peak memory bandwidth in GB/s, when the chip is in our table.
  pub bandwidth_gbps: Option<f64>,
  /// True when `bandwidth_gbps` is the lower bin of a chip sold in several bins.
  pub bandwidth_approx: bool,
}

/// Whether the PC can fine-tune local models (docs: "Fine-tuning dei modelli locali / Requisiti").
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Finetune {
  pub eligible: bool,
  /// Human-readable reason in English; the UI maps it to the user's language by `code`.
  pub code: String,
}

/// Everything the recommender and the UI need to know about this computer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hardware {
  pub os: String,
  pub arch: String,
  pub cpu_name: String,
  pub physical_cores: Option<usize>,
  pub ram_total_bytes: u64,
  pub ram_available_bytes: u64,
  pub gpus: Vec<Gpu>,
  /// Build of llama-server to use.
  pub backend: Backend,
  /// Free bytes on the disk that holds the models folder.
  pub disk_free_bytes: u64,
  pub models_dir: PathBuf,
  /// System-RAM bandwidth in GB/s when known (Apple Silicon only, from the table).
  pub cpu_bandwidth_gbps: Option<f64>,
  pub finetune: Finetune,
  /// Things we could not detect, shown in the UI so a wrong "CPU only" is explained.
  pub warnings: Vec<String>,
}

impl Hardware {
  /// The accelerator the models would run on, if any (first one: multi-GPU is not supported).
  pub fn gpu(&self) -> Option<&Gpu> {
    self.gpus.first()
  }
}

// ---------------------------------------------------------------------------------------------
// Bandwidth table
// ---------------------------------------------------------------------------------------------

#[derive(Deserialize)]
struct BandwidthFile {
  entries: Vec<BandwidthEntry>,
}

#[derive(Deserialize)]
struct BandwidthEntry {
  names: Vec<String>,
  gbps: f64,
  #[serde(default)]
  approx: bool,
}

/// Lower-cases and splits a device name into alphanumeric tokens (`"NVIDIA GeForce RTX 4090"` ->
/// `["nvidia","geforce","rtx","4090"]`).
fn tokens(name: &str) -> Vec<String> {
  name
    .to_ascii_lowercase()
    .split(|c: char| !c.is_ascii_alphanumeric())
    .filter(|t| !t.is_empty())
    .map(str::to_owned)
    .collect()
}

/// Variant words that change the hardware a lot (a Ti, a SUPER, an XT, a laptop part have
/// different memory buses). A table entry must not silently match a device that carries one of
/// these words when the entry itself does not.
const VARIANT_WORDS: &[&str] = &["ti", "super", "xt", "xtx", "laptop", "max", "pro", "ultra"];

/// Looks up the published bandwidth of `device_name` -> `(GB/s, approx)`.
///
/// Matching rule: the entry's tokens must appear contiguously in the device name, and every
/// variant word of the device must also be in the matched entry. The longest matching entry
/// wins. Examples: "RTX 4070 SUPER" matches only the SUPER entry; plain "RTX 4070" matches
/// nothing (we have no honest number for it), "RTX 4090 Laptop GPU" never gets desktop numbers.
pub fn bandwidth_for(device_name: &str) -> Option<(f64, bool)> {
  let file: BandwidthFile = serde_json::from_str(BANDWIDTH_JSON).ok()?;
  let device = tokens(device_name);
  let device_variants: Vec<&String> =
    device.iter().filter(|t| VARIANT_WORDS.contains(&t.as_str())).collect();

  let mut best: Option<(usize, f64, bool)> = None;
  for entry in &file.entries {
    for name in &entry.names {
      let want = tokens(name);
      if want.is_empty() || want.len() > device.len() {
        continue;
      }
      let contiguous = device.windows(want.len()).any(|w| w == want.as_slice());
      let variants_ok = device_variants.iter().all(|v| want.contains(v));
      if contiguous && variants_ok && best.is_none_or(|(len, _, _)| want.len() > len) {
        best = Some((want.len(), entry.gbps, entry.approx));
      }
    }
  }
  best
    .map(|(_, gbps, approx)| (gbps, approx))
    .or_else(|| apple_newer_generation_fallback(&device, &file))
}

/// Fallback for an Apple chip newer than the table (e.g. "Apple M6" when the table stops at M5).
/// A new generation is not slower than the previous one at the same tier (base/Pro/Max/Ultra),
/// so the latest KNOWN generation of that tier is a safe lower bound. Always flagged approximate.
fn apple_newer_generation_fallback(device: &[String], file: &BandwidthFile) -> Option<(f64, bool)> {
  // Device tokens look like ["apple", "m6", "pro"].
  if device.first().map(String::as_str) != Some("apple") {
    return None;
  }
  let gen_of =
    |t: &[String]| t.get(1).and_then(|m| m.strip_prefix('m')).and_then(|n| n.parse::<u32>().ok());
  let tier_of = |t: &[String]| t.get(2).cloned().unwrap_or_default();
  let (dev_gen, dev_tier) = (gen_of(device)?, tier_of(device));
  file
    .entries
    .iter()
    .flat_map(|e| e.names.iter().map(move |n| (tokens(n), e.gbps)))
    .filter(|(t, _)| t.first().map(String::as_str) == Some("apple") && tier_of(t) == dev_tier)
    .filter_map(|(t, gbps)| gen_of(&t).filter(|&g| g < dev_gen).map(|g| (g, gbps)))
    .max_by_key(|(g, _)| *g)
    .map(|(_, gbps)| (gbps, true))
}

// ---------------------------------------------------------------------------------------------
// GPU detection
// ---------------------------------------------------------------------------------------------

/// Parses `nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits`
/// (memory in MiB), one GPU per line. Malformed lines are skipped, never guessed.
pub fn parse_nvidia_smi(output: &str) -> Vec<Gpu> {
  output
    .lines()
    .filter_map(|line| {
      let mut parts = line.split(',').map(str::trim);
      let name = parts.next().filter(|n| !n.is_empty())?;
      let total_mib: u64 = parts.next()?.parse().ok()?;
      let free_mib: Option<u64> = parts.next().and_then(|f| f.parse().ok());
      let bw = bandwidth_for(name);
      Some(Gpu {
        name: name.to_owned(),
        backend: Backend::Cuda,
        unified: false,
        vram_total_bytes: Some(total_mib * 1024 * 1024),
        vram_free_bytes: free_mib.map(|m| m * 1024 * 1024),
        bandwidth_gbps: bw.map(|b| b.0),
        bandwidth_approx: bw.is_some_and(|b| b.1),
      })
    })
    .collect()
}

/// Runs a command and returns its stdout, killing it if it takes longer than `timeout`
/// (a hung driver must never freeze the Models screen). `None` on any failure.
fn run_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
  let mut cmd = Command::new(program);
  // No console window flashing on screen when the shell spawns a console tool (Windows), and the
  // system's libraries for system tools such as `nvidia-smi` (AppImage on Linux).
  crate::exec_path::prepare_child(&mut cmd);
  cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
  let mut child = cmd.spawn().ok()?;
  let start = Instant::now();
  loop {
    match child.try_wait().ok()? {
      Some(status) if status.success() => break,
      Some(_) => return None,
      None if start.elapsed() > timeout => {
        let _ = child.kill();
        let _ = child.wait();
        return None;
      }
      None => std::thread::sleep(Duration::from_millis(20)),
    }
  }
  let mut out = String::new();
  std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
  Some(out)
}

/// NVIDIA GPUs through the driver's own `nvidia-smi` (ships with every NVIDIA driver on
/// Windows and Linux, so no extra dependency). Missing binary -> no NVIDIA GPU usable.
fn detect_nvidia() -> Vec<Gpu> {
  run_with_timeout(
    "nvidia-smi",
    &["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"],
    Duration::from_secs(5),
  )
  .map(|out| parse_nvidia_smi(&out))
  .unwrap_or_default()
}

/// AMD GPUs on Linux: the amdgpu driver exposes dedicated VRAM size in sysfs.
#[cfg(target_os = "linux")]
fn detect_amd_linux() -> Vec<Gpu> {
  let mut gpus = Vec::new();
  let Ok(cards) = std::fs::read_dir("/sys/class/drm") else { return gpus };
  for card in cards.flatten() {
    let dev = card.path().join("device");
    // Only the "cardN" nodes (not "cardN-HDMI-A-1" connectors) have a device with VRAM files.
    let vendor = std::fs::read_to_string(dev.join("vendor")).unwrap_or_default();
    if vendor.trim() != "0x1002" {
      continue; // 0x1002 = AMD
    }
    let Some(total) = std::fs::read_to_string(dev.join("mem_info_vram_total"))
      .ok()
      .and_then(|s| s.trim().parse::<u64>().ok())
    else {
      continue;
    };
    let used = std::fs::read_to_string(dev.join("mem_info_vram_used"))
      .ok()
      .and_then(|s| s.trim().parse::<u64>().ok());
    let name = std::fs::read_to_string(dev.join("product_name"))
      .map(|s| s.trim().to_owned())
      .unwrap_or_else(|_| "AMD Radeon GPU".to_owned());
    let bw = bandwidth_for(&name);
    gpus.push(Gpu {
      name,
      backend: Backend::Vulkan,
      unified: false,
      vram_total_bytes: Some(total),
      vram_free_bytes: used.map(|u| total.saturating_sub(u)),
      bandwidth_gbps: bw.map(|b| b.0),
      bandwidth_approx: bw.is_some_and(|b| b.1),
    });
  }
  gpus
}

/// Fresh readings of the discrete GPUs (free VRAM changes with every app that uses the GPU).
/// Empty on Apple Silicon (unified memory is read from the system RAM numbers) and when no
/// supported driver tool answers. Blocking: spawns `nvidia-smi`.
pub fn live_gpus() -> Vec<Gpu> {
  #[allow(unused_mut)]
  let mut gpus = detect_nvidia();
  #[cfg(target_os = "linux")]
  if gpus.is_empty() {
    gpus.extend(detect_amd_linux());
  }
  gpus
}

/// Apple Silicon: the GPU is the chip's own and shares the unified memory pool.
fn apple_silicon_gpu(chip: &str) -> Gpu {
  let bw = bandwidth_for(chip);
  Gpu {
    name: chip.to_owned(),
    backend: Backend::Metal,
    unified: true,
    vram_total_bytes: None,
    vram_free_bytes: None,
    bandwidth_gbps: bw.map(|b| b.0),
    bandwidth_approx: bw.is_some_and(|b| b.1),
  }
}

// ---------------------------------------------------------------------------------------------
// Disk and fine-tuning
// ---------------------------------------------------------------------------------------------

/// Normalizes a path for comparing it with a disk mount point: drops the Windows verbatim prefix
/// (`\\?\C:\x` -> `C:\x`) that `canonicalize` adds and the mount points never have, unifies the
/// separators and ignores the case (Windows paths are case-insensitive; the cost on Linux is a
/// theoretical false match between two mount points differing only by case).
fn normalize_for_mount(p: &str) -> String {
  let p = p
    .strip_prefix(r"\\?\UNC\")
    .map(|rest| format!(r"\\{rest}"))
    .unwrap_or_else(|| p.strip_prefix(r"\\?\").unwrap_or(p).to_owned());
  p.replace('\\', "/").to_lowercase()
}

/// Picks, among `(mount point, available bytes)`, the disk that holds `probe`: the longest mount
/// point that is a prefix of it. `None` when nothing matches.
fn disk_for(probe: &str, disks: &[(String, u64)]) -> Option<u64> {
  let probe = normalize_for_mount(probe);
  disks
    .iter()
    .map(|(mount, avail)| (normalize_for_mount(mount), *avail))
    .filter(|(mount, _)| probe.starts_with(mount.as_str()))
    .max_by_key(|(mount, _)| mount.len())
    .map(|(_, avail)| avail)
}

/// Free bytes on the disk holding `dir`. `dir` may not exist yet (first run), so we climb to the
/// nearest existing ancestor and pick the mounted disk with the longest matching mount point.
///
/// Windows: `canonicalize` returns a verbatim path (`\\?\C:\...`) that never starts with the disk's
/// mount point (`C:\`), which used to match no disk and report 0 bytes free. The comparison now
/// normalizes both sides; if still nothing matches (unusual mounts) the largest free disk is used
/// rather than reporting 0, since a wrong "no space" would block every download for nothing.
pub fn free_disk_bytes(dir: &Path) -> u64 {
  let mut probe = dir.to_path_buf();
  while !probe.exists() {
    if !probe.pop() {
      break;
    }
  }
  let probe = probe.canonicalize().unwrap_or(probe);
  let disks = Disks::new_with_refreshed_list();
  let list: Vec<(String, u64)> = disks
    .list()
    .iter()
    .map(|d| (d.mount_point().to_string_lossy().into_owned(), d.available_space()))
    .collect();
  disk_for(&probe.to_string_lossy(), &list)
    .or_else(|| list.iter().map(|(_, a)| *a).max())
    .unwrap_or(0)
}

/// Fine-tuning eligibility, from the requirements in docs/architettura.md: NVIDIA with >= 8 GiB
/// of VRAM (QLoRA), or Apple Silicon with >= 16 GiB of memory (MLX). Everything else: no.
pub fn finetune_eligibility(gpus: &[Gpu], ram_total_bytes: u64) -> Finetune {
  let (eligible, code) = match gpus.first() {
    Some(g)
      if g.backend == Backend::Cuda
        && g.vram_total_bytes.unwrap_or(0) >= 8 * GIB - 512 * 1024 * 1024 =>
    {
      (true, "nvidia_ok")
    }
    Some(g) if g.backend == Backend::Cuda => (false, "nvidia_vram_too_small"),
    Some(g) if g.unified && ram_total_bytes >= 16 * GIB - 512 * 1024 * 1024 => (true, "apple_ok"),
    Some(g) if g.unified => (false, "apple_memory_too_small"),
    _ => (false, "no_supported_gpu"),
  };
  Finetune { eligible, code: code.to_owned() }
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/// Reads the whole hardware snapshot. Blocking (spawns `nvidia-smi`, walks the disk list):
/// call it from a blocking task, never from the UI/event loop.
pub fn detect(models_dir: &Path) -> Hardware {
  let mut sys = System::new();
  sys.refresh_memory();
  sys.refresh_cpu_all();
  let cpu_name = sys.cpus().first().map(|c| c.brand().trim().to_owned()).unwrap_or_default();
  let ram_total = sys.total_memory();

  // Only Windows pushes warnings today; keep `mut` without a warning on other platforms.
  #[allow(unused_mut)]
  let mut warnings: Vec<String> = Vec::new();
  let is_apple_silicon = cfg!(target_os = "macos") && std::env::consts::ARCH == "aarch64";

  // NVIDIA first (works on Windows and Linux), then platform-specific sources.
  let mut gpus: Vec<Gpu> = Vec::new();
  if is_apple_silicon {
    gpus.push(apple_silicon_gpu(&cpu_name));
  } else {
    gpus.extend(detect_nvidia());
    #[cfg(target_os = "linux")]
    if gpus.is_empty() {
      gpus.extend(detect_amd_linux());
    }
    #[cfg(windows)]
    if gpus.is_empty() {
      // Honest limitation: say it, do not guess a GPU from the CPU name.
      warnings.push("gpu_detection_windows_non_nvidia".to_owned());
    }
  }

  // Unified-memory bandwidth is the system RAM bandwidth: it also applies to CPU inference.
  let cpu_bandwidth_gbps = gpus.first().filter(|g| g.unified).and_then(|g| g.bandwidth_gbps);
  let backend = gpus.first().map_or(Backend::Cpu, |g| g.backend);
  let finetune = finetune_eligibility(&gpus, ram_total);

  Hardware {
    os: System::name().unwrap_or_else(|| std::env::consts::OS.to_owned()),
    arch: std::env::consts::ARCH.to_owned(),
    cpu_name,
    physical_cores: System::physical_core_count(),
    ram_total_bytes: ram_total,
    ram_available_bytes: sys.available_memory(),
    gpus,
    backend,
    disk_free_bytes: free_disk_bytes(models_dir),
    models_dir: models_dir.to_path_buf(),
    cpu_bandwidth_gbps,
    finetune,
    warnings,
  }
}

#[cfg(test)]
mod tests {
  /// Windows: a verbatim canonical path must still find its disk (it used to report 0 bytes).
  #[test]
  fn disk_lookup_handles_windows_verbatim_paths() {
    let disks = vec![("C:\\".to_owned(), 25_000), ("D:\\".to_owned(), 7)];
    assert_eq!(disk_for(r"\\?\C:\Users\me\AppData\models", &disks), Some(25_000));
    assert_eq!(disk_for(r"c:\users\me", &disks), Some(25_000));
    assert_eq!(disk_for(r"D:\data", &disks), Some(7));
    // Longest mount point wins (a volume mounted inside another).
    let nested = vec![("/".to_owned(), 1), ("/mnt/big".to_owned(), 99)];
    assert_eq!(disk_for("/mnt/big/models", &nested), Some(99));
    assert_eq!(disk_for("/home/x", &nested), Some(1));
  }

  use super::*;

  /// A real-world `nvidia-smi` CSV: name, total MiB, free MiB; two GPUs plus a junk line.
  #[test]
  fn parses_nvidia_smi_output() {
    let out = "NVIDIA GeForce RTX 4090, 24564, 23010\nNVIDIA GeForce RTX 3070, 8192, 7000\nnot a gpu line\n";
    let gpus = parse_nvidia_smi(out);
    assert_eq!(gpus.len(), 2);
    assert_eq!(gpus[0].vram_total_bytes, Some(24564 * 1024 * 1024));
    assert_eq!(gpus[0].vram_free_bytes, Some(23010 * 1024 * 1024));
    assert_eq!(gpus[0].bandwidth_gbps, Some(1008.0));
    assert_eq!(gpus[1].bandwidth_gbps, Some(448.0));
    assert!(gpus.iter().all(|g| g.backend == Backend::Cuda && !g.unified));
  }

  /// Bandwidth matching must not give a desktop number to a laptop part, nor a base-model
  /// number to a SUPER/Ti variant, and must prefer the most specific entry.
  #[test]
  fn bandwidth_matching_is_strict() {
    assert_eq!(bandwidth_for("NVIDIA GeForce RTX 4070 SUPER"), Some((504.0, false)));
    // We have no honest number for the plain RTX 4070 or the 4070 Ti: unknown, not guessed.
    assert_eq!(bandwidth_for("NVIDIA GeForce RTX 4070"), None);
    assert_eq!(bandwidth_for("NVIDIA GeForce RTX 4070 Ti"), None);
    assert_eq!(bandwidth_for("NVIDIA GeForce RTX 4090 Laptop GPU"), Some((576.0, false)));
    // "RTX 5070 Ti" must win over the shorter "RTX 5070".
    assert_eq!(bandwidth_for("NVIDIA GeForce RTX 5070 Ti"), Some((896.0, false)));
    assert_eq!(bandwidth_for("NVIDIA GeForce RTX 5070"), Some((672.0, false)));
  }

  /// Apple chips: Pro/Max/Ultra are distinct entries; the Max bin ambiguity is flagged.
  #[test]
  fn apple_chip_bandwidth() {
    assert_eq!(bandwidth_for("Apple M2"), Some((100.0, false)));
    assert_eq!(bandwidth_for("Apple M2 Pro"), Some((200.0, false)));
    assert_eq!(bandwidth_for("Apple M4 Max"), Some((410.0, true)));
    assert_eq!(bandwidth_for("Intel(R) Core(TM) i7-12700H"), None);
    // A chip newer than the table inherits the latest known generation of its tier, as approx.
    assert_eq!(bandwidth_for("Apple M6"), Some((153.0, true)));
    assert_eq!(bandwidth_for("Apple M6 Pro"), Some((307.0, true)));
    assert_eq!(bandwidth_for("Apple M6 Ultra"), Some((819.0, true)));
  }

  /// Fine-tuning gate from the architecture doc: 8 GiB NVIDIA, 16 GiB Apple Silicon.
  #[test]
  fn finetune_gate() {
    let nv = |gib: u64| Gpu {
      name: "x".into(),
      backend: Backend::Cuda,
      unified: false,
      vram_total_bytes: Some(gib * GIB),
      vram_free_bytes: None,
      bandwidth_gbps: None,
      bandwidth_approx: false,
    };
    assert!(finetune_eligibility(&[nv(12)], 32 * GIB).eligible);
    assert!(!finetune_eligibility(&[nv(6)], 32 * GIB).eligible);
    let apple = apple_silicon_gpu("Apple M2");
    assert!(finetune_eligibility(std::slice::from_ref(&apple), 16 * GIB).eligible);
    assert!(!finetune_eligibility(&[apple], 8 * GIB).eligible);
    assert_eq!(finetune_eligibility(&[], 64 * GIB).code, "no_supported_gpu");
  }

  /// Smoke test against the real machine (run by hand: `cargo test real_machine -- --ignored
  /// --nocapture`). Not part of CI because the result depends on the host.
  #[test]
  #[ignore]
  fn real_machine() {
    let hw = detect(&std::env::temp_dir().join("aion-models"));
    println!("{}", serde_json::to_string_pretty(&hw).unwrap());
    assert!(hw.ram_total_bytes > 0);
  }
}
