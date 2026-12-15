//! Local models: hardware detection, curated catalog, recommendations and downloads.
//!
//! Role: the Rust side of the Models screens (docs/architettura.md, "Modelli locali: schermate",
//! command contract `models_*`). The WebView only sends ids (`model_id`, `quant_id`); URLs,
//! file paths and hashes are resolved here from the embedded catalog.
//!
//! Submodules: [`hardware`] (what the PC can run), [`catalog`] (what we offer), [`recommend`]
//! (what fits and how fast), [`download`] (resumable verified downloads). Starting and stopping
//! llama-server, and detecting Ollama/LM Studio, come in a later step.

pub mod catalog;
pub mod download;
pub mod hardware;
pub mod recommend;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use catalog::Catalog;
use download::{DownloadManager, Progress};
use hardware::Hardware;
use recommend::ModelRecommendation;

/// Shell state of the models feature, managed by Tauri (see `lib.rs`).
pub struct ModelsState {
  catalog: Catalog,
  downloads: Arc<DownloadManager>,
  /// Last hardware snapshot. Detection can spawn `nvidia-smi`, so it is cached and only
  /// refreshed on request (`models_hardware` with `refresh = true`).
  hardware: Mutex<Option<Hardware>>,
}

impl ModelsState {
  /// Builds the state with the embedded catalog and no cached hardware.
  pub fn new() -> Self {
    Self { catalog: Catalog::embedded(), downloads: Arc::new(DownloadManager::default()), hardware: Mutex::new(None) }
  }
}

/// Folder holding the model files: `<app data dir>/models`. (A user-configurable location is
/// planned; every function takes the folder as a parameter so that change stays local.)
fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
  app.path().app_data_dir().map(|d| d.join("models")).map_err(|e| format!("no app data dir: {e}"))
}

/// Returns the cached hardware snapshot, detecting it first when needed or when `refresh`.
/// Runs the blocking detection off the async runtime's worker threads.
async fn hardware_snapshot(app: &AppHandle, state: &ModelsState, refresh: bool) -> Result<Hardware, String> {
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

/// Command `models_hardware`: the hardware snapshot (Hardware screen).
#[tauri::command]
pub async fn models_hardware(app: AppHandle, state: State<'_, ModelsState>, refresh: Option<bool>) -> Result<Hardware, String> {
  hardware_snapshot(&app, &state, refresh.unwrap_or(false)).await
}

/// One catalog row for the UI: the model facts plus the recommendation for this computer.
#[derive(Serialize)]
pub struct CatalogEntry {
  #[serde(flatten)]
  pub model: catalog::Model,
  pub recommendation: ModelRecommendation,
}

/// Command `models_catalog`: the whole catalog, best recommendation first, with the badge data
/// ("adatto al tuo PC" / "lento" / "non adatto") and which quants are already installed.
#[tauri::command]
pub async fn models_catalog(app: AppHandle, state: State<'_, ModelsState>) -> Result<Vec<CatalogEntry>, String> {
  let hw = hardware_snapshot(&app, &state, false).await?;
  let dir = models_dir(&app)?;
  let recs = recommend::recommend_all(&hw, &state.catalog, &|m, q| download::is_installed(&dir, m, q));
  Ok(
    recs
      .into_iter()
      .filter_map(|r| state.catalog.model(&r.model_id).cloned().map(|model| CatalogEntry { model, recommendation: r }))
      .collect(),
  )
}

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
  let model = state.catalog.model(&model_id).ok_or("unknown model")?.clone();
  let quant = model.quant(&quant_id).ok_or("unknown quantization")?.clone();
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

/// Command `models_download_status`: progress of every download of this run (the UI also gets
/// live updates from the `models://download` event; this call syncs a freshly opened screen).
#[tauri::command]
pub fn models_download_status(state: State<'_, ModelsState>) -> Vec<Progress> {
  state.downloads.statuses()
}

/// Command `models_delete`: removes an installed (or partial) model file.
#[tauri::command]
pub fn models_delete(app: AppHandle, state: State<'_, ModelsState>, model_id: String, quant_id: String) -> Result<(), String> {
  let model = state.catalog.model(&model_id).ok_or("unknown model")?;
  let quant = model.quant(&quant_id).ok_or("unknown quantization")?;
  download::delete_files(&models_dir(&app)?, model, quant).map_err(|e| format!("cannot delete the file: {e}"))
}
