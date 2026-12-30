/**
 * The browser tabs of a chat, as the panel shows them.
 *
 * All chats share one browser, but each has a group of tabs of its own, called a *session*
 * (src-tauri/src/browser/session.rs). A session is named after its chat; a side thread uses the tabs of
 * the chat it was opened from, so its session is that chat. The shell decides which session a
 * conversation belongs to; every browser event says which session it is about, and the panel, the header
 * pill and the notice above the composer look only at their own.
 *
 * Used by BrowserPanel, BrowserTabs, BrowserWaitNotice and shell/BrowserDockButton.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'

/** Event with the tab strip of a session at every change (`TABS_EVENT` in commands.rs). */
export const TABS_EVENT = 'browser://tabs'

/** `TabView` of session.rs. */
export interface BrowserTab {
  /** Unique inside its session only, e.g. `t3`. */
  id: string
  title: string
  url: string
  loading: boolean
  /** The tab the panel shows. */
  shown: boolean
  /** An agent works on it, or did at its last turn. */
  agent: boolean
}

/** `TabsView` of session.rs. */
export interface BrowserTabs {
  session: string
  /** Grows at every change: an event with a lower number is older than what is shown. */
  rev: number
  tabs: BrowserTab[]
  /** Most tabs a chat may open. */
  limit: number
}

/** What to call a tab: its title, else its site, else "new tab". */
export function tabLabel(tab: Pick<BrowserTab, 'title' | 'url'>, untitled: string): string {
  if (tab.title.trim()) return tab.title
  try {
    return new URL(tab.url).host || untitled
  } catch {
    return untitled
  }
}

/**
 * Keeps the newest of two tab strips of the same session. The first load and the events travel apart, so
 * they can arrive in any order.
 */
export function newerTabs(current: BrowserTabs | null, next: BrowserTabs): BrowserTabs {
  return current && current.session === next.session && current.rev > next.rev ? current : next
}

/** Loads the tab strip of a conversation; also how the UI learns its session. */
const loadTabs = (conversationId: string) => invoke<BrowserTabs>('browser_tabs_get', { conversationId })

/**
 * Session of a conversation. Until the shell answers it is the conversation itself, which is already right
 * for every chat but a side thread.
 */
export function useBrowserSession(conversationId: string): string {
  const [found, setFound] = useState({ conversationId, session: conversationId })
  useEffect(() => {
    let disposed = false
    void loadTabs(conversationId).then(
      ({ session }) => {
        if (!disposed) setFound({ conversationId, session })
      },
      () => {},
    )
    return () => {
      disposed = true
    }
  }, [conversationId])
  return found.conversationId === conversationId ? found.session : conversationId
}

/** The tab strip of a session, or null until it is known. */
export function useBrowserTabs(session: string): BrowserTabs | null {
  const [view, setView] = useState<BrowserTabs | null>(null)
  useEffect(() => {
    let disposed = false
    const accept = (next: BrowserTabs) => {
      if (!disposed && next.session === session) setView((current) => newerTabs(current, next))
    }
    // Listen first, then load: a change in between is not lost, and `rev` tells which one is newer.
    const unlisten = listen<BrowserTabs>(TABS_EVENT, ({ payload }) => accept(payload))
    void unlisten.then(() => loadTabs(session)).then(accept, () => {})
    return () => {
      disposed = true
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [session])
  return view?.session === session ? view : null
}
