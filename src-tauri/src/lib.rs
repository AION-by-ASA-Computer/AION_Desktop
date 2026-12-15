//! AION Desktop shell (Tauri 2).
//!
//! Owns the window, the pi process (`pi --mode rpc`, see [`pi`]) and the provider keys in the OS
//! keychain (see [`secrets`]) and local models (see [`models`]); as the project grows also the
//! chat index, automations, login and Python environment.
//! See `docs/architettura.md`, section "Shell Tauri".

mod models;
mod pi;
mod secrets;

use tauri::Manager;

/// Builds and runs the Tauri application. Called once by `main.rs`; blocks until the app exits.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .setup(|app| {
      // Log plugin only in debug builds: release logging will go to the exportable
      // diagnostics folder instead (see "Ciclo di vita di pi" in the architecture doc).
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      // Start pi at launch so the UI can talk to it right away (phase 0: one process for
      // the whole app). A start failure is kept in the state and reported by `pi_send`.
      app.manage(pi::PiState::start(app.handle()));
      // Local models: catalog, hardware cache and downloads (see `models/`).
      app.manage(models::ModelsState::new(app.handle()));
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      pi::pi_send,
      pi::pi_status,
      pi::pi_restart,
      secrets::provider_keys_status,
      secrets::provider_key_set,
      secrets::provider_key_delete,
      models::models_hardware,
      models::models_catalog,
      models::models_download_start,
      models::models_download_pause,
      models::models_download_cancel,
      models::models_download_status,
      models::models_delete,
      models::models_ready,
      models::models_resources,
      models::models_resources_watch,
      models::models_resource_check,
      models::models_engine,
      models::models_engines,
      models::models_strata_plan,
      models::models_engine_plan,
      models::models_engine_install,
      models::models_engine_install_status,
      models::external::models_external_status,
      models::external::models_external_connect,
      models::discover::models_hf_browse,
      models::discover::models_hf_assess,
      models::models_runtime_start,
      models::models_runtime_stop,
      models::models_runtime_status,
      models::models_runtime_logs,
      models::gateway::models_gateway_info,
      models::gateway::models_gateway_key_create,
      models::gateway::models_gateway_key_delete,
      models::gateway::models_gateway_key_reveal,
      models::gateway::models_gateway_set_port,
      models::models_runtime_benchmark,
      models::models_hf_search,
      models::models_hf_inspect,
      models::models_custom_add_hf,
      models::models_custom_import_local,
      models::models_custom_remove
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      // Stop pi before the shell exits so no orphan process is left behind.
      if let tauri::RunEvent::Exit = event {
        if let Some(state) = app.try_state::<pi::PiState>() {
          state.shutdown();
        }
        // Same for the local inference engine.
        if let Some(models) = app.try_state::<models::ModelsState>() {
          models.shutdown();
        }
      }
    });
}
