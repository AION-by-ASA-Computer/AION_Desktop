//! In-app updates: check for a newer signed release, download it and install it on the user's say-so.
//!
//! Role: wraps `tauri-plugin-updater` behind two commands the UI calls (`update_check`,
//! `update_install`) and owns the rules the plugin knows nothing about:
//! - an update is NEVER installed without the user asking for it (the UI calls `update_install`
//!   only from a button) and NEVER while a turn is running (`PiState::any_busy`);
//! - before the files of the app are replaced, pi, the improve-instructions pi and the local
//!   engine are stopped (`crate::stop_background_processes`): on Windows a `pi.exe` that is still
//!   running blocks the replacement of the installed files;
//! - the update is only *installed* where it can work: a Linux `.deb` install cannot be replaced
//!   in place (only an AppImage can), so there the update is reported but the user reinstalls.
//!
//! Where the pieces live:
//! - The plugin itself is registered by [`register`] only when `tauri.release.conf.json` carries a
//!   `plugins.updater` section with a real public key. Dev builds and CI have none, so the
//!   commands answer `disabled` and nothing ever contacts GitHub.
//! - `src-tauri/capabilities/default.json` deliberately grants NO `updater:*` permission. The
//!   WebView therefore cannot call the plugin's own `check/download/install` commands and bypass
//!   the "not during a turn" rule above: it can only use the commands of this module.
//! - The release side (artifacts, `latest.json`, the signing key) is `build/make-latest-json.mjs`,
//!   `.github/workflows/release.yml` and `build/README.md`, section "Updates".
//!
//! Used by: `lib.rs` (registration, commands) and the UI (`ui/src/shell/updater/`).

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::pi::PiState;

/// Public key written in `tauri.release.conf.json` until the real one is generated. A build with
/// this value must never offer updates (it could not verify any), so [`config_enabled`] treats it
/// as "updates disabled", and `build/check-updater-config.mjs` stops the release workflow on it.
pub const PLACEHOLDER_PUBKEY: &str = "REPLACE_WITH_MINISIGN_PUBLIC_KEY";

/// Longest release-notes text sent to the UI (characters). The notes come from `latest.json`; the
/// banner and Settings only show a short excerpt, and an oversized file must not bloat the IPC.
const MAX_NOTES_CHARS: usize = 4000;

/// Minimum number of newly downloaded bytes between two progress events. A download is split in
/// network chunks of a few KiB; forwarding each of them would flood the IPC channel.
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

// --- failures --------------------------------------------------------------------------------

/// Failure of an update command, serialized to the UI as `{ code, message }`.
///
/// `code` is one of the `update_*` values that `ui/src/data/adapters/shell/ipc.ts` maps to an
/// `UpdateError`; `message` is for the logs, the UI translates by code.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct UpdateError {
  pub code: &'static str,
  pub message: String,
}

impl UpdateError {
  fn new(code: &'static str, message: impl Into<String>) -> Self {
    Self { code, message: message.into() }
  }
}

/// Why an installation may not start right now (see [`may_install_now`]).
#[derive(Debug, PartialEq, Eq)]
pub enum InstallBlock {
  /// An agent turn is running: installing would kill pi under it.
  TurnRunning,
  /// Another call of `update_install` is already downloading or installing.
  AlreadyInstalling,
}

impl From<InstallBlock> for UpdateError {
  fn from(block: InstallBlock) -> Self {
    match block {
      InstallBlock::TurnRunning => {
        Self::new("update_turn_running", "a reply is in progress; try again when it has finished")
      }
      InstallBlock::AlreadyInstalling => {
        Self::new("update_already_installing", "an update is already being installed")
      }
    }
  }
}

// --- pure decisions (unit tested) --------------------------------------------------------------

/// May the installation start (or continue) now?
///
/// `busy` is `PiState::any_busy` (a turn is in progress); `installing` tells that another
/// `update_install` call already holds the install slot. The command asks twice: before the
/// download (fail fast, nothing wasted) and again right before the app is stopped, because a turn
/// may have started while the file was downloading.
pub fn may_install_now(busy: bool, installing: bool) -> Result<(), InstallBlock> {
  if installing {
    Err(InstallBlock::AlreadyInstalling)
  } else if busy {
    Err(InstallBlock::TurnRunning)
  } else {
    Ok(())
  }
}

/// Can an update be applied in place on this system?
#[derive(Debug, PartialEq, Eq, Serialize)]
pub enum InstallSupport {
  Supported,
  /// The update is still announced, but the user has to reinstall by hand (the UI says so).
  Unsupported,
}

/// Decides whether an update can be applied in place.
///
/// `os` is `std::env::consts::OS`; `appimage` is whether the process runs from an AppImage (the
/// `APPIMAGE` environment variable). Windows (NSIS installer) and macOS (`.app`) always can. On
/// Linux only an AppImage is a single file the updater can replace: a `.deb` is owned by the
/// package manager, so it is reported but not touched (documented limit, installer plan step 5).
pub fn install_support(os: &str, appimage: bool) -> InstallSupport {
  match os {
    "linux" if !appimage => InstallSupport::Unsupported,
    _ => InstallSupport::Supported,
  }
}

/// Should the plugin be registered for this `plugins.updater` configuration?
///
/// `config` is the section of the merged Tauri config (None when the file has none, as in dev).
/// It must carry a non-empty public key that is not [`PLACEHOLDER_PUBKEY`]; otherwise every
/// signature check would fail and the user would only see a confusing error.
pub fn config_enabled(config: Option<&serde_json::Value>) -> bool {
  let Some(pubkey) = config.and_then(|c| c.get("pubkey")).and_then(|k| k.as_str()) else {
    return false;
  };
  let pubkey = pubkey.trim();
  !pubkey.is_empty() && pubkey != PLACEHOLDER_PUBKEY
}

/// Release notes as shown to the user: trimmed, at most [`MAX_NOTES_CHARS`] characters (cut on a
/// character boundary, with an ellipsis), `None` when there is nothing to show.
pub fn normalize_notes(raw: Option<&str>) -> Option<String> {
  let text = raw?.trim();
  if text.is_empty() {
    return None;
  }
  if text.chars().count() <= MAX_NOTES_CHARS {
    return Some(text.to_string());
  }
  let cut: String = text.chars().take(MAX_NOTES_CHARS).collect();
  Some(format!("{}…", cut.trim_end()))
}

// --- data sent to the UI -----------------------------------------------------------------------

/// What the UI shows about an available update.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UpdateInfo {
  /// The new version, e.g. `0.1.1`.
  pub version: String,
  /// The version running now.
  pub current: String,
  /// Release notes (see [`normalize_notes`]).
  pub notes: Option<String>,
  /// Publication time (Unix seconds), formatted by the UI in the user's locale.
  pub pub_date: Option<i64>,
  /// False when the update cannot be applied in place (Linux `.deb`): the UI then asks to reinstall.
  pub installable: bool,
}

/// Builds the UI description of an update from plain values (kept free of the plugin's `Update`
/// type so it can be tested).
pub fn build_info(
  version: &str,
  current: &str,
  notes: Option<&str>,
  pub_date: Option<i64>,
  support: &InstallSupport,
) -> UpdateInfo {
  UpdateInfo {
    version: version.to_string(),
    current: current.to_string(),
    notes: normalize_notes(notes),
    pub_date,
    installable: *support == InstallSupport::Supported,
  }
}

/// Answer of `update_check`.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum UpdateCheck {
  /// This build has no updater (dev build, CI build, or a release still without its real key).
  Disabled,
  /// The running version is the newest published one.
  UpToDate { current: String },
  /// A newer version exists.
  Available { info: UpdateInfo },
}

/// Progress of `update_install`, streamed to the UI through a channel.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UpdateEvent {
  /// The download begins; `total` is the size in bytes when the server told it.
  Started { total: Option<u64> },
  /// Bytes received so far.
  Progress { downloaded: u64, total: Option<u64> },
  /// The file is verified and the app is about to stop and restart: nothing more to show but a spinner.
  Installing,
}

// --- state -------------------------------------------------------------------------------------

/// The update found by the last check and, once downloaded, its verified bytes. Keeping the bytes
/// means a retry after "a reply is in progress" does not download the file again.
#[derive(Default)]
struct Pending {
  update: Option<Update>,
  bytes: Option<Vec<u8>>,
}

/// Managed Tauri state of the updater (always present, even when updates are disabled).
pub struct UpdaterState {
  /// The plugin was registered ([`register`] returned true); false in dev and CI builds.
  enabled: bool,
  pending: Mutex<Pending>,
  /// True while an `update_install` call owns the download/install; see [`InstallSlot`].
  installing: AtomicBool,
}

impl UpdaterState {
  /// State for a build where [`register`] answered `enabled`.
  pub fn new(enabled: bool) -> Self {
    Self { enabled, pending: Mutex::new(Pending::default()), installing: AtomicBool::new(false) }
  }
}

/// RAII claim on the install slot: set on acquisition, released when the command ends (also on
/// error), so a failed attempt never locks the user out of retrying.
struct InstallSlot<'a>(&'a AtomicBool);

impl<'a> InstallSlot<'a> {
  /// Claims the slot atomically; `None` when another call already holds it.
  fn acquire(flag: &'a AtomicBool) -> Option<Self> {
    flag.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).ok().map(|_| Self(flag))
  }
}

impl Drop for InstallSlot<'_> {
  fn drop(&mut self) {
    self.0.store(false, Ordering::SeqCst);
  }
}

// --- registration ------------------------------------------------------------------------------

/// Registers the plugin when this build is configured for updates (see [`config_enabled`]).
/// Called from the Tauri `setup` hook. Returns whether updates are on.
///
/// The plugin is registered here and not in the builder chain because it fails to initialise when
/// its configuration section is missing, which is the normal state of dev builds.
pub fn register(app: &AppHandle) -> bool {
  let enabled = config_enabled(app.config().plugins.0.get("updater"));
  if enabled {
    match app.plugin(tauri_plugin_updater::Builder::new().build()) {
      Ok(()) => log::info!("updater: enabled"),
      Err(err) => {
        log::error!("updater: cannot start the plugin: {err}");
        return false;
      }
    }
  } else {
    log::info!("updater: disabled in this build (no usable plugins.updater configuration)");
  }
  enabled
}

// --- commands ----------------------------------------------------------------------------------

/// Asks the update endpoint whether a newer version exists. Remembers the found update for
/// [`update_install`]. Called by the UI shortly after start and by "Check for updates" in Settings.
///
/// Errors (`update_check_failed`: offline, GitHub unreachable, malformed `latest.json`) are for the
/// UI to show or ignore; they never affect the running app.
#[tauri::command]
pub async fn update_check(
  app: AppHandle,
  state: State<'_, UpdaterState>,
) -> Result<UpdateCheck, UpdateError> {
  if !state.enabled {
    return Ok(UpdateCheck::Disabled);
  }
  let current = app.package_info().version.to_string();
  let updater = app.updater().map_err(|e| {
    UpdateError::new("update_check_failed", format!("cannot prepare the check: {e}"))
  })?;
  let found = updater
    .check()
    .await
    .map_err(|e| UpdateError::new("update_check_failed", format!("check failed: {e}")))?;

  let mut pending = state.pending.lock().map_err(|_| poisoned())?;
  match found {
    None => {
      *pending = Pending::default();
      Ok(UpdateCheck::UpToDate { current })
    }
    Some(update) => {
      let support = install_support(std::env::consts::OS, std::env::var_os("APPIMAGE").is_some());
      let info = build_info(
        &update.version,
        &update.current_version,
        update.body.as_deref(),
        update.date.map(|d| d.unix_timestamp()),
        &support,
      );
      log::info!("updater: version {} is available (running {})", info.version, info.current);
      // A different version than the one already downloaded invalidates the cached bytes.
      let same = pending.update.as_ref().is_some_and(|u| u.version == update.version);
      if !same {
        pending.bytes = None;
      }
      pending.update = Some(update);
      Ok(UpdateCheck::Available { info })
    }
  }
}

/// Downloads, verifies and installs the update found by the last check, then restarts the app.
/// Called ONLY by the "Install and restart" button (the user's confirmation).
///
/// Order, and why:
/// 1. refuse while a turn runs (`update_turn_running`), before downloading anything;
/// 2. download and verify the minisign signature (the plugin does both), streaming progress;
/// 3. check again that no turn started meanwhile;
/// 4. stop pi, the writer and the local engine, so no file of the app is in use;
/// 5. install; macOS/Linux then restart here, Windows' installer closes and restarts the app itself.
///
/// If the installation fails after step 4, pi is started again so the app stays usable, and the
/// error is returned (the downloaded file is kept for a retry).
#[tauri::command]
pub async fn update_install(
  app: AppHandle,
  state: State<'_, UpdaterState>,
  pi: State<'_, PiState>,
  on_event: Channel<UpdateEvent>,
) -> Result<(), UpdateError> {
  if !state.enabled {
    return Err(UpdateError::new("update_no_update", "updates are disabled in this build"));
  }
  // Only one installation at a time; a double click must not start two downloads.
  let Some(_slot) = InstallSlot::acquire(&state.installing) else {
    return Err(may_install_now(pi.any_busy(), true).unwrap_err().into());
  };
  may_install_now(pi.any_busy(), false)?;

  let (update, cached) = {
    let pending = state.pending.lock().map_err(|_| poisoned())?;
    let update = pending
      .update
      .clone()
      .ok_or_else(|| UpdateError::new("update_no_update", "no update was found; check first"))?;
    (update, pending.bytes.clone())
  };
  if install_support(std::env::consts::OS, std::env::var_os("APPIMAGE").is_some())
    == InstallSupport::Unsupported
  {
    return Err(UpdateError::new(
      "update_unsupported",
      "this installation cannot be updated in place; reinstall the new package",
    ));
  }

  // Download (skipped when a previous attempt already fetched and verified the file).
  let bytes = match cached {
    Some(bytes) => bytes,
    None => {
      let mut downloaded: u64 = 0;
      let mut reported: u64 = 0;
      let mut started = false;
      let bytes = update
        .download(
          |chunk, total| {
            if !started {
              started = true;
              let _ = on_event.send(UpdateEvent::Started { total });
            }
            downloaded += chunk as u64;
            if downloaded - reported >= PROGRESS_STEP_BYTES {
              reported = downloaded;
              let _ = on_event.send(UpdateEvent::Progress { downloaded, total });
            }
          },
          || {},
        )
        .await
        .map_err(|e| UpdateError::new("update_download_failed", format!("download failed: {e}")))?;
      state.pending.lock().map_err(|_| poisoned())?.bytes = Some(bytes.clone());
      bytes
    }
  };

  // A turn may have started during the download: the user's chat comes before the update.
  may_install_now(pi.any_busy(), false)?;
  let _ = on_event.send(UpdateEvent::Installing);

  log::info!("updater: stopping child processes to install {}", update.version);
  crate::stop_background_processes(&app);

  // Replacing the installed files is blocking work (unpack, copy): keep it off the async workers.
  let to_install = update.clone();
  let installed = tauri::async_runtime::spawn_blocking(move || to_install.install(bytes))
    .await
    .map_err(|e| UpdateError::new("update_install_failed", format!("install task failed: {e}")))?;

  if let Err(err) = installed {
    // Everything was stopped for nothing: bring pi back so the chat keeps working.
    log::error!("updater: install failed: {err}");
    if let Err(restart_err) = pi.restart(crate::lane::Lane::MAIN) {
      log::error!("updater: pi did not restart after the failed install: {restart_err}");
    }
    return Err(UpdateError::new("update_install_failed", format!("install failed: {err}")));
  }

  // Only reached on macOS and Linux (the Windows installer ends the process). `restart` does not
  // return; children were already stopped above because it does not run `RunEvent::Exit`.
  log::info!("updater: installed {}, restarting", update.version);
  app.restart()
}

/// Error for a poisoned lock (a panic elsewhere while holding it): reported, never propagated as a panic.
fn poisoned() -> UpdateError {
  UpdateError::new("update_check_failed", "updater state lock poisoned")
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  /// Scenario: the install gate refuses during a turn and during another install, allows otherwise.
  /// "Already installing" wins over "turn running" because it is the more specific answer.
  #[test]
  fn install_gate_table() {
    assert_eq!(may_install_now(false, false), Ok(()));
    assert_eq!(may_install_now(true, false), Err(InstallBlock::TurnRunning));
    assert_eq!(may_install_now(false, true), Err(InstallBlock::AlreadyInstalling));
    assert_eq!(may_install_now(true, true), Err(InstallBlock::AlreadyInstalling));
  }

  /// Scenario: the codes the UI translates are exactly these (a rename here breaks `ipc.ts`).
  #[test]
  fn block_codes_are_stable() {
    assert_eq!(UpdateError::from(InstallBlock::TurnRunning).code, "update_turn_running");
    assert_eq!(
      UpdateError::from(InstallBlock::AlreadyInstalling).code,
      "update_already_installing"
    );
  }

  /// Scenario: Linux without AppImage (a .deb) is the only place an update cannot be applied.
  #[test]
  fn install_support_by_os() {
    assert_eq!(install_support("linux", true), InstallSupport::Supported);
    assert_eq!(install_support("linux", false), InstallSupport::Unsupported);
    assert_eq!(install_support("windows", false), InstallSupport::Supported);
    assert_eq!(install_support("macos", false), InstallSupport::Supported);
  }

  /// Scenario: only a real public key turns the updater on; dev (no section), an empty key and the
  /// committed placeholder all leave it off.
  #[test]
  fn config_enabled_needs_a_real_key() {
    assert!(!config_enabled(None));
    assert!(!config_enabled(Some(&json!({ "endpoints": ["https://x"] }))));
    assert!(!config_enabled(Some(&json!({ "pubkey": "" }))));
    assert!(!config_enabled(Some(&json!({ "pubkey": "  " }))));
    assert!(!config_enabled(Some(&json!({ "pubkey": PLACEHOLDER_PUBKEY }))));
    assert!(!config_enabled(Some(&json!({ "pubkey": 5 }))));
    assert!(config_enabled(Some(&json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu" }))));
  }

  /// Scenario: notes are trimmed, empty ones disappear, huge ones are cut on a character boundary.
  #[test]
  fn notes_are_normalized() {
    assert_eq!(normalize_notes(None), None);
    assert_eq!(normalize_notes(Some("  \n ")), None);
    assert_eq!(normalize_notes(Some("  Fixes a bug \n")), Some("Fixes a bug".to_string()));
    // Multi-byte characters must not be split by the cut.
    let long = "è".repeat(MAX_NOTES_CHARS + 10);
    let cut = normalize_notes(Some(&long)).unwrap();
    assert_eq!(cut.chars().count(), MAX_NOTES_CHARS + 1);
    assert!(cut.ends_with('…'));
  }

  /// Scenario: the UI description marks an update as installable only where it can be applied.
  #[test]
  fn info_reflects_support() {
    let ok =
      build_info("0.1.1", "0.1.0", Some("notes"), Some(1_700_000_000), &InstallSupport::Supported);
    assert!(ok.installable);
    assert_eq!(ok.notes.as_deref(), Some("notes"));
    let deb = build_info("0.1.1", "0.1.0", None, None, &InstallSupport::Unsupported);
    assert!(!deb.installable);
    assert_eq!(deb.notes, None);
  }

  /// Scenario: the JSON shapes the UI relies on (tags and field names) do not drift.
  #[test]
  fn wire_format() {
    assert_eq!(
      serde_json::to_value(UpdateCheck::Disabled).unwrap(),
      json!({ "state": "disabled" })
    );
    assert_eq!(
      serde_json::to_value(UpdateCheck::UpToDate { current: "0.1.0".into() }).unwrap(),
      json!({ "state": "up_to_date", "current": "0.1.0" })
    );
    let info = build_info("0.1.1", "0.1.0", None, None, &InstallSupport::Supported);
    assert_eq!(
      serde_json::to_value(UpdateCheck::Available { info }).unwrap(),
      json!({ "state": "available", "info": {
        "version": "0.1.1", "current": "0.1.0", "notes": null, "pub_date": null, "installable": true } })
    );
    assert_eq!(
      serde_json::to_value(UpdateEvent::Progress { downloaded: 5, total: None }).unwrap(),
      json!({ "type": "progress", "downloaded": 5, "total": null })
    );
    assert_eq!(
      serde_json::to_value(UpdateEvent::Installing).unwrap(),
      json!({ "type": "installing" })
    );
    assert_eq!(
      serde_json::to_value(UpdateError::new("update_no_update", "x")).unwrap(),
      json!({ "code": "update_no_update", "message": "x" })
    );
  }

  /// Scenario: the install slot is exclusive and is released when the holder is dropped, so a
  /// failed attempt can be retried.
  #[test]
  fn install_slot_is_exclusive_and_released() {
    let flag = AtomicBool::new(false);
    let first = InstallSlot::acquire(&flag);
    assert!(first.is_some());
    assert!(InstallSlot::acquire(&flag).is_none());
    drop(first);
    assert!(InstallSlot::acquire(&flag).is_some());
  }
}
