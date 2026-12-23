/**
 * Download list helpers of the Browser panel's downloads strip (`BrowserDownloads.tsx`): the shape
 * the shell sends for each download (`src-tauri/src/browser/files.rs`) and pure folding helpers.
 */

/** One download, as `files.rs` sends it (`Download`, camelCase). */
export interface BrowserDownload {
  id: string
  name: string
  /** Saved path; empty until the file is complete. */
  path: string
  state: 'progress' | 'completed' | 'canceled' | string
  received: number
  /** 0 when the site did not say the size. */
  total: number
  /** The chat of the tab it came from; null when unknown, and then every chat shows it. */
  session: string | null
}

/**
 * Folds one update into the list: replaces the download with the same id, or puts a new one
 * first (most recent on top).
 */
export function mergeDownload(list: BrowserDownload[], update: BrowserDownload): BrowserDownload[] {
  const at = list.findIndex((d) => d.id === update.id)
  if (at === -1) return [update, ...list]
  const next = list.slice()
  next[at] = update
  return next
}

/** Percentage of a download in progress, or null when the size is unknown. */
export function downloadPercent(d: BrowserDownload): number | null {
  if (d.total <= 0) return null
  return Math.min(100, Math.round((d.received / d.total) * 100))
}
