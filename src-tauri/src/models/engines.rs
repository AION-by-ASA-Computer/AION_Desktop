//! The inference engines AION can drive, and the rule that picks the right one for a model.
//!
//! Role: a model is not tied to "the" engine. A GGUF of a common architecture runs on llama.cpp,
//! a Strata pack (`.strata`) only runs on Strata, an MLX checkpoint runs on oMLX (Apple Silicon).
//! Sending a model to the wrong engine ends in a crash at load time ("unknown model
//! architecture"), so the shell decides the engine BEFORE downloading or launching anything, from
//! facts it can read cheaply: the repository's tags and file names and the GGUF architecture.
//!
//! This module is pure decision logic plus engine detection:
//! * [`route`]: which engine (and format) a repository / file needs;
//! * [`llama_supports`]: whether the pinned llama.cpp build knows a GGUF architecture (the list is
//!   generated from that build's own source by `build/catalog/gen_llama_archs.py`);
//! * [`find_strata`] / [`find_omlx`]: where the engines AION does not install itself are, and
//!   [`statuses`]: what the Engines tab shows about each of them.
//!
//! llama.cpp is installed by AION (`installer.rs`). Strata and oMLX are large third-party
//! applications with their own installers, updaters and model stores: AION detects them and
//! drives them through their command line, and tells the user how to install them when missing.
//!
//! Used by: `custom.rs` and `discover.rs` (routing of repositories), `runtime.rs` (launch of each
//! engine) and the `models_*` commands in `mod.rs`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Architectures the pinned llama.cpp build can load, generated from its source.
const LLAMA_ARCHS: &str = include_str!("llama_archs.json");

/// Engines AION can start. `snake_case` strings are what the UI and `custom.json` carry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
  /// llama.cpp `llama-server`: GGUF files. Installed and updated by AION.
  #[default]
  LlamaCpp,
  /// Strata: `.strata` packs (and GGUFs of architectures llama.cpp lacks). Driven through the
  /// `strata launch` command; it downloads and manages its own model files.
  Strata,
  /// oMLX: MLX checkpoints on Apple Silicon. Driven through `omlx serve`.
  Omlx,
}

/// Model file format, which decides the engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
  #[default]
  Gguf,
  /// Strata's own quantization (`.strata` files).
  Strata,
  /// MLX checkpoint: a folder of safetensors + config + tokenizer.
  Mlx,
}

impl Engine {
  pub fn name(self) -> &'static str {
    match self {
      Engine::LlamaCpp => "llama.cpp",
      Engine::Strata => "Strata",
      Engine::Omlx => "oMLX",
    }
  }

  /// Format the engine natively runs (the one its models are downloaded in).
  pub fn format(self) -> Format {
    match self {
      Engine::LlamaCpp => Format::Gguf,
      Engine::Strata => Format::Strata,
      Engine::Omlx => Format::Mlx,
    }
  }

  /// Whether the engine exists for this operating system and CPU. oMLX is built on Apple's MLX,
  /// so it only runs on Apple Silicon; Strata ships for Apple Silicon, Windows and Linux.
  pub fn supported_on(self, os: &str, arch: &str) -> bool {
    match self {
      Engine::LlamaCpp => true,
      Engine::Omlx => os == "macos" && arch == "aarch64",
      Engine::Strata => matches!(
        (os, arch),
        ("macos", "aarch64") | ("windows", "x86_64") | ("linux", "x86_64") | ("linux", "aarch64")
      ),
    }
  }
}

// --- which architectures llama.cpp knows ------------------------------------------------------------

/// Parsed `llama_archs.json`: the llama.cpp tag it was generated from and its architectures.
struct LlamaArchs {
  tag: String,
  archs: HashSet<String>,
}

fn llama_archs() -> &'static LlamaArchs {
  static CELL: OnceLock<LlamaArchs> = OnceLock::new();
  CELL.get_or_init(|| {
    #[derive(Deserialize)]
    struct Raw {
      tag: String,
      archs: Vec<String>,
    }
    let raw: Raw = serde_json::from_str(LLAMA_ARCHS).expect("llama_archs.json is malformed");
    LlamaArchs { tag: raw.tag, archs: raw.archs.into_iter().collect() }
  })
}

/// llama.cpp tag the architecture list was generated from (must equal the pinned engine tag).
pub fn llama_archs_tag() -> &'static str {
  &llama_archs().tag
}

/// True when the pinned llama.cpp build can load a GGUF of this `general.architecture`.
pub fn llama_supports(arch: &str) -> bool {
  llama_archs().archs.contains(arch)
}

// --- routing -----------------------------------------------------------------------------------------

/// What is known about a repository or file before downloading it.
#[derive(Debug, Default)]
pub struct RepoSignals<'a> {
  /// `owner/name` (empty for a local file).
  pub repo: &'a str,
  /// Hugging Face tags (`gguf`, `mlx`, `strata`, `license:...`).
  pub tags: &'a [String],
  /// File paths of the repository, when the listing is known.
  pub files: &'a [String],
  /// `general.architecture` of a GGUF, when read from a listing or a header.
  pub gguf_arch: Option<&'a str>,
  /// Hugging Face `library_name` (`mlx` for MLX checkpoints).
  pub library: Option<&'a str>,
}

/// Outcome of [`route`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Route {
  pub engine: Engine,
  pub format: Format,
  /// False only for a GGUF that has to run on llama.cpp but whose architecture the pinned build
  /// does not know: the model would crash at load time. The UI then explains instead of offering it.
  pub arch_supported: bool,
}

/// Owner of the Strata project's official model packs on Hugging Face.
const STRATA_OWNER: &str = "strata-engine";

/// Picks the engine a repository needs.
///
/// Precedence, strongest signal first: Strata packs (`.strata` files, the `strata` tag, the
/// official owner) > MLX (`mlx` tag or library) > GGUF. A Strata repository also ships a GGUF (the
/// "PLE" lookup table, architecture `strata-ple`), which is a companion file and not a model that
/// llama.cpp could run, so Strata signals must win over the GGUF architecture.
pub fn route(sig: &RepoSignals) -> Route {
  let has_ext = |ext: &str| sig.files.iter().any(|f| f.to_ascii_lowercase().ends_with(ext));
  let tagged = |t: &str| sig.tags.iter().any(|x| x.eq_ignore_ascii_case(t));
  let owner = sig.repo.split('/').next().unwrap_or("");

  if has_ext(".strata") || tagged("strata") || owner.eq_ignore_ascii_case(STRATA_OWNER) {
    return Route { engine: Engine::Strata, format: Format::Strata, arch_supported: true };
  }
  if tagged("mlx") || sig.library.is_some_and(|l| l.eq_ignore_ascii_case("mlx")) {
    return Route { engine: Engine::Omlx, format: Format::Mlx, arch_supported: true };
  }
  // A GGUF whose architecture carries the Strata prefix is Strata-specific (it can only be loaded
  // by Strata's engine) even when the repository lacks the tags above.
  if sig.gguf_arch.is_some_and(|a| a.starts_with("strata")) {
    return Route { engine: Engine::Strata, format: Format::Strata, arch_supported: true };
  }
  Route {
    engine: Engine::LlamaCpp,
    format: Format::Gguf,
    arch_supported: sig.gguf_arch.is_none_or(llama_supports),
  }
}

// --- detection of engines AION does not install -------------------------------------------------------

/// Directories searched for engine executables besides `PATH`: a GUI app on macOS does not inherit
/// the shell's `PATH`, so Homebrew and the per-user bin folders must be listed explicitly.
fn search_dirs() -> Vec<PathBuf> {
  let mut dirs: Vec<PathBuf> =
    ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from).to_vec();
  if let Some(home) =
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
  {
    dirs.push(home.join(".local").join("bin"));
    dirs.push(home.join(".omlx").join("bin"));
  }
  if let Some(path) = std::env::var_os("PATH") {
    dirs.extend(std::env::split_paths(&path));
  }
  dirs
}

/// First existing executable called `name` (or `name.exe`) in `dirs`, preceded by `env_override`
/// when that variable points to a file (lets tests and power users pin an exact binary).
fn find_executable(env_override: &str, name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
  if let Some(p) = std::env::var_os(env_override).map(PathBuf::from)
    && p.is_file()
  {
    return Some(p);
  }
  let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
  dirs.iter().map(|d| d.join(&file)).find(|p| p.is_file())
}

/// The `strata` command line (installed by Strata's own installer, usually `~/.local/bin/strata`).
pub fn find_strata() -> Option<PathBuf> {
  find_executable("AION_STRATA", "strata", &search_dirs())
}

/// The `omlx` command line (installed by the oMLX app, Homebrew or pip).
pub fn find_omlx() -> Option<PathBuf> {
  find_executable("AION_OMLX", "omlx", &search_dirs())
}

/// First line printed by `exe args...`, with a hard time limit: a hung engine must not hang the
/// Engines tab. `None` when it cannot be run or prints nothing.
pub fn version_of(exe: &Path, args: &[&str]) -> Option<String> {
  let mut child = Command::new(exe)
    .args(args)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .ok()?;
  let start = Instant::now();
  loop {
    match child.try_wait().ok()? {
      Some(_) => break,
      None if start.elapsed() > Duration::from_secs(4) => {
        let _ = child.kill();
        let _ = child.wait();
        return None;
      }
      None => std::thread::sleep(Duration::from_millis(40)),
    }
  }
  let mut out = String::new();
  std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
  out.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(80).collect())
}

/// How the user installs an engine AION does not install itself (taken from each project's own
/// installation instructions).
#[derive(Debug, Clone, Serialize)]
pub struct InstallHint {
  /// Release / download page.
  pub url: &'static str,
  /// Shell command the user can run, when the project offers a one-line install.
  pub command: Option<&'static str>,
}

/// Everything the Engines tab shows about one engine.
#[derive(Debug, Clone, Serialize)]
pub struct EngineStatus {
  pub engine: Engine,
  pub name: &'static str,
  /// The engine exists for this operating system and CPU.
  pub supported_here: bool,
  pub installed: bool,
  pub path: Option<String>,
  pub version: Option<String>,
  /// AION installs and updates it itself (only llama.cpp).
  pub managed: bool,
  /// Model format the engine runs.
  pub format: Format,
  pub license: &'static str,
  pub install: Option<InstallHint>,
}

/// What `strata launch --plan` reports before anything is downloaded or started.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StrataPlan {
  /// Gigabytes Strata would download (0 when everything is already on disk).
  pub download_gb: f64,
  /// Strata's own sentence about the download and where it goes.
  pub text: String,
  /// Strata's own warnings (for example "may run slower" on this computer).
  pub warnings: Vec<String>,
  /// How Strata will draft tokens ahead (its own description).
  pub drafting: Option<String>,
}

/// Reads the JSON `strata launch --plan --output json` prints. The line that starts with `{` is
/// the answer; anything before it (progress text) is ignored.
pub fn parse_strata_plan(stdout: &str) -> Result<StrataPlan, String> {
  let line =
    stdout.lines().find(|l| l.trim_start().starts_with('{')).ok_or("Strata printed no plan")?;
  let v: serde_json::Value =
    serde_json::from_str(line).map_err(|e| format!("cannot read Strata's plan: {e}"))?;
  if v["ok"] != true {
    return Err(v["error"].as_str().unwrap_or("Strata refused the plan").to_owned());
  }
  let plan = &v["plan"];
  Ok(StrataPlan {
    download_gb: plan["download"]["gb"].as_f64().unwrap_or(0.0),
    text: plan["download"]["text"].as_str().unwrap_or("").to_owned(),
    warnings: plan["warnings"]
      .as_array()
      .map(|l| l.iter().filter_map(|w| w.as_str().map(str::to_owned)).collect())
      .unwrap_or_default(),
    drafting: plan["drafting"].as_str().map(str::to_owned),
  })
}

/// Asks Strata what launching this model would do (download size, warnings, drafter), without
/// downloading or starting anything. Blocking, bounded to 60 s: run it with `spawn_blocking`.
pub fn strata_plan(
  cli: &Path,
  family: &str,
  build: &str,
  context: u64,
  extra: &[String],
) -> Result<StrataPlan, String> {
  use std::process::{Command, Stdio};
  let mut child = Command::new(cli)
    .args([
      "launch",
      "--plan",
      "--output",
      "json",
      "--family",
      family,
      "--model",
      build,
      "--context",
    ])
    .arg(context.to_string())
    .args(["--access", "local", "--yes", "--no-tui"])
    .args(extra)
    .env("PI_OFFLINE", "1")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .map_err(|e| format!("cannot run strata: {e}"))?;
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
  loop {
    match child.try_wait() {
      Ok(Some(_)) => break,
      Ok(None) if std::time::Instant::now() < deadline => {
        std::thread::sleep(std::time::Duration::from_millis(50))
      }
      _ => {
        let _ = child.kill();
        return Err("Strata did not answer in time".into());
      }
    }
  }
  let mut out = String::new();
  if let Some(mut so) = child.stdout.take() {
    use std::io::Read;
    let _ = so.read_to_string(&mut out);
  }
  parse_strata_plan(&out)
}

/// Install instructions of Strata and oMLX for this operating system.
fn install_hint(engine: Engine) -> Option<InstallHint> {
  match engine {
    Engine::LlamaCpp => None,
    Engine::Strata => Some(InstallHint {
      url: "https://github.com/Niko1221/Strata/releases/latest",
      command: Some(if cfg!(windows) {
        "irm -TimeoutSec 120 https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex"
      } else {
        "curl -fsSL --connect-timeout 15 --max-time 120 https://github.com/Niko1221/Strata/releases/latest/download/install.sh -o install.sh && sh install.sh"
      }),
    }),
    Engine::Omlx => Some(InstallHint {
      url: "https://github.com/jundot/omlx/releases/latest",
      command: Some(
        "brew tap jundot/omlx https://github.com/jundot/omlx && brew install jundot/omlx/omlx",
      ),
    }),
  }
}

/// Detects Strata and oMLX (llama.cpp's own status comes from `models_engine`). Blocking: it runs
/// each engine's `--version`, so call it from `spawn_blocking`.
pub fn statuses() -> Vec<EngineStatus> {
  let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
  [Engine::Strata, Engine::Omlx]
    .into_iter()
    .map(|engine| {
      let supported_here = engine.supported_on(os, arch);
      let path = if supported_here {
        match engine {
          Engine::Strata => find_strata(),
          Engine::Omlx => find_omlx(),
          Engine::LlamaCpp => None,
        }
      } else {
        None
      };
      let version = path.as_deref().and_then(|p| version_of(p, &["--version"]));
      EngineStatus {
        engine,
        name: engine.name(),
        supported_here,
        installed: path.is_some(),
        path: path.map(|p| p.display().to_string()),
        version,
        managed: false,
        format: engine.format(),
        license: match engine {
          Engine::Strata => "MIT",
          _ => "Apache-2.0",
        },
        install: install_hint(engine),
      }
    })
    .collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: the answer Strata 0.2.31 really gave for `--plan` on Qwen4-35B-A3B Compact (captured
  /// from the installed CLI) is parsed into the download size, text, warning and drafter.
  #[test]
  fn strata_plan_is_parsed() {
    let real = r#"{"schema_version": 1, "ok": true, "plan": {"profile": "launch-compact-32k", "warnings": ["Qwen Qwen4-35B-A3B Compact: may run slower."], "download": {"gb": 28.1, "parts": [{"kind": "weights", "label": "the model", "gb": 28.1}], "engine_missing": true, "text": "About 28.1 GB to download: the model (28.1 GB)."}, "drafting": "Drafting: MTP sidecar (on; --mtp off turns it off)"}}"#;
    let p = parse_strata_plan(&format!("some progress text\n{real}\n")).unwrap();
    assert_eq!(p.download_gb, 28.1);
    assert!(p.text.starts_with("About 28.1 GB"));
    assert_eq!(p.warnings, ["Qwen Qwen4-35B-A3B Compact: may run slower."]);
    assert!(p.drafting.unwrap().contains("MTP sidecar"));
    assert!(parse_strata_plan("no json here").is_err());
    assert!(
      parse_strata_plan(r#"{"ok": false, "error": "unknown family"}"#)
        .unwrap_err()
        .contains("unknown family")
    );
  }

  fn sig<'a>(
    repo: &'a str,
    tags: &'a [String],
    files: &'a [String],
    arch: Option<&'a str>,
  ) -> RepoSignals<'a> {
    RepoSignals { repo, tags, files, gguf_arch: arch, library: None }
  }

  fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
  }

  /// The architecture list was generated for the llama.cpp tag the app installs; bumping
  /// `engine.json` without regenerating the list would let unsupported models through.
  #[test]
  fn arch_list_matches_pinned_engine() {
    let pin = include_str!("engine.json");
    let v: serde_json::Value = serde_json::from_str(pin).unwrap();
    assert_eq!(
      llama_archs_tag(),
      v["tag"].as_str().unwrap(),
      "run: python3 -I build/catalog/gen_llama_archs.py"
    );
  }

  /// Common architectures load; the Strata lookup table and made-up names do not.
  #[test]
  fn llama_supports_known_architectures_only() {
    for ok in ["llama", "qwen3", "qwen3moe", "gemma3", "gpt-oss", "qwen4exp"] {
      assert!(llama_supports(ok), "{ok}");
    }
    assert!(!llama_supports("strata-ple"));
    assert!(!llama_supports("not-an-architecture"));
  }

  /// The case that crashed the engine: the official Strata repository (tag `strata`, `.strata`
  /// packs, a `strata-ple` GGUF) must go to Strata, never to llama.cpp.
  #[test]
  fn strata_repository_routes_to_strata() {
    let tags = strings(&["gguf", "strata", "qwen4", "license:apache-2.0"]);
    let files = strings(&["Qwen4-35B-A3B-Compact.strata", "Qwen4-35B-A3B-PLE-Q4.gguf"]);
    let r = route(&sig("strata-engine/Qwen4-35B-A3B-Strata", &tags, &files, Some("strata-ple")));
    assert_eq!((r.engine, r.format), (Engine::Strata, Format::Strata));
    assert!(r.arch_supported);
  }

  /// Signals alone are enough: the official owner, a `.strata` file, or a `strata-*` architecture.
  #[test]
  fn strata_signals_each_route_to_strata() {
    assert_eq!(route(&sig("strata-engine/x", &[], &[], None)).engine, Engine::Strata);
    assert_eq!(
      route(&sig("someone/x", &[], &strings(&["m-Ultra.strata"]), None)).engine,
      Engine::Strata
    );
    assert_eq!(route(&sig("someone/x", &[], &[], Some("strata-ple"))).engine, Engine::Strata);
  }

  /// MLX checkpoints go to oMLX, by tag or by library.
  #[test]
  fn mlx_repository_routes_to_omlx() {
    let tags = strings(&["mlx", "safetensors"]);
    let r = route(&sig("mlx-community/Qwen3-8B-4bit", &tags, &[], None));
    assert_eq!((r.engine, r.format), (Engine::Omlx, Format::Mlx));
    let lib = RepoSignals { repo: "a/b", library: Some("mlx"), ..Default::default() };
    assert_eq!(route(&lib).engine, Engine::Omlx);
  }

  /// A normal GGUF stays on llama.cpp; an unknown architecture is flagged, not silently offered.
  #[test]
  fn gguf_goes_to_llama_cpp_and_flags_unknown_architectures() {
    let tags = strings(&["gguf"]);
    let ok = route(&sig("unsloth/Qwen3-8B-GGUF", &tags, &[], Some("qwen3")));
    assert_eq!((ok.engine, ok.arch_supported), (Engine::LlamaCpp, true));
    let bad = route(&sig("someone/new-model-GGUF", &tags, &[], Some("brand-new-arch")));
    assert_eq!((bad.engine, bad.arch_supported), (Engine::LlamaCpp, false));
    // Without a known architecture there is nothing to refuse yet.
    assert!(route(&sig("a/b", &tags, &[], None)).arch_supported);
  }

  /// oMLX needs Apple Silicon; Strata does not run on Intel Macs.
  #[test]
  fn platform_support() {
    assert!(Engine::Omlx.supported_on("macos", "aarch64"));
    assert!(!Engine::Omlx.supported_on("linux", "x86_64"));
    assert!(!Engine::Omlx.supported_on("macos", "x86_64"));
    assert!(Engine::Strata.supported_on("windows", "x86_64"));
    assert!(!Engine::Strata.supported_on("macos", "x86_64"));
    assert!(Engine::LlamaCpp.supported_on("freebsd", "riscv64"));
  }

  /// `AION_STRATA` pins an exact binary, and a missing file is not "found".
  #[test]
  fn executable_override_and_search() {
    let dir = std::env::temp_dir().join(format!("aion-engines-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let exe = dir.join(if cfg!(windows) { "fakeeng.exe" } else { "fakeeng" });
    assert!(
      find_executable("AION_TEST_NO_SUCH_VAR", "fakeeng", std::slice::from_ref(&dir)).is_none()
    );
    std::fs::write(&exe, b"x").unwrap();
    assert_eq!(
      find_executable("AION_TEST_NO_SUCH_VAR", "fakeeng", std::slice::from_ref(&dir)),
      Some(exe)
    );
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Asks the Strata installed on this computer for a plan (needs Strata installed; downloads and
  /// starts nothing): `cargo test live_strata_plan -- --ignored --nocapture`.
  #[test]
  #[ignore]
  fn live_strata_plan() {
    let cli = find_strata().expect("strata is not installed");
    println!("strata {:?} at {}", version_of(&cli, &["--version"]), cli.display());
    for build in ["Compact", "Balanced"] {
      let plan =
        strata_plan(&cli, "qwen4-35b-a3b", build, 32_768, &["--drafting".into(), "dflash2".into()])
          .unwrap();
      println!("{build}: {plan:?}");
      assert!(plan.download_gb > 0.0 || plan.text.contains("already"));
    }
    assert!(strata_plan(&cli, "no-such-family", "x", 4096, &[]).is_err());
  }
}
