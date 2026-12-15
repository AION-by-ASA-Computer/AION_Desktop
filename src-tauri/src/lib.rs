//! AION Desktop shell (Tauri 2).
//!
//! Owns the window, the pi process (`pi --mode rpc`, see [`pi`]) and the provider keys in the OS
//! keychain (see [`secrets`]); as the project grows also the chat index, automations, login,
//! Python environment and local models.
//! See `docs/architettura.md`, section "Shell Tauri".

mod files;
mod layout;
mod pi;
mod secrets;
mod session;
mod store;

use tauri::Manager;

/// Builds and runs the Tauri application. Called once by `main.rs`; blocks until the app exits.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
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
      files::app_paths
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      // Stop pi before the shell exits so no orphan process is left behind.
      if let tauri::RunEvent::Exit = event
        && let Some(state) = app.try_state::<pi::PiState>()
      {
        state.shutdown();
      }
    });
}
