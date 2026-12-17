//! AION Desktop shell (Tauri 2).
//!
//! Owns the window, the pi process (`pi --mode rpc`, see [`pi`]) and the provider keys in the OS
//! keychain (see [`secrets`]) and local models (see [`models`]); as the project grows also the
//! chat index, automations, login and Python environment.
//! See `docs/architettura.md`, section "Shell Tauri".

mod extract;
// Agent browser (docs/piano-browser-integrato.md). First slice of phase 1: launcher, CDP client,
// snapshot and click. Only a temporary test command uses it (pi is not wired yet), hence the
// dead-code allowance, to be removed together with the tool bridge.
#[allow(dead_code)]
mod browser;
mod files;
mod layout;
mod models;
mod pi;
mod secrets;
mod session;
mod store;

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
        app
          .handle()
          .plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
      }

      // Local models: catalog, hardware cache and downloads (see `models/`). Managed BEFORE pi so
      // pi's startup can read the runtime state (see `pi.rs`, `provider_env`).
      app.manage(models::ModelsState::new(app.handle()));
      // No engine runs at launch: drop the `aion-local` provider a previous session left in pi's
      // `models.json` (after a crash or kill), otherwise pi lists a model whose server is gone and
      // every turn fails with ECONNREFUSED. Must happen before pi starts: pi reads the file once.
      let _ = models::external::sync_local_provider(app.handle(), None);
      // Agent browser: nothing starts here, the browser is launched on first use (panel or
      // agent tool). The tool bridge must exist BEFORE pi starts: pi gets its endpoint and token
      // in the environment (see `pi.rs`). Without it the browser tools simply report an error.
      app.manage(browser::commands::BrowserState::default());
      match browser::bridge::start(app.handle()) {
        Ok(bridge) => {
          app.manage(bridge);
        }
        Err(e) => log::error!("browser bridge not started: {e}"),
      }
      // Start pi at launch so the UI can talk to it right away (phase 0: one process for
      // the whole app). A start failure is kept in the state and reported by `pi_send`.
      app.manage(pi::PiState::start(app.handle()));

      // Open the conversation index (`index.db`) in the app data folder; like pi, an open failure
      // is kept in the state and reported by every store command instead of aborting the app.
      let data_dir = app.path().app_data_dir()?;
      std::fs::create_dir_all(&data_dir)?;
      app.manage(store::IndexState::open(&data_dir.join("index.db")));

      // The index was just reset to the per-chat layout: delete what the old layout left behind.
      if app.state::<store::IndexState>().legacy_layout_reset() {
        files::remove_legacy_layout(&data_dir);
      }

      // Drop chat folders whose chat was never created (uploads in an unsent chat) after 24 h.
      files::cleanup_at_startup(&data_dir, &app.state::<store::IndexState>());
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
      models::onprem::models_onprem_status,
      models::onprem::models_onprem_test,
      models::onprem::models_onprem_connect,
      models::onprem::models_onprem_disconnect,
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
      models::models_custom_remove,
      store::commands::conv_list,
      store::commands::conv_get,
      store::commands::conv_rename,
      store::commands::conv_update_metadata,
      store::commands::conv_set_profile,
      store::commands::conv_delete,
      store::commands::conv_history,
      store::commands::conv_upsert_message,
      store::commands::conv_delete_message,
      store::commands::conv_patch_timeline,
      store::commands::conv_fork,
      store::commands::folder_list,
      store::commands::folder_create,
      store::commands::folder_update,
      store::commands::folder_delete,
      store::commands::folder_move,
      session::conv_session,
      session::conv_set_session,
      session::msg_set_pi_entry,
      files::files_upload,
      files::files_list,
      files::files_read,
      files::app_paths,
      browser::commands::browser_screen_start,
      browser::commands::browser_screen_stop,
      browser::commands::browser_frame,
      browser::commands::browser_screen_resize,
      browser::commands::browser_input,
      browser::commands::browser_navigate,
      browser::commands::browser_history,
      browser::commands::browser_window,
      browser::commands::browser_dialog,
      browser::control::browser_control_get,
      browser::control::browser_control_take,
      browser::control::browser_control_release
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      // Stop pi before the shell exits so no orphan process is left behind.
      if let tauri::RunEvent::Exit = event {
        if let Some(state) = app.try_state::<pi::PiState>() {
          state.shutdown();
        }
        // Close the agent browser cleanly so cookies and logins are flushed to its profile.
        if let Some(browser) = app.try_state::<browser::commands::BrowserState>() {
          browser.shutdown();
        }
        // Same for the local inference engine.
        if let Some(models) = app.try_state::<models::ModelsState>() {
          models.shutdown();
        }
        // The engine is gone: do not leave its provider behind for the next launch.
        let _ = models::external::sync_local_provider(app, None);
      }
    });
}
