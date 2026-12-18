/**
 * State of the in-app updater, shared by the update banner and the Settings section.
 *
 * Role: the shell (`src-tauri/src/updater.rs`) remembers the update it found; this store mirrors it for
 * the UI so that a check made from Settings also lights the banner (and the other way round) and a
 * download keeps running while the user navigates. It is a small external store read through
 * `useSyncExternalStore`, not React state, for exactly that reason.
 *
 * Rules kept here (the shell enforces the real ones; the UI just does not offer what would be refused):
 * - nothing is installed without a click: {@link installUpdate} is only called by buttons;
 * - a failure of the silent start-up check is ignored (offline is normal); a manual check shows it;
 * - a failed install keeps the update available, with the reason, so the button can be pressed again
 *   (e.g. after "a reply is in progress").
 * Outside the desktop shell (plain browser during UI development) every function does nothing.
 *
 * Used by: `UpdateNotice` (banner in `MainShell`) and `AboutUpdates` (section of Settings).
 */
import { Channel } from '@tauri-apps/api/core'
import { useSyncExternalStore } from 'react'
import { updateCheck, updateInstall } from '@/data/adapters/shell/ipc'
import { UpdateError, type UpdateErrorCode, type UpdateEvent, type UpdateInfo } from '@/data/updater'

export type UpdatePhase =
  /** Nothing known yet (or the silent check found nothing / failed). */
  | 'idle'
  | 'checking'
  /** This build has no updater (development build). */
  | 'disabled'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'installing'
  /** A manual check failed (`error` says why); there is no update to show. */
  | 'error'

export interface UpdateState {
  phase: UpdatePhase
  /** The update on offer, in `available`, `downloading` and `installing` (and kept after a failed install). */
  info: UpdateInfo | null
  /** Version running now, once a check answered. */
  current: string | null
  /** Bytes received so far and the total when known (`downloading` only). */
  downloaded: number
  total: number | null
  /** Why the last manual check or the last install attempt failed. */
  error: UpdateErrorCode | null
  /** The user chose "Later": the banner stays hidden until the app restarts (Settings still shows it). */
  postponed: boolean
}

const INITIAL: UpdateState = { phase: 'idle', info: null, current: null, downloaded: 0, total: null, error: null, postponed: false }

let state: UpdateState = INITIAL
const listeners = new Set<() => void>()

function set(patch: Partial<UpdateState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

/** Delay before the start-up check, so it never competes with the app's own start (pi, history). */
export const STARTUP_CHECK_DELAY_MS = 10_000

/** Progress as text: "42%" when the total is known, otherwise the megabytes received. */
export function progressLabel(downloaded: number, total: number | null): string {
  if (total && total > 0) return `${Math.min(100, Math.floor((downloaded / total) * 100))}%`
  return `${(downloaded / (1024 * 1024)).toFixed(1)} MB`
}

/** True inside the desktop app; elsewhere there is no shell to ask. */
export function inDesktopShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** Error code of a failure, or `fallback` when it is not an {@link UpdateError}. */
function codeOf(err: unknown, fallback: UpdateErrorCode): UpdateErrorCode {
  return err instanceof UpdateError ? err.code : fallback
}

/**
 * Asks the shell whether a newer version exists.
 * @param manual true when the user pressed "Check for updates": a failure is then reported, and a
 *   "Later" given earlier is forgotten. The start-up check is silent.
 */
export async function checkForUpdates(manual = false): Promise<void> {
  if (!inDesktopShell()) return
  // Never disturb a download or another check.
  if (['checking', 'downloading', 'installing'].includes(state.phase)) return
  const previous = state
  set({ phase: 'checking', error: null, ...(manual ? { postponed: false } : {}) })
  try {
    const answer = await updateCheck()
    if (answer.state === 'disabled') set({ phase: 'disabled', info: null })
    else if (answer.state === 'up_to_date') set({ phase: 'upToDate', info: null, current: answer.current })
    else set({ phase: 'available', info: answer.info, current: answer.info.current })
  } catch (err) {
    // Silent check: go back to what we knew. Manual check: say what happened.
    if (manual) set({ phase: 'error', info: null, error: codeOf(err, 'update_check_failed') })
    else set({ phase: previous.phase === 'checking' ? 'idle' : previous.phase, error: previous.error })
  }
}

/**
 * Downloads and installs the update on offer; the app restarts when it works, so on success this
 * normally never gets to the end. Called only from the "Install and restart" buttons.
 */
export async function installUpdate(): Promise<void> {
  const info = state.info
  if (!inDesktopShell() || !info || !info.installable) return
  if (state.phase !== 'available') return
  set({ phase: 'downloading', error: null, downloaded: 0, total: null })
  const events = new Channel<UpdateEvent>()
  events.onmessage = (event) => {
    if (event.type === 'started') set({ downloaded: 0, total: event.total })
    else if (event.type === 'progress') set({ downloaded: event.downloaded, total: event.total })
    else set({ phase: 'installing' })
  }
  try {
    await updateInstall(events)
    // Reaching here means the shell did not restart us (should not happen): show the last phase.
    set({ phase: 'installing' })
  } catch (err) {
    // Keep the update on offer so the button can be pressed again.
    set({ phase: 'available', error: codeOf(err, 'update_install_failed') })
  }
}

/** "Later": hides the banner until the next launch. */
export function postponeUpdate(): void {
  set({ postponed: true })
}

/** Test helper: forgets everything, as at a fresh launch. */
export function resetUpdateStore(): void {
  state = INITIAL
  listeners.forEach((l) => l())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Current updater state; re-renders on every change. */
export function useUpdate(): UpdateState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}
