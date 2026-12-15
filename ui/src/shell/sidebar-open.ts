/**
 * Persisted open/closed state of the left sidebar and its initial value.
 *
 * Role: split from `ShellProvider.tsx` so that file exports only a component (fast refresh) and so
 * the initialisation rule can be unit-tested. Used by `ShellProvider`.
 */

/** localStorage key remembering whether the user left the sidebar open ("1") or closed ("0"). */
export const SIDEBAR_OPEN_KEY = 'aion-chat-sidebar-open'

/**
 * Initial value of the sidebar-open flag.
 *
 * On wide screens the stored choice wins (open by default). Below `lg` the sidebar is an overlay
 * drawer, so it always starts closed: a choice made on a desktop window must not cover the chat
 * of a narrow one.
 */
export function initialSidebarOpen(): boolean {
  try {
    if (!window.matchMedia('(min-width: 1024px)').matches) return false
    return localStorage.getItem(SIDEBAR_OPEN_KEY) !== '0'
  } catch {
    return false
  }
}
