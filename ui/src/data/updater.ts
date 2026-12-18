/**
 * Types of the in-app updater (`src-tauri/src/updater.rs`) and its typed failure.
 *
 * Role: shared vocabulary between the shell adapter (`adapters/shell/ipc.ts`, which maps the shell's
 * `{ code, message }` failures to {@link UpdateError}) and the UI (`shell/updater/`). There is no port:
 * updates exist only inside the desktop app, and the UI does nothing outside it.
 */

/** An available update, as the shell describes it (`UpdateInfo` in Rust). */
export interface UpdateInfo {
  /** The new version, e.g. `0.1.1`. */
  version: string
  /** The version running now. */
  current: string
  /** Short release notes, or null. */
  notes: string | null
  /** Publication time in Unix seconds, or null. */
  pub_date: number | null
  /** False when the update cannot be applied in place (Linux `.deb`): the user must reinstall. */
  installable: boolean
}

/** Answer of `update_check` (`UpdateCheck` in Rust). */
export type UpdateCheck =
  /** This build has no updater (development build, or a release still without its signing key). */
  | { state: 'disabled' }
  | { state: 'up_to_date'; current: string }
  | { state: 'available'; info: UpdateInfo }

/** Progress of `update_install`, streamed on a channel (`UpdateEvent` in Rust). */
export type UpdateEvent =
  | { type: 'started'; total: number | null }
  | { type: 'progress'; downloaded: number; total: number | null }
  /** The file is verified; the app is about to stop and restart. */
  | { type: 'installing' }

/** Reasons an update command can fail (mirror of the `update_*` codes of `updater.rs`). */
export type UpdateErrorCode =
  | 'update_check_failed'
  | 'update_no_update'
  | 'update_turn_running'
  | 'update_already_installing'
  | 'update_unsupported'
  | 'update_download_failed'
  | 'update_install_failed'

/** Failure of an update command the UI can explain. */
export class UpdateError extends Error {
  /** Machine-readable reason, so the UI can show a translated message. */
  readonly code: UpdateErrorCode
  /** What the shell said (for the log; not translated). */
  readonly detail?: string
  constructor(code: UpdateErrorCode, detail?: string) {
    super(code)
    this.name = 'UpdateError'
    this.code = code
    this.detail = detail
  }
}
