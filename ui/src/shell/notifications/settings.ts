/**
 * The user's choices about system notifications: which ones to receive.
 *
 * Role: small localStorage-backed store, like the other per-device preferences of the UI. Read by
 * `agent-notifications.ts` before sending, and shown by `NotificationSettings.tsx`. Both are on by
 * default: a user who does not know the feature exists is the one who needs it.
 */
import { useSyncExternalStore } from 'react'

export interface NotificationSettings {
  /** The agent finished, or failed. */
  done: boolean
  /** The agent waits for the user: a question, a permission, a plan to approve. */
  attention: boolean
}

const STORAGE_KEY = 'aion_notifications'
const DEFAULTS: NotificationSettings = { done: true, attention: true }

const listeners = new Set<() => void>()
/** Last value read; kept so that `useSyncExternalStore` gets a stable object. */
let current: NotificationSettings | null = null

/** Current choices; missing or unreadable values mean the defaults. */
export function getNotificationSettings(): NotificationSettings {
  if (current) return current
  let stored: Partial<NotificationSettings> | null = null
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<NotificationSettings> | null
  } catch {
    // Unreadable storage: the defaults apply.
  }
  current = { done: stored?.done !== false && DEFAULTS.done, attention: stored?.attention !== false && DEFAULTS.attention }
  return current
}

/** Changes one or both choices and remembers them on this device. */
export function setNotificationSettings(change: Partial<NotificationSettings>): void {
  current = { ...getNotificationSettings(), ...change }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Not stored: the choice still holds until the app closes.
  }
  listeners.forEach((l) => l())
}

/** React binding of the choices. */
export function useNotificationSettings(): NotificationSettings {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, getNotificationSettings)
}

/** Test helper: forget the cached value so that storage is read again. */
export function resetNotificationSettings(): void {
  current = null
}
