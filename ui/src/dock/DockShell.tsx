/**
 * DockShell — the right dock's frame: tab bar + active panel (Phase 5, Traccia A / T1+T4).
 *
 * Role: fills the shell dock slot that `ChatView` registers. The tab bar renders whatever
 * `useDockState.availableTabs` offers (capability registry, `dock/capabilities.ts`), drawn by the
 * `SidePanel` frame shared with the project page; the close button drives `closeDock` (which blocks the auto-open until the next turn). Contains NO data logic:
 * panels receive everything through props.
 * The browser has a bar of its own, with the switch between the panels and the close button in it, so the page
 * gets the height of one more row: it is shown without the `SidePanel` frame.
 *
 * Panels: `artifacts` → `ArtifactsPanel` (session files + artifact rows); `project` → `ProjectFilesPanel`
 * (project folder, project chats only); `file` → `FilePreview`,
 * loaded with `React.lazy` so pdf.js stays out of the main bundle (docs/piano-fase-5-dock.md);
 * `browser` → `BrowserPanel` (agent screen, docs/piano-browser-integrato.md), also lazy;
 * `thread` → `SideThreadPanel`, built by ChatView because it depends on the transcript;
 * `plan` → `PlanDockPanel` (Plan Mode, shown only while the chat has a plan; its actions come from ChatView).
 * Used by: `chat/ChatView.tsx` via `setDock`.
 */
import { Suspense, lazy, type ReactNode } from 'react'
import { FileText, FolderKanban, Globe, ListChecks, MessageSquareQuote, Paperclip, type LucideIcon } from 'lucide-react'

import { SidePanel } from '@/components/panel/SidePanel'
import { ArtifactsPanel } from '@/dock/ArtifactsPanel'
import type { DockArtifactItem } from '@/dock/ArtifactsPanel'
import { ProjectFilesPanel } from '@/dock/ProjectFilesPanel'
import { PlanDockPanel, type PlanPanelActions } from '@/dock/PlanDockPanel'
import type { PlanExecutionState } from '@/domain/sse/types'
import { dockTabLabelKey } from '@/dock/capabilities'
import type { DockNav } from '@/dock/browser/BrowserBar'
import type { DockStateApi } from '@/dock/useDockState'
import { useT } from '@/i18n/use-t'
import type { SessionFileRow } from '@/domain/entities'
import type { DockTab } from '@/lib/layout/dock-tab'

// pdf.js must not enter the main chunk: only pulled in when the file tab is opened.
const FilePreview = lazy(() => import('@/dock/FilePreview').then((m) => ({ default: m.FilePreview })))
// The agent screen is only loaded when its tab is opened.
const BrowserPanel = lazy(() => import('@/dock/browser/BrowserPanel').then((m) => ({ default: m.BrowserPanel })))

/** Tab icons. */
const TAB_ICONS: Record<Exclude<DockTab, 'none'>, LucideIcon> = {
  artifacts: Paperclip,
  // Same icon as the project badge of the chat header and the sidebar.
  project: FolderKanban,
  file: FileText,
  browser: Globe,
  plan: ListChecks,
  thread: MessageSquareQuote,
}

type Props = {
  /** The chat's dock state machine (single source of truth). */
  state: DockStateApi
  /** Artifact rows for the artifacts panel, derived from the feed by `ChatView`. */
  artifacts: DockArtifactItem[]
  /** Files of the artifacts panel: all the listed ones or, in a project chat, those of this chat (`filesOfChat`). */
  chatFiles: SessionFileRow[]
  /** Project of the chat: its files get their own tab. */
  projectSlug?: string | null
  /** Conversation the panel shows files for. */
  conversationId: string
  /** Plan Mode: the chat's plan (null = none) and what the panel can do with it. */
  plan?: { state: PlanExecutionState | null; busy: boolean; actions: PlanPanelActions }
  /** Side thread panel (null = no thread selected). */
  threadPanel?: ReactNode
}

/** The dock body rendered inside the shell's resizable column. */
export function DockShell({ state, artifacts, chatFiles, projectSlug, conversationId, plan, threadPanel }: Props) {
  const t = useT()
  const { dockTab, availableTabs } = state

  /** What the browser bar needs of the dock, in place of the tab bar. */
  const nav: DockNav = {
    panels: availableTabs.map((tab) => ({ id: tab, label: t(dockTabLabelKey(tab)), icon: TAB_ICONS[tab] })),
    current: dockTab,
    onOpen: (id) => state.openTab(id as Parameters<typeof state.openTab>[0]),
    onClose: state.closeDock,
  }

  // No `SidePanel` around the browser: its bar already has the panels and the close button (`nav`).
  if (dockTab === 'browser') {
    return (
      <div className="h-full min-h-0 w-full overflow-hidden bg-card/40" data-testid="dock-shell">
        <Suspense fallback={null}>
          <BrowserPanel key={conversationId} conversationId={conversationId} dock={nav} />
        </Suspense>
      </div>
    )
  }

  return (
    <div className="h-full min-h-0 w-full bg-card/40" data-testid="dock-shell">
      <SidePanel
        label={t('dock.tabs_label')}
        tabs={availableTabs.map((id) => ({ id, label: t(dockTabLabelKey(id)), icon: TAB_ICONS[id] }))}
        active={dockTab}
        onSelect={state.openTab}
        onClose={state.closeDock}
        closeLabel={t('dock.close')}
        // The thread scrolls on its own.
        scroll={dockTab !== 'thread'}
      >
        {dockTab === 'artifacts' ? (
          <ArtifactsPanel
            items={artifacts}
            sessionFiles={chatFiles}
            loadingFiles={state.loadingFiles}
            onRefreshFiles={() => void state.refreshFiles()}
            conversationId={conversationId}
            onOpenFile={state.openFilePreview}
          />
        ) : null}
        {dockTab === 'project' && projectSlug ? (
          <ProjectFilesPanel
            slug={projectSlug}
            // The shell serves the project folder of the chat under `workspace/`.
            onOpenFile={(path) => state.openFilePreview(conversationId, `workspace/${path}`)}
            refreshKey={state.sessionFiles}
          />
        ) : null}
        {dockTab === 'file' && state.filePreview ? (
          <Suspense
            fallback={<p className="p-6 text-center text-xs text-muted-foreground animate-pulse">{t('khub_file.loading')}</p>}
          >
            <FilePreview
              conversationId={state.filePreview.conversationId}
              relativePath={state.filePreview.relativePath}
              name={state.filePreview.name}
            />
          </Suspense>
        ) : null}
        {dockTab === 'plan' && plan?.state ? (
          <PlanDockPanel state={plan.state} busy={plan.busy} {...plan.actions} />
        ) : null}
        {dockTab === 'thread' ? threadPanel : null}
        {dockTab === 'none' ? (
          <p className="p-6 text-center text-xs text-muted-foreground">{t('dock.none_hint')}</p>
        ) : null}
      </SidePanel>
    </div>
  )
}
