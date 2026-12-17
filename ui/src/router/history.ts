/**
 * Minimal History-API router store for the desktop UI.
 *
 * Role: single source of truth for the current location. `hooks.ts` (usePathname, useRouter, ...)
 * and `Link.tsx` are thin wrappers over it, and every screen reads and changes the location
 * through them. Besides `navigate()`, it also observes raw `history.pushState` / `replaceState`
 * calls (the chat view rewrites the URL that way when a conversation gets its id), and `popstate`
 * (back/forward). Everything is exposed as a `useSyncExternalStore`-compatible store.
 */

/** Event dispatched on `window` whenever the location may have changed. */
const LOCATION_EVENT = 'aion:location-change'

let patched = false

/**
 * Wrap `history.pushState` / `replaceState` once so that direct calls also notify subscribers
 * (the native functions do not fire any event). Idempotent; called lazily on first subscribe.
 */
function patchHistory(): void {
  if (patched || typeof window === 'undefined') return
  patched = true
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method].bind(history)
    history[method] = (...args: Parameters<History['pushState']>) => {
      original(...args)
      window.dispatchEvent(new Event(LOCATION_EVENT))
    }
  }
}

/**
 * Subscribe to location changes (store `subscribe` for useSyncExternalStore).
 *
 * @param onChange callback invoked after every navigation
 * @returns the unsubscribe function
 */
export function subscribeLocation(onChange: () => void): () => void {
  patchHistory()
  window.addEventListener('popstate', onChange)
  window.addEventListener(LOCATION_EVENT, onChange)
  return () => {
    window.removeEventListener('popstate', onChange)
    window.removeEventListener(LOCATION_EVENT, onChange)
  }
}

/** Snapshot of the current path (without query string), e.g. `/settings/providers`. */
export function getPathname(): string {
  return window.location.pathname
}

/** Snapshot of the current query string including the leading `?` (or an empty string). */
export function getSearch(): string {
  return window.location.search
}

/**
 * Navigate to a same-app URL without reloading the page.
 *
 * @param href path (optionally with query/hash), e.g. `/models` or `/?thread=abc`
 * @param replace when true the current history entry is replaced instead of pushing a new one
 */
export function navigate(href: string, replace = false): void {
  patchHistory()
  if (replace) history.replaceState(null, '', href)
  else history.pushState(null, '', href)
}
