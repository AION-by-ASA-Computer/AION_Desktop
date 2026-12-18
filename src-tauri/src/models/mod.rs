//! Local models: hardware detection, catalog, recommendations, downloads and the inference engine.
//!
//! Role: the Rust side of the Models screens (docs/architettura.md, "Modelli locali: schermate",
//! command contract `models_*`). The WebView only sends ids (`model_id`, `quant_id`) and a few
//! numbers; URLs, file paths, hashes and the engine command line are resolved here.
//!
//! Submodules: [`hardware`] (what the PC can run), [`catalog`] (what we offer), [`recommend`]
//! (what fits and how fast), [`resources`] (what is free right now), [`download`] (resumable
//! verified downloads), [`runtime`] (the llama-server process), [`custom`] + [`gguf`] (models
//! added by the user).

pub mod catalog;
pub mod custom;
pub mod discover;
pub mod download;
pub mod engines;
pub mod external;
pub mod gateway;
pub mod gguf;
pub mod hardware;
pub mod installer;
pub mod pi_config;
pub mod remote;
pub mod options;
pub mod recommend;
pub mod resources;
pub mod runtime;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use catalog::{Catalog, Model, Quant};
use download::{DownloadManager, Progress};
use engines::Engine;
use hardware::Hardware;
use options::LaunchOptions;
use recommend::{ModelRecommendation, Placement};
use resources::{LiveResources, ResourceCheck};
use runtime::{LaunchSpec, RunState, RuntimeManager, RuntimeStatus};

/// Event carrying [`LiveResources`] while the Models screen watches them.
const RESOURCES_EVENT: &str = "models://resources";
/// Context we start with by default: enough for chats with documents and tools, and half the
/// memory (and load time) of the model's full window. The user can raise it before launching.
const DEFAULT_LAUNCH_CONTEXT: u64 = 32_768;

/// Shell state of the models feature, managed by Tauri (see `lib.rs`).
pub struct ModelsState {
  embedded: Catalog,
  /// User-added models; loaded from `custom.json` on first use.
  custom: Mutex<Option<Vec<Model>>>,
  downloads: Arc<DownloadManager>,
  /// The single running engine. Public so `pi.rs` can read the endpoint it must connect to.
  pub runtime: RuntimeManager,
  /// Stable local API (fixed port, one key per app) in front of whatever engine is running.
  pub gateway: Arc<gateway::Gateway>,
  /// Last hardware snapshot. Detection can spawn `nvidia-smi`, so it is cached and only
  /// refreshed on request.
  hardware: Mutex<Option<Hardware>>,
  /// True while a resource-watch loop is running (see [`models_resources_watch`]).
  watching: AtomicBool,
  /// Progress of the engine installation (one at a time).
  install: Mutex<installer::InstallProgress>,
}

impl ModelsState {
  /// Builds the state. The runtime's status events go to the UI, and when a model becomes ready
  /// or stops, pi is restarted (if idle) so its llama.cpp provider points at the right server.
  pub fn new(app: &AppHandle) -> Self {
    let handle = app.clone();
    let last = Mutex::new(RunState::Stopped);
    let runtime = RuntimeManager::new(move |status: &RuntimeStatus| {
      let _ = handle.emit(runtime::EVENT, status);
      let mut prev = last.lock().unwrap();
      // Pi only needs a restart when a server appears or disappears under it.
      let changed = (status.state == RunState::Ready)
        || (*prev == RunState::Ready && status.state != RunState::Ready);
      *prev = status.state;
      if changed {
        let h = handle.clone();
        // On its own thread: this callback runs under the runtime lock, and a pi restart waits
        // for the old process to exit.
        std::thread::spawn(move || {
          // Engines other than llama.cpp reach pi as a custom provider: point it at the running
          // server (or remove it) BEFORE pi restarts, since pi reads models.json at startup.
          if let Some(models) = h.try_state::<ModelsState>() {
            let _ = external::sync_local_provider(&h, models.runtime.local_provider());
          }
          if let Some(pi) = h.try_state::<crate::pi::PiState>() {
            let _ = pi.restart_if_idle();
          }
        });
      }
    });
    // The gateway asks the runtime, at every request, which engine is up right now.
    let rt = runtime.clone();
    let gateway = gateway::Gateway::new(
      Arc::new(gateway::KeychainVault),
      move || rt.upstream(),
      &app.path().app_data_dir().map(|d| d.join("models")).unwrap_or_default(),
    );
    gateway.start();
    Self {
      embedded: Catalog::embedded(),
      custom: Mutex::new(None),
      downloads: Arc::new(DownloadManager::default()),
      runtime,
      gateway,
      hardware: Mutex::new(None),
      watching: AtomicBool::new(false),
      install: Mutex::new(installer::InstallProgress::idle()),
    }
  }

  /// Embedded catalog followed by the user's custom models.
  fn all(&self, app: &AppHandle) -> Vec<Model> {
    let mut custom = self.custom.lock().unwrap();
    if custom.is_none() {
      *custom = Some(models_dir(app).map(|d| custom::load(&d)).unwrap_or_default());
    }
    let mut all = self.embedded.models.clone();
    all.extend(custom.clone().unwrap_or_default());
    all
  }

  fn find(&self, app: &AppHandle, id: &str) -> Option<Model> {
    self.all(app).into_iter().find(|m| m.id == id)
  }

  /// Runs `f` on the custom list and saves it.
  fn edit_custom(&self, app: &AppHandle, f: impl FnOnce(&mut Vec<Model>)) -> Result<(), String> {
    let dir = models_dir(app)?;
    let _ = self.all(app); // make sure the list is loaded
    let mut guard = self.custom.lock().unwrap();
    let list = guard.get_or_insert_with(Vec::new);
    f(list);
    custom::save(&dir, list)
  }

  /// Stops the engine; called when the app exits so no engine process is left behind.
  pub fn shutdown(&self) {
    self.watching.store(false, Ordering::Relaxed);
    self.runtime.stop();
  }
}

/// Folder holding the model files: `<app data dir>/models`. (A user-configurable location is
/// planned; every function takes the folder as a parameter so that change stays local.)
pub(crate) fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
  app.path().app_data_dir().map(|d| d.join("models")).map_err(|e| format!("no app data dir: {e}"))
}

/// Folder where the app keeps its own engine build (`<app data dir>/runtime`).
fn runtime_dir(app: &AppHandle) -> PathBuf {
  app.path().app_data_dir().map(|d| d.join("runtime")).unwrap_or_default()
}

/// Whether the engine's executable exists on this computer (a quick file-system check).
fn engine_installed(app: &AppHandle, engine: Engine) -> bool {
  match engine {
    Engine::LlamaCpp => runtime::find_engine(&runtime_dir(app)).is_some(),
    Engine::Strata => engines::find_strata().is_some(),
    Engine::Omlx => engines::find_omlx().is_some(),
  }
}

/// Returns the cached hardware snapshot, detecting it first when needed or when `refresh`.
/// Runs the blocking detection off the async runtime's worker threads.
pub(crate) async fn hardware_snapshot(
  app: &AppHandle,
  state: &ModelsState,
  refresh: bool,
) -> Result<Hardware, String> {
  if !refresh && let Some(hw) = state.hardware.lock().unwrap().clone() {
    return Ok(hw);
  }
  let dir = models_dir(app)?;
  let hw = tauri::async_runtime::spawn_blocking(move || hardware::detect(&dir))
    .await
    .map_err(|e| format!("hardware detection failed: {e}"))?;
  *state.hardware.lock().unwrap() = Some(hw.clone());
  Ok(hw)
}

async fn live_resources(state: &ModelsState) -> Result<LiveResources, String> {
  let pid = state.runtime.status().pid;
  tauri::async_runtime::spawn_blocking(move || resources::sample(pid))
    .await
    .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------------------------
// Hardware, catalog, resources
// ---------------------------------------------------------------------------------------------

/// Command `models_hardware`: the hardware snapshot (Hardware panel).
#[tauri::command]
pub async fn models_hardware(
  app: AppHandle,
  state: State<'_, ModelsState>,
  refresh: Option<bool>,
) -> Result<Hardware, String> {
  hardware_snapshot(&app, &state, refresh.unwrap_or(false)).await
}

/// One catalog row for the UI: the model facts plus the recommendation for this computer.
#[derive(Serialize)]
pub struct CatalogEntry {
  #[serde(flatten)]
  pub model: Model,
  pub recommendation: ModelRecommendation,
}

/// Command `models_catalog`: every model (curated and custom), best recommendation first.
#[tauri::command]
pub async fn models_catalog(
  app: AppHandle,
  state: State<'_, ModelsState>,
) -> Result<Vec<CatalogEntry>, String> {
  let hw = hardware_snapshot(&app, &state, false).await?;
  let dir = models_dir(&app)?;
  let catalog = Catalog { schema: 1, models: state.all(&app) };
  let recs = recommend::recommend_all(&hw, &catalog, &|m, q| download::is_installed(&dir, m, q));
  Ok(
    recs
      .into_iter()
      .filter_map(|r| {
        catalog.model(&r.model_id).cloned().map(|model| CatalogEntry { model, recommendation: r })
      })
      .collect(),
  )
}

/// A downloaded model that can be launched, with its live pre-launch check.
#[derive(Serialize)]
pub struct ReadyModel {
  pub model_id: String,
  pub quant_id: String,
  pub name: String,
  pub developer: String,
  pub license: String,
  pub capabilities: Vec<String>,
  pub tool_tested: bool,
  pub custom: bool,
  pub arch_estimated: bool,
  /// Engine that runs the model, and whether it is installed on this computer. A model whose
  /// engine is missing stays listed: starting it tells the user what to install.
  pub engine: Engine,
  pub engine_installed: bool,
  /// AION knows how to launch it (false only for a Strata family without a launch recipe).
  pub launchable: bool,
  pub size_bytes: u64,
  pub path: String,
  /// Contexts the user may choose, largest first.
  pub context_options: Vec<u64>,
  /// Context preselected for the launch.
  pub default_context: u64,
  pub est_tokens_per_s: Option<f64>,
  pub speed_approximate: bool,
  /// Result of the resource check at `default_context`, against what is free now.
  pub check: ResourceCheck,
  /// This is the model the engine is running (or loading) right now.
  pub running: bool,
}

/// Picks the launch context: the default, or the largest the computer can serve if smaller.
fn pick_context(options: &[u64], servable: Option<u64>) -> u64 {
  let cap = servable.unwrap_or(0);
  options
    .iter()
    .copied()
    .filter(|&c| c <= cap)
    .find(|&c| c <= DEFAULT_LAUNCH_CONTEXT)
    .or_else(|| options.last().copied())
    .unwrap_or(DEFAULT_LAUNCH_CONTEXT)
}

/// Command `models_ready`: the models on disk, ready to start, each with a live resource check.
#[tauri::command]
pub async fn models_ready(
  app: AppHandle,
  state: State<'_, ModelsState>,
) -> Result<Vec<ReadyModel>, String> {
  let hw = hardware_snapshot(&app, &state, false).await?;
  let live = live_resources(&state).await?;
  let dir = models_dir(&app)?;
  let status = state.runtime.status();
  let active = matches!(status.state, RunState::Starting | RunState::Ready);
  let reclaimable = if active { status.need_bytes.unwrap_or(0) } else { 0 };

  let mut out = Vec::new();
  for m in state.all(&app) {
    let options = recommend::context_options(&m);
    for q in &m.quants {
      if !download::is_installed(&dir, &m, q) {
        continue;
      }
      let a = recommend::assess_quant(&hw, &m, q, true);
      let ctx = pick_context(&options, a.context_tokens);
      out.push(ReadyModel {
        model_id: m.id.clone(),
        quant_id: q.id.clone(),
        name: m.name.clone(),
        developer: m.developer.clone(),
        license: m.license.id.clone(),
        capabilities: m.capabilities.clone(),
        tool_tested: m.tool_tested,
        custom: m.custom,
        arch_estimated: m.arch_estimated,
        // A model stored by an older build under the wrong engine is shown (and started) with
        // the engine its repository needs; `models_runtime_start` repairs the stored entry.
        engine: custom::effective_engine(&m),
        engine_installed: engine_installed(&app, custom::effective_engine(&m)),
        launchable: custom::effective_engine(&m) != Engine::Strata
          || m.strata_family.is_some()
          || custom::effective_engine(&m) != m.engine,
        size_bytes: q.size_bytes,
        path: download::final_path(&dir, &m, q).display().to_string(),
        context_options: options.clone(),
        default_context: ctx,
        est_tokens_per_s: a.est_tokens_per_s,
        speed_approximate: a.speed_approximate || m.arch_estimated,
        check: resources::check(&hw, &live, &m, q, ctx, reclaimable),
        running: active
          && status.model_id.as_deref() == Some(&m.id)
          && status.quant_id.as_deref() == Some(&q.id),
      });
    }
  }
  Ok(out)
}

/// Command `models_resources`: free memory, VRAM and engine footprint right now.
#[tauri::command]
pub async fn models_resources(state: State<'_, ModelsState>) -> Result<LiveResources, String> {
  live_resources(&state).await
}

/// Command `models_resources_watch`: starts or stops pushing [`LiveResources`] to the UI every
/// 2 seconds as `models://resources`. The UI enables it only while the Models screen is open,
/// so nothing is sampled in the background otherwise.
#[tauri::command]
pub fn models_resources_watch(app: AppHandle, state: State<'_, ModelsState>, enable: bool) {
  if !enable {
    state.watching.store(false, Ordering::Relaxed);
    return;
  }
  if state.watching.swap(true, Ordering::Relaxed) {
    return; // already running
  }
  tauri::async_runtime::spawn(async move {
    loop {
      let Some(state) = app.try_state::<ModelsState>() else { return };
      if !state.watching.load(Ordering::Relaxed) {
        return;
      }
      if let Ok(live) = live_resources(&state).await {
        let _ = app.emit(RESOURCES_EVENT, live);
      }
      tokio::time::sleep(Duration::from_secs(2)).await;
    }
  });
}

/// Command `models_resource_check`: live check for one quant at a chosen context (the launch
/// panel calls it when the user changes the context).
#[tauri::command]
pub async fn models_resource_check(
  app: AppHandle,
  state: State<'_, ModelsState>,
  model_id: String,
  quant_id: String,
  context: u64,
) -> Result<ResourceCheck, String> {
  let hw = hardware_snapshot(&app, &state, false).await?;
  let live = live_resources(&state).await?;
  let model = state.find(&app, &model_id).ok_or("unknown model")?;
  let quant = model.quant(&quant_id).ok_or("unknown quantization")?;
  let status = state.runtime.status();
  let reclaimable = if matches!(status.state, RunState::Starting | RunState::Ready) {
    status.need_bytes.unwrap_or(0)
  } else {
    0
  };
  Ok(resources::check(&hw, &live, &model, quant, context, reclaimable))
}

// ---------------------------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------------------------

/// Command `models_download_start`: starts or resumes a download. `accept_license` must be true
/// for models whose license needs explicit acceptance (Gemma, Llama): the shell enforces it, the
/// UI dialog is only the way to collect it.
#[tauri::command]
pub async fn models_download_start(
  app: AppHandle,
  state: State<'_, ModelsState>,
  model_id: String,
  quant_id: String,
  accept_license: bool,
) -> Result<(), String> {
  let model = state.find(&app, &model_id).ok_or("unknown model")?;
  let quant: Quant = model.quant(&quant_id).ok_or("unknown quantization")?.clone();
  if model.local_path.is_some() {
    return Err("this model is a local file: there is nothing to download".into());
  }
  // No hash is required here: catalog files always carry one (enforced by a catalog test), while
  // files of user-added models may not (MLX folders mix plain and LFS files, and Hugging Face
  // publishes a SHA-256 only for LFS files). `download::verify` checks the hash when there is one
  // and the exact size otherwise, so an incomplete or truncated file is still rejected.
  if model.license.requires_acceptance && !accept_license {
    return Err(format!("the {} license must be accepted before downloading", model.license.id));
  }
  let dir = models_dir(&app)?;
  let probe = dir.clone();
  let free = tauri::async_runtime::spawn_blocking(move || hardware::free_disk_bytes(&probe))
    .await
    .map_err(|e| e.to_string())?;
  state.downloads.start(app, dir, model, quant, free)
}

/// Command `models_download_pause`: stops a running download keeping the partial file.
#[tauri::command]
pub fn models_download_pause(state: State<'_, ModelsState>, model_id: String, quant_id: String) {
  state.downloads.pause(&model_id, &quant_id);
}

/// Command `models_download_cancel`: stops a running download and deletes the partial file.
#[tauri::command]
pub fn models_download_cancel(state: State<'_, ModelsState>, model_id: String, quant_id: String) {
  state.downloads.cancel(&model_id, &quant_id);
}

/// Command `models_download_status`: progress of every download of this run.
#[tauri::command]
pub fn models_download_status(state: State<'_, ModelsState>) -> Vec<Progress> {
  state.downloads.statuses()
}

/// Command `models_delete`: removes an installed (or partial) model file. A running model is
/// stopped first (its file is in use). A local file is never deleted, only left alone.
#[tauri::command]
pub fn models_delete(
  app: AppHandle,
  state: State<'_, ModelsState>,
  model_id: String,
  quant_id: String,
) -> Result<(), String> {
  let model = state.find(&app, &model_id).ok_or("unknown model")?;
  let quant = model.quant(&quant_id).ok_or("unknown quantization")?;
  let st = state.runtime.status();
  if st.model_id.as_deref() == Some(&model_id) && st.quant_id.as_deref() == Some(&quant_id) {
    state.runtime.stop();
  }
  download::delete_files(&models_dir(&app)?, &model, quant)
    .map_err(|e| format!("cannot delete the file: {e}"))
}

// ---------------------------------------------------------------------------------------------
// Engine (llama-server)
// ---------------------------------------------------------------------------------------------

/// Whether an engine binary is available, and where.
#[derive(Serialize)]
pub struct EngineInfo {
  pub found: bool,
  pub path: Option<String>,
  /// Folder where the app keeps the engine it installs.
  pub runtime_dir: String,
  /// Build installed by the app (`installer.rs`), when there is one.
  pub installed_tag: Option<String>,
  pub installed_variant: Option<String>,
  /// Build the app would install now.
  pub pinned_tag: String,
}

/// Command `models_engine`: looks for llama-server and reports the app-managed build.
#[tauri::command]
pub fn models_engine(app: AppHandle) -> EngineInfo {
  let dir = runtime_dir(&app);
  let path = runtime::find_engine(&dir);
  let installed = installer::installed(&dir).map(|(rec, _)| rec);
  EngineInfo {
    found: path.is_some(),
    path: path.map(|p| p.display().to_string()),
    runtime_dir: dir.display().to_string(),
    installed_tag: installed.as_ref().map(|r| r.tag.clone()),
    installed_variant: installed.map(|r| r.variant),
    pinned_tag: installer::pinned().tag,
  }
}

/// Command `models_engines`: every engine AION can drive (llama.cpp, Strata, oMLX) with whether it
/// is installed here, its version and how to install it. llama.cpp is installed by AION itself
/// (see `models_engine_install`); the others are third-party apps the user installs.
#[tauri::command]
pub async fn models_engines(app: AppHandle) -> Result<Vec<engines::EngineStatus>, String> {
  let dir = runtime_dir(&app);
  // `--version` of each engine is run with a time limit: keep it off the async workers.
  let mut list =
    tauri::async_runtime::spawn_blocking(engines::statuses).await.map_err(|e| e.to_string())?;
  let path = runtime::find_engine(&dir);
  let installed = installer::installed(&dir).map(|(rec, _)| rec);
  list.insert(
    0,
    engines::EngineStatus {
      engine: Engine::LlamaCpp,
      name: Engine::LlamaCpp.name(),
      supported_here: true,
      installed: path.is_some(),
      path: path.map(|p| p.display().to_string()),
      version: installed.map(|r| r.tag),
      managed: true,
      format: Engine::LlamaCpp.format(),
      license: "MIT",
      install: None,
    },
  );
  Ok(list)
}

/// GitHub API root; overridable for tests and mirrors.
fn github_api() -> String {
  std::env::var("AION_GITHUB_API").unwrap_or_else(|_| "https://api.github.com".into())
}

/// Installation options for this computer.
async fn install_options(
  app: &AppHandle,
  state: &ModelsState,
) -> Result<installer::Options, String> {
  let hw = hardware_snapshot(app, state, false).await?;
  let cuda = if hw.backend == hardware::Backend::Cuda {
    tokio::task::spawn_blocking(installer::detect_cuda_version).await.ok().flatten()
  } else {
    None
  };
  let pin = installer::pinned();
  Ok(installer::Options {
    runtime_dir: runtime_dir(app),
    api_base: github_api(),
    repo: pin.repo,
    tag: pin.tag,
    os: std::env::consts::OS.into(),
    arch: std::env::consts::ARCH.into(),
    backend: hw.backend,
    cuda,
  })
}

/// What `models_engine_plan` tells the UI before installing.
#[derive(Serialize)]
pub struct EnginePlan {
  pub tag: String,
  /// Build that matches this computer (`macos-arm64`, `win-cuda-12.4-x64`...).
  pub variant: String,
  pub size_bytes: u64,
}

/// Command `models_engine_plan`: which engine build would be installed and how big it is.
#[tauri::command]
pub async fn models_engine_plan(
  app: AppHandle,
  state: State<'_, ModelsState>,
) -> Result<EnginePlan, String> {
  let o = install_options(&app, &state).await?;
  let url =
    format!("{}/repos/{}/releases/tags/{}", o.api_base.trim_end_matches('/'), o.repo, o.tag);
  let release: serde_json::Value = reqwest::Client::builder()
    .user_agent("AION-Desktop")
    .build()
    .map_err(|e| e.to_string())?
    .get(url)
    .send()
    .await
    .and_then(|r| r.error_for_status())
    .map_err(|e| format!("cannot read the engine release: {e}"))?
    .json()
    .await
    .map_err(|e| e.to_string())?;
  let plan =
    installer::select(&o.os, &o.arch, o.backend, o.cuda, &installer::parse_assets(&release))
      .ok_or("unsupported_platform: no engine build for this computer")?;
  Ok(EnginePlan {
    tag: o.tag,
    variant: plan.variant,
    size_bytes: plan.assets.iter().map(|a| a.size).sum(),
  })
}

/// Command `models_engine_install`: downloads and installs the engine in the background;
/// progress arrives on `models://engine-install`. Stops a running engine first (its binary is
/// about to be replaced).
#[tauri::command]
pub async fn models_engine_install(
  app: AppHandle,
  state: State<'_, ModelsState>,
) -> Result<(), String> {
  {
    let cur = state.install.lock().unwrap();
    if !matches!(
      cur.state,
      installer::InstallState::Idle
        | installer::InstallState::Done
        | installer::InstallState::Failed
    ) {
      return Err("an installation is already running".into());
    }
  }
  let opts = install_options(&app, &state).await?;
  state.runtime.stop();
  let handle = app.clone();
  tauri::async_runtime::spawn(async move {
    let emit = |p: &installer::InstallProgress| {
      *handle.state::<ModelsState>().install.lock().unwrap() = p.clone();
      let _ = handle.emit(installer::EVENT, p);
    };
    emit(&installer::InstallProgress {
      state: installer::InstallState::Resolving,
      tag: opts.tag.clone(),
      variant: None,
      downloaded_bytes: 0,
      total_bytes: 0,
      error: None,
    });
    let tag = opts.tag.clone();
    if let Err(e) = installer::install(opts, &emit).await {
      emit(&installer::InstallProgress {
        state: installer::InstallState::Failed,
        tag,
        variant: None,
        downloaded_bytes: 0,
        total_bytes: 0,
        error: Some(e),
      });
    }
  });
  Ok(())
}

/// Command `models_engine_install_status`: last known installation progress.
#[tauri::command]
pub fn models_engine_install_status(state: State<'_, ModelsState>) -> installer::InstallProgress {
  state.install.lock().unwrap().clone()
}

/// Command `models_runtime_start`: launches the engine the model needs (llama.cpp, oMLX or
/// Strata), replacing whatever engine is running: starting a model of another engine is how the
/// app switches engine. Errors start with a code the UI maps to a message: `engine_missing:<engine>`
/// (the engine is not installed), `unsupported_arch:<arch>` (llama.cpp cannot load that GGUF),
/// `unsupported_platform`, `not_launchable`, `not_installed`, `does_not_fit`,
/// `insufficient_memory` (unless `force`).
#[tauri::command]
pub async fn models_runtime_start(
  app: AppHandle,
  state: State<'_, ModelsState>,
  model_id: String,
  quant_id: String,
  context: Option<u64>,
  force: Option<bool>,
  options: Option<LaunchOptions>,
) -> Result<(), String> {
  let mut model = state.find(&app, &model_id).ok_or("unknown model")?;
  let mut quant_id = quant_id;
  let dir = models_dir(&app)?;
  // A model stored under the wrong engine (for example a Strata repository saved as llama.cpp by an
  // older build) is rebuilt for the engine it needs, so it starts there without any user action.
  if let Some(fresh) = reroute_stale(&app, &state, &model, &dir).await? {
    // The old quantizations (e.g. Strata's lookup-table GGUF) do not exist any more: use the first build.
    quant_id =
      fresh.quants.first().map(|q| q.id.clone()).ok_or("the repository has no usable version")?;
    model = fresh;
  }
  let quant = model.quant(&quant_id).ok_or("unknown quantization")?.clone();
  let options = options.unwrap_or_default();
  options.validate(model.engine).map_err(|e| e.to_string())?;
  if !download::is_installed(&dir, &model, &quant) {
    return Err("not_installed: download the model first".into());
  }
  if !model.engine.supported_on(std::env::consts::OS, std::env::consts::ARCH) {
    return Err(format!(
      "unsupported_platform: {} does not run on this computer",
      model.engine.name()
    ));
  }
  let hw = hardware_snapshot(&app, &state, false).await?;
  let live = live_resources(&state).await?;
  let ctx = context.unwrap_or_else(|| {
    pick_context(
      &recommend::context_options(&model),
      recommend::assess_quant(&hw, &model, &quant, true).context_tokens,
    )
  });
  let status = state.runtime.status();
  let reclaimable = if matches!(status.state, RunState::Starting | RunState::Ready) {
    status.need_bytes.unwrap_or(0)
  } else {
    0
  };
  let plan = recommend::plan_at(&hw, &model, &quant, ctx);
  let check = resources::check(&hw, &live, &model, &quant, ctx, reclaimable);
  // Diagnostics for "why is this model refused?": the readings the decision is based on. They are
  // numbers only (no paths, no secrets) and end up in the app log next to pi's.
  log::info!(
    "start {}/{}: ctx={} ram_total={}MiB ram_available={}MiB vram_free={:?} gpu={} -> {:?}, need={}MiB free={}MiB pool={}",
    model_id,
    quant_id,
    ctx,
    live.ram_total_bytes >> 20,
    live.ram_available_bytes >> 20,
    live.vram_free_bytes.map(|v| v >> 20),
    hw.gpu().map_or("none", |g| g.name.as_str()),
    check.level,
    check.need_bytes >> 20,
    check.free_bytes >> 20,
    check.pool,
  );

  let (launch, need_bytes) = match model.engine {
    Engine::LlamaCpp => {
      let engine = runtime::find_engine(&runtime_dir(&app))
        .ok_or("engine_missing:llama_cpp: llama-server was not found")?;
      let file = download::final_path(&dir, &model, &quant);
      // Preflight: a GGUF of an architecture this llama.cpp build lacks would only crash at load.
      if let Ok(f) = std::fs::File::open(&file)
        && let Ok(h) = gguf::read_header(std::io::BufReader::new(f))
        && !engines::llama_supports(&h.architecture)
      {
        return Err(format!(
          "unsupported_arch:{}: this llama.cpp build ({}) cannot load this model",
          h.architecture,
          engines::llama_archs_tag()
        ));
      }
      let plan =
        plan.ok_or("does_not_fit: this model does not fit this computer at that context")?;
      if check.level == resources::Level::Insufficient && !force.unwrap_or(false) {
        return Err("insufficient_memory: not enough free memory right now; close other apps or pick a smaller context".into());
      }
      // Placement is left to llama.cpp's own memory fit (no `-ngl`) unless the machine has no
      // accelerator at all. Passing "all layers" here would switch that fit off, and a KV cache
      // that is larger than our estimate (some GGUF headers understate the layer count) would
      // then crash the GPU backend with an out-of-memory error instead of spilling to RAM.
      let gpu_layers = match plan.placement {
        Placement::Cpu => Some(0),
        Placement::Gpu | Placement::Unified | Placement::Hybrid => None,
      };
      // Speculative decoding: the draft model is chosen by catalog id and must itself be a
      // downloaded GGUF; it is turned into a path here, inside the models folder.
      let draft_path = match &options.draft_model {
        Some(d) => {
          let dm = state
            .find(&app, &d.model_id)
            .filter(|m| m.engine == Engine::LlamaCpp)
            .ok_or("invalid_options: the draft model is not a GGUF model")?;
          let dq = dm.quant(&d.quant_id).ok_or("invalid_options: unknown draft quantization")?;
          if !download::is_installed(&dir, &dm, dq) {
            return Err("invalid_options: download the draft model first".into());
          }
          Some(download::final_path(&dir, &dm, dq))
        }
        None => None,
      };
      // The user's layer count wins over AION's own placement.
      let gpu_layers = options.gpu_layers.or(gpu_layers);
      let extra = options.llama_args(draft_path.as_deref());
      (runtime::Launch::LlamaCpp { engine, model_file: file, gpu_layers, extra }, plan.need_bytes)
    }
    Engine::Omlx => {
      let engine = engines::find_omlx().ok_or("engine_missing:omlx: oMLX was not found")?;
      let plan =
        plan.ok_or("does_not_fit: this model does not fit this computer at that context")?;
      if check.level == resources::Level::Insufficient && !force.unwrap_or(false) {
        return Err("insufficient_memory: not enough free memory right now; close other apps or pick a smaller model".into());
      }
      (
        runtime::Launch::Omlx {
          engine,
          models_root: download::mlx_root(&dir),
          base_path: runtime_dir(&app).join("omlx-data"),
        },
        plan.need_bytes,
      )
    }
    Engine::Strata => {
      let cli =
        engines::find_strata().ok_or("engine_missing:strata: the strata command was not found")?;
      let family = model
        .strata_family
        .clone()
        .ok_or("not_launchable: AION cannot launch this Strata model yet; run it from Strata")?;
      // Strata does its own fit (it streams experts from RAM or disk when the card is small), so
      // our estimate is advisory here: it never blocks the launch.
      let launch = runtime::Launch::Strata {
        cli,
        family,
        build: quant.id.clone(),
        parallel: options.parallel.unwrap_or(1),
        extra: options.strata_args(),
      };
      (launch, plan.map(|p| p.need_bytes).unwrap_or(quant.size_bytes))
    }
  };
  let spec = LaunchSpec { launch, model_id, quant_id, context_tokens: ctx, need_bytes };
  // Spawning replaces the old engine and waits for it to exit: do it off the async workers.
  let rt = state.runtime.clone();
  tauri::async_runtime::spawn_blocking(move || rt.start(spec)).await.map_err(|e| e.to_string())?
}

/// Rebuilds a stored model whose engine is out of date (see [`custom::effective_engine`]) from
/// its repository and saves it in place of the old entry, deleting the files the old entry had
/// (they were downloaded by AION and are useless to the new engine). `None` when nothing is stale.
///
/// Errors when the repository cannot be read (offline): the model then cannot be started, and
/// the user is told why instead of getting a crash from the wrong engine.
async fn reroute_stale(
  app: &AppHandle,
  state: &ModelsState,
  model: &Model,
  dir: &std::path::Path,
) -> Result<Option<Model>, String> {
  if custom::effective_engine(model) == model.engine {
    return Ok(None);
  }
  let fresh = custom::build_from_hf(&model.source.repo, &[])
    .await
    .map_err(|e| format!("cannot switch this model to its engine: {e}"))?;
  if fresh.engine == model.engine {
    return Ok(None);
  }
  for q in &model.quants {
    // Best effort: a missing file is not an error.
    let _ = download::delete_files(dir, model, q);
  }
  let saved = fresh.clone();
  state.edit_custom(app, |list| custom::upsert(list, saved))?;
  Ok(Some(fresh))
}

/// Command `models_strata_plan`: what starting a Strata model would do (download size, warnings,
/// drafter), asked to Strata itself, without downloading or starting anything.
#[tauri::command]
pub async fn models_strata_plan(
  app: AppHandle,
  state: State<'_, ModelsState>,
  model_id: String,
  quant_id: String,
  context: Option<u64>,
  options: Option<LaunchOptions>,
) -> Result<engines::StrataPlan, String> {
  let model = state.find(&app, &model_id).ok_or("unknown model")?;
  if custom::effective_engine(&model) != Engine::Strata {
    return Err("not_launchable: not a Strata model".into());
  }
  // A stale entry has not been rebuilt yet: its repository is the source of truth for the family.
  let family = model
    .strata_family
    .clone()
    .or_else(|| custom::strata_family_for(&model.source.repo).map(str::to_owned))
    .ok_or("not_launchable: AION cannot launch this Strata model yet")?;
  let build = if model.engine == Engine::Strata { quant_id } else { "Compact".to_owned() };
  let options = options.unwrap_or_default();
  options.validate(Engine::Strata)?;
  let cli =
    engines::find_strata().ok_or("engine_missing:strata: the strata command was not found")?;
  let extra = options.strata_args();
  let ctx = context.unwrap_or(32_768);
  tauri::async_runtime::spawn_blocking(move || {
    engines::strata_plan(&cli, &family, &build, ctx, &extra)
  })
  .await
  .map_err(|e| e.to_string())?
}

/// Command `models_runtime_stop`: stops the engine.
#[tauri::command]
pub async fn models_runtime_stop(state: State<'_, ModelsState>) -> Result<(), String> {
  let rt = state.runtime.clone();
  tauri::async_runtime::spawn_blocking(move || rt.stop()).await.map_err(|e| e.to_string())
}

/// Command `models_runtime_status`: current engine status (the UI also gets `models://runtime`).
#[tauri::command]
pub fn models_runtime_status(state: State<'_, ModelsState>) -> RuntimeStatus {
  state.runtime.status()
}

/// Command `models_runtime_logs`: last lines printed by the engine, for diagnostics.
#[tauri::command]
pub fn models_runtime_logs(state: State<'_, ModelsState>) -> Vec<String> {
  state.runtime.logs()
}

/// Measured speed of the running model.
#[derive(Serialize)]
pub struct Benchmark {
  /// Generated tokens per second (the number to compare with the estimate).
  pub generation_tokens_per_s: f64,
  /// Prompt-processing tokens per second.
  pub prompt_tokens_per_s: f64,
  pub generated_tokens: u64,
}

/// Command `models_runtime_benchmark`: generates a short text on the running model and reports
/// the speed, so the estimate on the cards can be checked against reality. llama.cpp reports its
/// own timings; the other engines are measured from outside (tokens generated over wall-clock
/// time of a short chat request, so it includes reading the prompt and is slightly pessimistic).
#[tauri::command]
pub async fn models_runtime_benchmark(state: State<'_, ModelsState>) -> Result<Benchmark, String> {
  let (base, key) = state.runtime.endpoint().ok_or("the model is not ready")?;
  let client = reqwest::Client::builder()
    .no_proxy()
    .timeout(Duration::from_secs(180))
    .build()
    .map_err(|e| e.to_string())?;
  if let Some((_, served)) = state.runtime.local_provider() {
    let began = std::time::Instant::now();
    let v: serde_json::Value = client
      .post(format!("{base}/v1/chat/completions"))
      .bearer_auth(key)
      .json(&serde_json::json!({
        "model": served, "stream": false, "temperature": 0, "max_tokens": 96,
        "messages": [{ "role": "user", "content": "Write a short paragraph about the sea, in simple words." }]
      }))
      .send()
      .await
      .map_err(|e| format!("benchmark request failed: {e}"))?
      .error_for_status()
      .map_err(|e| format!("benchmark request failed: {e}"))?
      .json()
      .await
      .map_err(|e| e.to_string())?;
    let generated =
      v["usage"]["completion_tokens"].as_u64().ok_or("the engine did not report token usage")?;
    let secs = began.elapsed().as_secs_f64().max(0.001);
    return Ok(Benchmark {
      generation_tokens_per_s: generated as f64 / secs,
      prompt_tokens_per_s: 0.0,
      generated_tokens: generated,
    });
  }
  let body = serde_json::json!({
    "prompt": "Write a short paragraph about the sea, in simple words.",
    "n_predict": 96, "temperature": 0, "cache_prompt": false, "stream": false
  });
  let v: serde_json::Value = client
    .post(format!("{base}/completion"))
    .bearer_auth(key)
    .json(&body)
    .send()
    .await
    .map_err(|e| format!("benchmark request failed: {e}"))?
    .error_for_status()
    .map_err(|e| format!("benchmark request failed: {e}"))?
    .json()
    .await
    .map_err(|e| e.to_string())?;
  let t = &v["timings"];
  Ok(Benchmark {
    generation_tokens_per_s: t["predicted_per_second"]
      .as_f64()
      .ok_or("the engine did not report timings")?,
    prompt_tokens_per_s: t["prompt_per_second"].as_f64().unwrap_or(0.0),
    generated_tokens: t["predicted_n"].as_u64().unwrap_or(0),
  })
}

// ---------------------------------------------------------------------------------------------
// Custom models
// ---------------------------------------------------------------------------------------------

/// Command `models_hf_search`: searches Hugging Face for GGUF repositories.
#[tauri::command]
pub async fn models_hf_search(query: String) -> Result<Vec<custom::HfHit>, String> {
  custom::search(&query).await
}

/// Command `models_hf_inspect`: lists the GGUF files of `owner/name`.
#[tauri::command]
pub async fn models_hf_inspect(repo: String) -> Result<custom::HfRepo, String> {
  custom::inspect(&repo).await
}

/// Command `models_custom_add_hf`: adds the chosen files of a repository to the catalog (it
/// then appears in Discover, ready to download). Returns the model id.
#[tauri::command]
pub async fn models_custom_add_hf(
  app: AppHandle,
  state: State<'_, ModelsState>,
  repo: String,
  files: Vec<String>,
) -> Result<String, String> {
  let model = custom::build_from_hf(&repo, &files).await?;
  let id = model.id.clone();
  state.edit_custom(&app, |list| custom::upsert(list, model))?;
  Ok(id)
}

/// Command `models_custom_import_local`: registers a GGUF file from disk, used in place.
#[tauri::command]
pub async fn models_custom_import_local(
  app: AppHandle,
  state: State<'_, ModelsState>,
  path: String,
) -> Result<String, String> {
  // Reading the header of a big file is blocking I/O.
  let model = tauri::async_runtime::spawn_blocking(move || {
    custom::model_from_local(std::path::Path::new(&path))
  })
  .await
  .map_err(|e| e.to_string())??;
  let id = model.id.clone();
  state.edit_custom(&app, |list| custom::upsert(list, model))?;
  Ok(id)
}

/// Command `models_custom_remove`: removes a custom model from the catalog and deletes its
/// downloaded files (a local file is only unregistered, never deleted).
#[tauri::command]
pub fn models_custom_remove(
  app: AppHandle,
  state: State<'_, ModelsState>,
  model_id: String,
) -> Result<(), String> {
  let model = state.find(&app, &model_id).filter(|m| m.custom).ok_or("not a custom model")?;
  if state.runtime.status().model_id.as_deref() == Some(&model_id) {
    state.runtime.stop();
  }
  let dir = models_dir(&app)?;
  for q in &model.quants {
    download::delete_files(&dir, &model, q).map_err(|e| format!("cannot delete the file: {e}"))?;
  }
  state.edit_custom(&app, |list| list.retain(|m| m.id != model_id))
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The launch context is the default when the computer can serve it, else the largest it
  /// can; when it can serve nothing the smallest option is used (the resource check then
  /// reports the problem).
  #[test]
  fn launch_context_choice() {
    let opts = [131_072, 65_536, 32_768, 16_384];
    assert_eq!(pick_context(&opts, Some(131_072)), 32_768);
    assert_eq!(pick_context(&opts, Some(16_384)), 16_384);
    assert_eq!(pick_context(&opts, None), 16_384);
    assert_eq!(pick_context(&[40_960, 32_768, 16_384], Some(40_960)), 32_768);
  }
}
