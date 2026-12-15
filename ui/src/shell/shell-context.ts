/**
 * Contexts and hooks of the app shell (header slot, dock slot, sidebar open state, thread actions).
 *
 * Adapted from AION_Agents chat-ui (`lib/shell/shell-context.tsx`, commit c860fcd, Apache-2.0); see
 * docs/ui-port-manifest.md. The sidebar "tunings" panel (runtime tuning / presets) was pruned: the
 * desktop has no such backend settings. The provider component is in `ShellProvider.tsx`.
 *
 * Three contexts keep re-renders narrow: actions (stable), chrome (header/dock slots, changes when
 * a screen sets them) and the sidebar-open flag. Used by `MainShell`, `Sidebar` and, in Phase 4,
 * the chat view that fills the header and dock slots.
 */
import { createContext, useContext, type ReactNode } from 'react'
import type { useConversationThreads } from './use-conversation-threads'
import type { DockTab } from '@/lib/layout/dock-tab'

/** Everything a screen or the sidebar can ask of the shell. */
export type ShellActions = ReturnType<typeof useConversationThreads> & {
  /** Fill the header slot (chat view: title, toggles). */
  setHeader: (node: ReactNode) => void
  /** Fill the right-dock slot (Phase 5 panels, `dock/DockShell`). */
  setDock: (node: ReactNode) => void
  setDockOpen: (open: boolean) => void
  /**
   * Set the active dock tab and mirror it into `dockOpen` (any tab opens, 'none' closes). The
   * single writer is the chat's `useDockState` (docs/piano-fase-5-dock.md): the shell only stores
   * and paints it, so the header toggle and the mobile drawer stay in sync.
   */
  setDockTab: (tab: DockTab) => void
  /** Empty header and dock (a screen unmounting). */
  clearChrome: () => void
  toggleSidebar: () => void
  closeSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  /** Register what to do when the dock's own close button is used (the chat resets its tab). */
  setDockCloseHandler: (handler: (() => void) | null) => void
  invokeDockClose: () => void
  /** Register the chat's header-toggle handler (`useDockState.toggleDock`). */
  setDockToggleHandler: (handler: (() => void) | null) => void
  /** Invoke the registered toggle handler (ChatHeader button). */
  invokeDockToggle: () => void
}

/** Header/dock slots, whether the dock is open and its active tab. */
export interface ShellChromeState {
  header: ReactNode
  dock: ReactNode
  dockOpen: boolean
  /** Active dock tab ('none' = closed); drives the header toggle highlight. */
  dockTab: DockTab
}

export const ShellActionsContext = createContext<ShellActions | null>(null)
export const ShellChromeContext = createContext<ShellChromeState | null>(null)
export const ShellSidebarOpenContext = createContext<boolean>(false)

/** Shell actions. @throws outside `ShellProvider`. */
export function useShellActions(): ShellActions {
  const ctx = useContext(ShellActionsContext)
  if (!ctx) throw new Error('useShellActions must be used within ShellProvider')
  return ctx
}

/** Header/dock slots. @throws outside `ShellProvider`. */
export function useShellChrome(): ShellChromeState {
  const ctx = useContext(ShellChromeContext)
  if (!ctx) throw new Error('useShellChrome must be used within ShellProvider')
  return ctx
}

/** Whether the sidebar is open (drawer on mobile, expanded column on desktop). */
export function useSidebarOpen(): boolean {
  return useContext(ShellSidebarOpenContext)
}
