/**
 * useDockState — the single source of truth of the right dock (Phase 5, Traccia A / T1).
 *
 * Role: owns the dock state machine for the chat screen — which tabs are offered (capability
 * registry), which is active (synced to the shell chrome so the header toggle and the drawer
 * follow), the open file-preview target, the chat file list (session files) and the auto-open
 * policy on artifact activity. `ChatView` mounts it once, fills the shell dock slot with
 * `<DockShell>` and forwards every emitted `ChatChunk` to `notifyArtifactActivity`.
 *
 * Why a hook + shell chrome (and not local state): the toggle lives in `ChatHeader` (rendered by
 * `MainShell`, outside `ChatView`), so the active tab must live in `ShellProvider`; this hook is
 * the only writer of the dock chrome fields while a chat is mounted (docs/piano-fase-5-dock.md).
 *
 * Auto-open policy (docs/piano-fase-5-dock.md §4):
 *  - a non-plan artifact activity (`artifact_start` not type plan, or `artifact_end` with a path)
 *    opens the artifacts tab at most once per turn (`autoOpenedRef`);
 *  - a manual close during the turn is respected until the next `turn_started` (`userClosedRef`);
 *  - `orchestration_plan_pending` (a plan proposed or revised by the agent) opens the `plan` tab, also
 *    vetoed by a manual close (vendor `ChatWorkspace` does the same);
 *  - neither ever replaces an open side thread: it runs next to the chat, so the user may be typing
 *    in it while the chat produces files.
 *
 * Used by: `chat/ChatView.tsx`, `dock/DockShell.tsx` (through the props ChatView passes).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useData } from '@/data/data-context'
import type { SessionFileRow } from '@/domain/entities'
import type { ChatChunk } from '@/domain/sse/types'
import { useShellActions, useShellChrome } from '@/shell/shell-context'
import type { DockTab } from '@/lib/layout/dock-tab'
import { getAvailableTabs } from './capabilities'

/** The file currently open in the file tab (null while no preview target exists). */
export interface FilePreviewTarget {
  conversationId: string
  relativePath: string
  /** Display name (basename of the path). */
  name: string
}

/** Everything `DockShell` and `ChatView` need from the dock state machine. */
export interface DockStateApi {
  /** Active tab (mirrors the shell chrome; 'none' = closed). */
  dockTab: DockTab
  /** Tabs offered in the tab bar: capability registry + the open file preview. */
  availableTabs: Array<Exclude<DockTab, 'none'>>
  /** The open file-preview target (null = file tab not available). */
  filePreview: FilePreviewTarget | null
  /** Header/toggle behaviour: open the last active tab or close the dock (web `toggleDock`). */
  toggleDock: () => void
  /** Close the dock and remember it (web `closeDock`; blocks auto-open until the next turn). */
  closeDock: () => void
  /** Switch to a specific tab (tab-bar click). */
  openTab: (tab: Exclude<DockTab, 'none'>) => void
  /** Open (or replace) the file tab preview (row/card click). */
  openFilePreview: (conversationId: string, relativePath: string) => void
  /** Feed one emitted chunk of the running turn: drives the auto-open gate. */
  notifyArtifactActivity: (chunk: ChatChunk) => void
  /** Files of the conversation shown by the artifacts panel (uploads + workspace-derived). */
  sessionFiles: SessionFileRow[]
  loadingFiles: boolean
  /** Re-read the file list (panel refresh button and turn end). */
  refreshFiles: () => Promise<void>
}

/** Basename for the preview header (paths are workspace-relative, '/' separated). */
function displayName(relativePath: string): string {
  return relativePath.split('/').filter(Boolean).pop() ?? relativePath
}

/**
 * Mount the dock state for one conversation. `hasPlan` (the chat has a Plan Mode plan) makes the `plan` tab
 * available, `hasThread` (a side thread is selected) the `thread` tab; when that thread goes away while
 * its tab is showing, the dock closes. `hasProject` (the chat belongs to a project) adds the `project` tab. Call it exactly once from `ChatView`; the returned
 * api is passed to `<DockShell>` and the shell action registration happens in ChatView's layout
 * effect so the chrome is painted before the first frame (no flash of a closed dock on reload).
 */
export function useDockState(conversationId: string, hasPlan = false, hasThread = false, hasProject = false): DockStateApi {
  const data = useData()
  const chrome = useShellChrome()
  const actions = useShellActions()

  /** Last tab shown: what the header toggle restores after a close. */
  const lastActiveRef = useRef<Exclude<DockTab, 'none'>>('artifacts')
  /** True once the user closed the dock manually during the current turn (blocks auto-open). */
  const userClosedRef = useRef(false)
  /** True once the auto-open fired for the current turn (at most one auto-open per turn). */
  const autoOpenedRef = useRef(false)

  const [filePreview, setFilePreview] = useState<FilePreviewTarget | null>(null)
  const [sessionFiles, setSessionFiles] = useState<SessionFileRow[]>([])
  const [loadingFiles, setLoadingFiles] = useState(false)

  const dockTab = chrome.dockTab
  /** Current tab for callbacks captured at the start of a turn (`notifyArtifactActivity`). */
  const dockTabRef = useRef(dockTab)
  useEffect(() => {
    dockTabRef.current = dockTab
    // Covers the tabs opened without `openTab` too (a side thread, the browser button).
    if (dockTab !== 'none') lastActiveRef.current = dockTab
  }, [dockTab])

  /** Chat files: uploads come from stored attachments, workspace rows from the tool ledger. */
  const refreshFiles = useCallback(async () => {
    setLoadingFiles(true)
    try {
      // Both listings come from the files port (docs/piano-fase-5-dock.md T2): uploads are the
      // persisted user attachments, workspace rows are derived from the tool segments' input.
      const [uploads, workspace] = await Promise.all([
        data.files.listUploads(conversationId),
        data.files.listFiles(conversationId, 'workspace/'),
      ])
      const rows: SessionFileRow[] = [
        // Uploads first (persisted attachments), then agent-written files (from the tool ledger).
        ...uploads.map((u) => ({
          relative_path: u.relative_path,
          name: u.original_name ?? undefined,
          mime: u.mime ?? undefined,
        })),
        ...workspace,
      ]
      setSessionFiles(rows)
    } catch {
      // A failed listing must never break the chat: the panel just shows the empty state.
      setSessionFiles([])
    } finally {
      setLoadingFiles(false)
    }
  }, [data.files, conversationId])

  // Load once per conversation; opening the artifacts tab refreshes (files may have just changed).
  // The listing is deferred to a microtask: calling it synchronously from the effect would set
  // loading state during the commit (react-hooks/set-state-in-effect).
  useEffect(() => {
    void Promise.resolve().then(() => refreshFiles())
  }, [refreshFiles])
  useEffect(() => {
    if (dockTab === 'artifacts') void Promise.resolve().then(() => refreshFiles())
  }, [dockTab, refreshFiles])

  const setDockTab = actions.setDockTab

  // The shown thread was deleted: nothing left to show, and the toggle must not come back to it.
  useEffect(() => {
    if (hasThread) return
    if (lastActiveRef.current === 'thread') lastActiveRef.current = 'artifacts'
    if (dockTab === 'thread') setDockTab('none')
  }, [hasThread, dockTab, setDockTab])

  const openTab = useCallback(
    (tab: Exclude<DockTab, 'none'>) => {
      lastActiveRef.current = tab
      userClosedRef.current = false
      setDockTab(tab)
    },
    [setDockTab],
  )

  const toggleDock = useCallback(() => {
    if (dockTab === 'none') {
      // Restore the tab the user was last on (web ChatWorkspace `toggleDock`).
      userClosedRef.current = false
      setDockTab(lastActiveRef.current)
    } else {
      userClosedRef.current = true
      setDockTab('none')
    }
  }, [dockTab, setDockTab])

  const closeDock = useCallback(() => {
    userClosedRef.current = true
    setDockTab('none')
  }, [setDockTab])

  const openFilePreview = useCallback(
    (convId: string, relativePath: string) => {
      setFilePreview({ conversationId: convId, relativePath, name: displayName(relativePath) })
      openTab('file')
    },
    [openTab],
  )

  const notifyArtifactActivity = useCallback(
    (chunk: ChatChunk) => {
      if (chunk.type === 'turn_started') {
        // New turn: re-arm both the one-shot auto-open and the manual-close veto.
        autoOpenedRef.current = false
        userClosedRef.current = false
        return
      }
      if (dockTabRef.current === 'thread') return
      if (chunk.type === 'orchestration_plan_pending') {
        // A plan to review: show it, unless the user closed the dock during this turn.
        if (!userClosedRef.current) {
          lastActiveRef.current = 'plan'
          setDockTab('plan')
        }
        return
      }
      // Only non-plan artifacts may auto-open (plan artifacts belong to a tab we do not ship;
      // docs/piano-fase-5-dock.md "Cosa NON è in scope").
      const opens =
        (chunk.type === 'artifact_start' && String((chunk.artifact as { type?: unknown })?.type ?? '').toLowerCase() !== 'plan') ||
        (chunk.type === 'artifact_end' && String((chunk.artifact as { path?: unknown })?.path ?? '').trim() !== '')
      if (!opens || autoOpenedRef.current || userClosedRef.current) return
      autoOpenedRef.current = true
      lastActiveRef.current = 'artifacts'
      setDockTab('artifacts')
    },
    [setDockTab],
  )

  // The capability registry offers `artifacts` unconditionally; the `file` tab exists only while
  // a preview target is open and the `plan` and `thread` tabs only while the chat has a plan / a selected thread, `project` only in a project chat (docs/piano-fase-5-dock.md: availableTabs gestiti da useDockState).
  const availableTabs = useMemo<Array<Exclude<DockTab, 'none'>>>(() => {
    const tabs = getAvailableTabs()
    // Beside the artifacts tab: both list files.
    if (hasProject && !tabs.includes('project')) tabs.splice(1, 0, 'project')
    if (filePreview && !tabs.includes('file')) tabs.push('file')
    if (hasPlan && !tabs.includes('plan')) tabs.push('plan')
    if (hasThread && !tabs.includes('thread')) tabs.push('thread')
    return tabs
  }, [filePreview, hasPlan, hasThread, hasProject])

  // Memoized: ChatView's layout effect depends on this object's identity, so a fresh object per
  // render would re-run it forever (set dock -> shell re-render -> new api -> set dock ...).
  return useMemo(
    () => ({
      dockTab,
      availableTabs,
      filePreview,
      toggleDock,
      closeDock,
      openTab,
      openFilePreview,
      notifyArtifactActivity,
      sessionFiles,
      loadingFiles,
      refreshFiles,
    }),
    [
      dockTab,
      availableTabs,
      filePreview,
      toggleDock,
      closeDock,
      openTab,
      openFilePreview,
      notifyArtifactActivity,
      sessionFiles,
      loadingFiles,
      refreshFiles,
    ],
  )
}
