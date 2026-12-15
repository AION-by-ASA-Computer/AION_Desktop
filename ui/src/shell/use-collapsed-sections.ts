/**
 * Remembers which sidebar sections (Favorites, Projects, Chats) the user has collapsed, per
 * install, in localStorage.
 *
 * Ported from AION_Agents chat-ui (`lib/shell/use-collapsed-sections.ts`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Logic unchanged; the storage helpers are exported
 * (`readCollapsedSections`, `toggleCollapsedSection`) so they can be unit-tested without React.
 *
 * Uses `useSyncExternalStore` so several components reading the same key stay in sync. Storage
 * failures (blocked site data) just mean the choice is not remembered.
 */
import { useCallback, useSyncExternalStore } from 'react'

/** `recent` is the "Chats" section (id kept so remembered choices survive); `folders` is legacy. */
export type SidebarSectionId = 'favorites' | 'projects' | 'folders' | 'recent'

export const COLLAPSED_SECTIONS_KEY = 'aion-chat-sidebar-collapsed-sections'
/** Same-tab notification: the native `storage` event only fires in other tabs. */
const CHANGE_EVENT = 'aion-sidebar-sections-changed'

function readRaw(): string {
  try {
    return localStorage.getItem(COLLAPSED_SECTIONS_KEY) ?? ''
  } catch {
    return ''
  }
}

/** Parse the stored JSON; anything malformed means "nothing collapsed". */
export function parseCollapsedSections(raw: string): SidebarSectionId[] {
  try {
    const v: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? (v.filter((x) => typeof x === 'string') as SidebarSectionId[]) : []
  } catch {
    return []
  }
}

/** Collapsed sections as currently stored. */
export function readCollapsedSections(): SidebarSectionId[] {
  return parseCollapsedSections(readRaw())
}

/**
 * Flip one section in storage and notify subscribers.
 *
 * @returns false when storage refused the write (the choice is then not applied anywhere)
 */
export function toggleCollapsedSection(id: SidebarSectionId): boolean {
  const current = readCollapsedSections()
  const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
  try {
    localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify(next))
  } catch {
    return false
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
  return true
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange)
  window.addEventListener(CHANGE_EVENT, onChange)
  return () => {
    window.removeEventListener('storage', onChange)
    window.removeEventListener(CHANGE_EVENT, onChange)
  }
}

/** Returns `isCollapsed(section)` and `toggle(section)`. */
export function useCollapsedSections() {
  // The snapshot is the raw string: stable identity between renders.
  const raw = useSyncExternalStore(subscribe, readRaw, () => '')
  const collapsed = parseCollapsedSections(raw)

  const isCollapsed = (id: SidebarSectionId) => collapsed.includes(id)
  const toggle = useCallback((id: SidebarSectionId) => {
    toggleCollapsedSection(id)
  }, [])

  return { isCollapsed, toggle }
}
