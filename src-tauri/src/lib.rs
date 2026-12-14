//! AION Desktop shell (Tauri 2).
//!
//! Owns the window and, as the project grows, the pi processes (`pi --mode rpc`), the chat
//! index, automations, login, Python environment, local models and the OS keychain.
//! See `docs/architettura.md`, section "Shell Tauri".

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
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
