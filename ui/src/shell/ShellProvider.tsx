/**
 * State holder of the app shell: header and dock slots, sidebar open flag, conversation actions.
 *
 * Adapted from AION_Agents chat-ui (`lib/shell/shell-context.tsx`, commit c860fcd, Apache-2.0); see
 * docs/ui-port-manifest.md. The sidebar-open bootstrap that web `MainShell` ran in an effect is now
 * the lazy initial state, so the first paint already has the right layout (no open/close flash).
 * Mounted by `MainShell`; consumers use the hooks of `shell-context.ts`.
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ShellActionsContext,
  ShellChromeContext,
  ShellSidebarOpenContext,
  type ShellActions,
  type ShellChromeState,
} from './shell-context'
import { SIDEBAR_OPEN_KEY, initialSidebarOpen } from './sidebar-open'
import { useConversationThreads } from './use-conversation-threads'
import type { DockTab } from '@/lib/layout/dock-tab'

/** Remember the user's choice; storage failures only lose the memory. */
function persistSidebarOpen(open: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_OPEN_KEY, open ? '1' : '0')
  } catch {
    /* ignore */
  }
}

/** Provides the shell contexts to everything below it. Must sit inside `DataProvider`. */
export function ShellProvider({ children }: { children: ReactNode }) {
  const threads = useConversationThreads()
  const [header, setHeader] = useState<ReactNode>(null)
  const [dock, setDock] = useState<ReactNode>(null)
  const [dockOpen, setDockOpen] = useState(false)
  // Active dock tab: only written through setDockTab (the chat's useDockState), so `dockOpen` and
  // the tab never drift apart (docs/piano-fase-5-dock.md).
  const [dockTab, setDockTabState] = useState<DockTab>('none')
  const [sidebarOpen, setSidebarOpenState] = useState<boolean>(initialSidebarOpen)
  const dockCloseRef = useRef<(() => void) | null>(null)
  const dockToggleRef = useRef<(() => void) | null>(null)

  const setDockCloseHandler = useCallback((handler: (() => void) | null) => {
    dockCloseRef.current = handler
  }, [])
  const invokeDockClose = useCallback(() => {
    dockCloseRef.current?.()
  }, [])
  const setDockToggleHandler = useCallback((handler: (() => void) | null) => {
    dockToggleRef.current = handler
  }, [])
  const invokeDockToggle = useCallback(() => {
    dockToggleRef.current?.()
  }, [])

  const setDockTab = useCallback((tab: DockTab) => {
    setDockTabState(tab)
    // The tab is the source of truth for openness: any tab opens the dock, 'none' closes it.
    setDockOpen(tab !== 'none')
  }, [])

  const clearChrome = useCallback(() => {
    setHeader(null)
    setDock(null)
    setDockOpen(false)
    // Leaving the chat screen: the dock reverts to the closed default until a chat fills it again.
    setDockTabState('none')
  }, [])

  const setSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpenState(open)
    persistSidebarOpen(open)
  }, [])
  const toggleSidebar = useCallback(() => {
    // Persist inside the updater's result so the stored value always matches the new state.
    setSidebarOpenState((prev) => {
      persistSidebarOpen(!prev)
      return !prev
    })
  }, [])
  const closeSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen])

  const actions = useMemo<ShellActions>(
    () => ({
      ...threads,
      setHeader,
      setDock,
      setDockOpen,
      setDockTab,
      clearChrome,
      toggleSidebar,
      closeSidebar,
      setSidebarOpen,
      setDockCloseHandler,
      invokeDockClose,
      setDockToggleHandler,
      invokeDockToggle,
    }),
    [threads, clearChrome, toggleSidebar, closeSidebar, setSidebarOpen, setDockCloseHandler, invokeDockClose, setDockTab, setDockToggleHandler, invokeDockToggle],
  )
  const chrome = useMemo<ShellChromeState>(() => ({ header, dock, dockOpen, dockTab }), [header, dock, dockOpen, dockTab])

  return (
    <ShellActionsContext.Provider value={actions}>
      <ShellChromeContext.Provider value={chrome}>
        <ShellSidebarOpenContext.Provider value={sidebarOpen}>{children}</ShellSidebarOpenContext.Provider>
      </ShellChromeContext.Provider>
    </ShellActionsContext.Provider>
  )
}
