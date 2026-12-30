//! AION Desktop shell (Tauri 2).
//!
//! Owns the window, the pi process (`pi --mode rpc`, see [`pi`]) and the provider keys in the OS
//! keychain (see [`secrets`]), the user's agents (see [`profiles`], and [`agent_writer`] for the AI that
//! improves their instructions), what the agent may do in each chat (see [`permissions`]) and local
//! models (see [`models`]); as the project grows also the chat index, automations, login and Python environment.
//! See `docs/architettura.md`, section "Shell Tauri".

mod agent_writer;
mod automations;
mod exec_path;
mod extract;
// Agent browser (docs/piano-browser-integrato.md): launcher, CDP client, screen stream and the
// `browser` MCP server of the built-in plugin. Some helpers are used only by the real-browser
// probes, hence the dead-code allowance.
#[allow(dead_code)]
mod browser;
mod command_explainer;
// Gmail and Microsoft 365 plugins: sign-in, tokens, relay to Google, approvals.
mod connectors;
// Safe changes to the user's documents: `apply_file`, backups and "Ripristina originale"
// (docs/piano-sandbox-agente.md, Fase 2).
mod documents;
mod files;
mod git_bash;
mod lane;
mod layout;
mod lifecycle;
mod log_redact;
mod mcp_bridge;
mod models;
// System notifications of the chats and the automations, and what a click on them does.
mod notifications;
mod permissions;
mod pi;
mod plugins;
mod plugins_builtin;
mod profiles;
// Projects: a real folder on the user's disk is the working folder of a project's chats.
mod projects;
// Python runtime of the agent's scripts: uv, the shared base environment, the chats' `.venv`
// (docs/piano-sandbox-agente.md).
mod python;
mod secrets;
mod session;
mod store;
mod updater;

use tauri::Manager;

/// Size at which the log file is rotated (bytes).
const LOG_FILE_MAX_BYTES: u128 = 5 * 1024 * 1024;

/// How many log files are kept (the live one plus the rotated ones): about 25 MB at most, enough
/// for several sessions of diagnostics without growing without bound on the user's disk.
const LOG_FILES_KEPT: usize = 5;

/// The log plugin: the app log goes to a rotating file in the OS log folder in every build (the
/// only way to diagnose a problem on a user's PC), and also to the terminal in debug builds.
///
/// What may be logged is restricted by convention and by `log_redact.rs`: never keys, tokens or the
/// text of a chat. The level is `Info`: `Debug` lines (for example the gateway's connection
/// noise) stay out of the user's file.
fn log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
  use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
  let mut targets =
    vec![Target::new(TargetKind::LogDir { file_name: Some("aion-desktop".to_string()) })];
  if cfg!(debug_assertions) {
    targets.push(Target::new(TargetKind::Stdout));
  }
  tauri_plugin_log::Builder::new()
    .level(log::LevelFilter::Info)
    .clear_targets()
    .targets(targets)
    .max_file_size(LOG_FILE_MAX_BYTES)
    .rotation_strategy(RotationStrategy::KeepSome(LOG_FILES_KEPT))
    // Local time: the user reads this file next to what they remember doing (default is UTC).
    .timezone_strategy(TimezoneStrategy::UseLocal)
    .build()
}

/// Stops every child process the shell owns: pi, the agent browser, the pi that improves an agent's
/// instructions and the local inference engine, and removes the engine's provider from pi's config.
///
/// Called when the app exits (`RunEvent::Exit`) and by the updater right before it replaces the
/// installed files (`updater.rs`): on Windows a `pi.exe` that is still running blocks that
/// replacement, and `AppHandle::restart` does not go through `RunEvent::Exit`. Safe to call more
/// than once (each `shutdown` is a no-op on an already stopped process).
pub(crate) fn stop_background_processes(app: &tauri::AppHandle) {
  // First: no scheduled run may start while the processes below are being stopped.
  if let Some(scheduler) = app.try_state::<automations::scheduler::SchedulerState>() {
    automations::scheduler::shutdown(&scheduler);
  }
  if let Some(state) = app.try_state::<pi::PiState>() {
    state.shutdown();
  }
  // Close the agent browser cleanly so cookies and logins are flushed to its profile.
  if let Some(browser) = app.try_state::<browser::commands::BrowserState>() {
    browser.shutdown();
  }
  // Same for a text being improved in the agent editor.
  if let Some(writer) = app.try_state::<agent_writer::WriterState>() {
    writer.shutdown();
  }
  // Same for a command being explained on a permission card.
  if let Some(explainer) = app.try_state::<command_explainer::ExplainState>() {
    explainer.shutdown();
  }
  // Same for the local inference engine.
  if let Some(models) = app.try_state::<models::ModelsState>() {
    models.shutdown();
  }
  // The engine is gone: do not leave its provider behind for the next launch.
  let _ = models::external::sync_local_provider(app, None);
}

/// Builds and runs the Tauri application. Called once by `main.rs`; blocks until the app exits.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Must be the first plugin (its docs require it): a second launch is detected before anything
    // else starts. Two copies would run two pi processes on the same `index.db`. The second copy
    // exits right after this callback runs in the first one, which brings its window forward.
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      // The window may be hidden in the tray: show it again.
      lifecycle::show_main_window(app);
    }))
    // Registered before the rest so that everything that follows, startup included, is logged.
    .plugin(log_plugin())
    .plugin(tauri_plugin_dialog::init())
    // Lets the UI open links in the system browser; the capability restricts it to Git's site.
    .plugin(tauri_plugin_opener::init())
    // System notifications: the agent finished or waits for the user (notifications.rs).
    .plugin(tauri_plugin_notification::init())
    // Launch at login; `--background` starts the app with its window hidden (lifecycle.rs).
    .plugin(tauri_plugin_autostart::init(
      tauri_plugin_autostart::MacosLauncher::LaunchAgent,
      Some(vec![lifecycle::BACKGROUND_FLAG]),
    ))
    // Closing the window hides it to the tray while automations are enabled or the agent is
    // working (lifecycle.rs).
    .on_window_event(lifecycle::on_window_event)
    // Before the window exists: the UI calls its commands as soon as it loads.
    .manage(lifecycle::Lifecycle::default())
    .setup(|app| {
      // Local models: catalog, hardware cache and downloads (see `models/`). Managed BEFORE pi so
      // pi's startup can read the runtime state (see `pi.rs`, `provider_env`).
      app.manage(models::ModelsState::new(app.handle()));
      // No engine runs at launch: drop the `aion-local` provider a previous session left in pi's
      // `models.json` (after a crash or kill), otherwise pi lists a model whose server is gone and
      // every turn fails with ECONNREFUSED. Must happen before pi starts: pi reads the file once.
      let _ = models::external::sync_local_provider(app.handle(), None);
      // Same moment: drop non-AION providers/defaults/credentials from pi's config folder.
      if let Ok(dir) = app.path().app_data_dir() {
        let _ = models::pi_config::sanitize(&dir.join("pi"));
      }
      // Agent browser: nothing starts here, the browser is launched on first use (panel or
      // agent tool). The `browser` MCP server of the built-in plugin listens from here on; pi
      // learns its address and token from `mcp_bridge.rs` when it asks for the agent's servers.
      // Without it the agent simply has no browser tools.
      app.manage(browser::commands::BrowserState::default());
      browser::commands::watch_idle(app.handle().clone());
      // Uploads through the system file picker, downloads into the user's Downloads folder.
      browser::files::install(app.handle());
      if let Err(e) = browser::mcp::start(app.handle()) {
        log::error!("browser MCP server not started: {e}");
      }
      // Relay of the Gmail plugin: same reason to start before pi. Idle until an agent uses it.
      if let Err(e) = connectors::google_mcp::start(app.handle()) {
        log::error!("Gmail relay not started: {e}");
      }
      // Start pi at launch so the UI can talk to it right away (phase 0: one process for
      // the whole app). A start failure is kept in the state and reported by `pi_send`.
      // Convert what the old on-premise / provider-key screens stored, before pi reads its config.
      models::remote::migrate_at_startup(app.handle());
      // Python environments of the chats: managed BEFORE pi, whose permission gate hands their
      // variables to `bash`. Nothing is installed here: the shared environment is only checked
      // (and repaired) if it exists, and created on the agent's first command.
      let python = python::PythonEnvs::new(
        app.path().app_data_dir()?,
        app.path().resource_dir().ok().as_deref(),
      );
      python.prepare_at_startup();
      app.manage(python);
      app.manage(pi::PiState::start(app.handle()));
      // In-app updates: the plugin is registered only in builds that carry a real updater config
      // (release builds); the state is always managed so the commands can answer `disabled`.
      let updates_enabled = updater::register(app.handle());
      app.manage(updater::UpdaterState::new(updates_enabled));
      // Slot of the short-lived pi that improves an agent's instructions; nothing starts until asked.
      app.manage(agent_writer::WriterState::default());
      app.manage(command_explainer::ExplainState::default());

      // Open the conversation index (`index.db`) in the app data folder; like pi, an open failure
      // is kept in the state and reported by every store command instead of aborting the app.
      let data_dir = app.path().app_data_dir()?;
      std::fs::create_dir_all(&data_dir)?;
      app.manage(store::IndexState::open(&data_dir.join("index.db")));

      // No run can be in progress at startup: runs left `running` by a crash or a kill would stay
      // "in progress" forever, so they are closed as errors before anything can start a new one.
      if let Err(err) =
        app.state::<store::IndexState>().with(automations::store::cleanup_orphaned_runs)
      {
        log::warn!("cannot close the interrupted automation runs: {}", err.message);
      }

      // Tray, close-to-tray state, background start and the login entry (needs the index above).
      lifecycle::setup(app.handle());
      // Clicks on system notifications: before the first one can be shown.
      notifications::setup(app.handle());

      // Fire automations from now on (catch-up of slots missed while the app was closed included).
      // After the orphan cleanup above, so a leftover `running` row can never look like a live run,
      // and after the two lines above: a run announces its start, in the language of the user.
      app.manage(automations::scheduler::SchedulerState::default());
      automations::scheduler::start(app.handle());

      // The index was just reset to the per-chat layout: delete what the old layout left behind.
      if app.state::<store::IndexState>().legacy_layout_reset() {
        files::remove_legacy_layout(&data_dir);
      }

      // Imports the user never confirmed last time (app closed on the preview) are dropped, and the
      // bundled `aion` plugin is refreshed to this version of the app.
      plugins::prepare_at_startup(&data_dir);

      // Drop chat folders whose chat was never created (uploads in an unsent chat) after 24 h.
      files::cleanup_at_startup(&data_dir, &app.state::<store::IndexState>());

      // Projects: the background PDF extraction queue, the folders picked in the native dialog
      // and not used yet, and the preview scope of every existing project folder.
      app.manage(projects::extraction::ExtractQueue::default());
      app.manage(projects::commands::PickState::default());
      projects::commands::allow_previews_at_startup(app.handle());
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      pi::pi_send,
      pi::pi_status,
      pi::pi_restart,
      git_bash::git_bash_status,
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
      models::remote::models_remote_list,
      models::remote::models_remote_test,
      models::remote::models_remote_save,
      models::remote::models_remote_delete,
      models::remote::models_remote_legacy_remove,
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
      store::side_threads::side_thread_list,
      store::side_threads::side_thread_create,
      session::conv_session,
      session::conv_set_session,
      session::msg_set_pi_entry,
      profiles::profile_list,
      profiles::profile_get,
      profiles::profile_create,
      profiles::profile_update,
      profiles::profile_delete,
      profiles::profile_activate,
      automations::commands::automation_list,
      automations::commands::automation_create,
      automations::commands::automation_update,
      automations::commands::automation_delete,
      automations::commands::automation_pause,
      automations::commands::automation_resume,
      automations::commands::automation_run_now,
      automations::commands::automation_runs,
      automations::scheduler::automation_status,
      lifecycle::autostart_status,
      lifecycle::autostart_set,
      lifecycle::turns_running,
      lifecycle::shell_texts_set,
      lifecycle::automation_start_notice_get,
      lifecycle::automation_start_notice_set,
      notifications::notify_show,
      permissions::commands::permissions_get,
      permissions::commands::permissions_set_mode,
      permissions::commands::permissions_attach_folder,
      permissions::commands::permissions_detach_folder,
      agent_writer::agent_improve_instructions,
      agent_writer::agent_improve_cancel,
      command_explainer::permission_explain,
      command_explainer::permission_explain_cancel,
      plugins::plugin_list,
      plugins::plugin_get,
      plugins::plugin_import_inspect,
      plugins::plugin_import_mcp,
      plugins::plugin_link_inspect,
      plugins::plugin_market_inspect,
      plugins::marketplace_list,
      plugins::marketplace_refresh,
      plugins::marketplace_add,
      plugins::marketplace_remove,
      plugins::marketplace_icons,
      plugins::plugin_icons,
      plugins::plugin_permission_set,
      plugins::plugin_import_install,
      plugins::plugin_import_discard,
      plugins::plugin_uninstall,
      plugins::plugin_config_get,
      plugins::plugin_config_set,
      plugins::plugin_launch_set,
      mcp_bridge::mcp_action,
      mcp_bridge::mcp_cancel,
      plugins::skill_get,
      plugins::plugin_skill_get,
      plugins::plugin_staged_skill_get,
      plugins::skill_create,
      plugins::skill_update,
      plugins::skill_delete,
      updater::update_check,
      updater::update_install,
      documents::commands::documents_restore_backup,
      documents::commands::documents_open,
      files::files_upload,
      files::files_list,
      files::files_read,
      files::files_open_external,
      files::local_paths_resolve,
      files::local_path_reveal,
      files::files_save_copy,
      files::files_save_pdf,
      files::app_paths,
      projects::commands::project_list,
      projects::commands::project_get,
      projects::commands::project_default_location,
      projects::commands::project_pick_folder,
      projects::commands::project_create,
      projects::commands::project_update,
      projects::commands::project_relink,
      projects::commands::project_delete,
      projects::commands::project_soul_get,
      projects::commands::project_soul_put,
      projects::commands::project_scan,
      projects::commands::project_files_upload,
      projects::commands::project_reveal,
      projects::commands::project_conversations,
      projects::commands::project_conv_create,
      projects::commands::project_folder_list,
      projects::commands::project_folder_create,
      browser::commands::browser_screen_start,
      browser::commands::browser_screen_stop,
      browser::commands::browser_frame,
      browser::commands::browser_screen_resize,
      browser::commands::browser_input,
      browser::commands::browser_navigate,
      browser::commands::browser_history,
      browser::commands::browser_window,
      browser::commands::browser_dialog,
      browser::commands::browser_tabs_get,
      browser::commands::browser_tab_open,
      browser::commands::browser_tab_select,
      browser::commands::browser_tab_close,
      browser::control::browser_control_get,
      browser::control::browser_control_take,
      browser::control::browser_control_release,
      browser::mcp::browser_confirm_get,
      browser::mcp::browser_confirm_answer,
      connectors::connector_set_language,
      connectors::connector_status,
      connectors::connector_sign_in,
      connectors::connector_cancel,
      connectors::connector_sign_out,
      connectors::approval::connector_approval_get,
      connectors::approval::connector_approval_answer,
      browser::managed::browser_enabled_get,
      browser::files::browser_downloads_get,
      browser::files::browser_download_reveal
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      // Stop pi and the other children before the shell exits so no orphan process is left behind.
      match event {
        tauri::RunEvent::Exit => stop_background_processes(app),
        // macOS: a Dock click or re-launch while the window is hidden in the tray.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => lifecycle::show_main_window(app),
        _ => {}
      }
    });
}
