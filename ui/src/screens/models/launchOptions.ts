/**
 * Remembers the Advanced settings the user chose for each model, on this computer.
 *
 * Role: a model keeps the settings it was last started with, so "Start" in the list launches it
 * the way the user configured it and the Advanced dialog opens on those values. They are plain
 * preferences (no secret, no path), so the WebView's local storage is the right place.
 * Used by: ReadyTab (quick start) and AdvancedDialog (edit / reset).
 */
import type { LaunchOptions } from '../../backend/models/api'

const PREFIX = 'aion.models.options.'

/** Storage key of one model version. */
const keyOf = (modelId: string, quantId: string) => `${PREFIX}${modelId}/${quantId}`

/** Drops unset fields so "no customisation" is an empty object. */
export function cleanOptions(o: LaunchOptions): LaunchOptions {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')) as LaunchOptions
}

/** Settings saved for this model version ({} when none or unreadable). */
export function loadOptions(modelId: string, quantId: string): LaunchOptions {
  try {
    const raw = localStorage.getItem(keyOf(modelId, quantId))
    return raw ? cleanOptions(JSON.parse(raw) as LaunchOptions) : {}
  } catch {
    return {}
  }
}

/** Saves the settings; an empty set removes the entry. */
export function saveOptions(modelId: string, quantId: string, options: LaunchOptions): void {
  const clean = cleanOptions(options)
  try {
    if (Object.keys(clean).length === 0) localStorage.removeItem(keyOf(modelId, quantId))
    else localStorage.setItem(keyOf(modelId, quantId), JSON.stringify(clean))
  } catch {
    // Storage full or blocked: the settings still apply to this launch, they just are not remembered.
  }
}

/** True when the model has saved customisations (shown as a badge in the list). */
export function hasCustomOptions(modelId: string, quantId: string): boolean {
  return Object.keys(loadOptions(modelId, quantId)).length > 0
}
