/**
 * DockShell — the right dock's frame: tab bar + active panel (Phase 5, Traccia A / T1+T4).
 *
 * Role: fills the shell dock slot that `ChatView` registers. The tab bar renders whatever
 * `useDockState.availableTabs` offers (capability registry, `dock/capabilities.ts`), with the same
 * visual language as `ChatHeader` (ghost icon buttons, active = accent color); the close button
 * drives `closeDock` (which blocks the auto-open until the next turn). Contains NO data logic:
 * panels receive everything through props.
 *
 * Panels: `artifacts` → `ArtifactsPanel` (session files + artifact rows); `file` → `FilePreview`,
 * loaded with `React.lazy` so pdf.js stays out of the main bundle (docs/piano-fase-5-dock.md);
 * `browser` → `BrowserPanel` (agent screen, docs/piano-browser-integrato.md), also lazy;
 * `thread` → `SideThreadPanel`, built by ChatView because it depends on the transcript;
 * `plan` → `PlanDockPanel` (Plan Mode, shown only while the chat has a plan; its actions come from ChatView).
 * Used by: `chat/ChatView.tsx` via `setDock`.
 */
import { Suspense, lazy, type ReactNode } from 'react'
import { FileText, Globe, ListChecks, MessageSquareQuote, Paperclip, X } from 'lucide-react'

import { ArtifactsPanel } from '@/dock/ArtifactsPanel'
import type { DockArtifactItem } from '@/dock/ArtifactsPanel'
import { PlanDockPanel, type PlanPanelActions } from '@/dock/PlanDockPanel'
import type { PlanExecutionState } from '@/domain/sse/types'
import { dockTabLabelKey } from '@/dock/capabilities'
import type { DockStateApi } from '@/dock/useDockState'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

// pdf.js must not enter the main chunk: only pulled in when the file tab is opened.
const FilePreview = lazy(() => import('@/dock/FilePreview').then((m) => ({ default: m.FilePreview })))
// The agent screen is only loaded when its tab is opened.
const BrowserPanel = lazy(() => import('@/dock/browser/BrowserPanel').then((m) => ({ default: m.BrowserPanel })))

/** Tab icons (ids come from the capability registry; unknown ids never happen). */
const TAB_ICONS: Record<string, typeof Paperclip> = {
  artifacts: Paperclip,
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
  /** Conversation the panel shows files for. */
  conversationId: string
  /** Plan Mode: the chat's plan (null = none) and what the panel can do with it. */
  plan?: { state: PlanExecutionState | null; busy: boolean; actions: PlanPanelActions }
  /** Side thread panel (null = no thread selected). */
  threadPanel?: ReactNode
}

/** The dock body rendered inside the shell's resizable column. */
export function DockShell({ state, artifacts, conversationId, plan, threadPanel }: Props) {
  const t = useT()
  const { dockTab, availableTabs } = state

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-card/40" data-testid="dock-shell">
      {/* Tab bar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 py-1.5">
        {availableTabs.map((tab) => {
          const Icon = TAB_ICONS[tab] ?? Paperclip
          const active = dockTab === tab
          return (
            <button
              key={tab}
              type="button"
              onClick={() => state.openTab(tab)}
              aria-pressed={active}
              title={t(dockTabLabelKey(tab))}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors',
                active
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <Icon size={13} />
              {t(dockTabLabelKey(tab))}
            </button>
          )
        })}
        <div className="ml-auto">
          <button
            type="button"
            onClick={state.closeDock}
            aria-label={t('dock.close')}
            title={t('dock.close')}
            className="flex items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Active panel */}
      {/* The browser and the thread scroll (or fit) on their own. */}
      <div
        className={cn('min-h-0 flex-1', dockTab === 'browser' || dockTab === 'thread' ? 'overflow-hidden' : 'overflow-y-auto')}
      >
        {dockTab === 'artifacts' ? (
          <ArtifactsPanel
            items={artifacts}
            sessionFiles={state.sessionFiles}
            loadingFiles={state.loadingFiles}
            onRefreshFiles={() => void state.refreshFiles()}
            conversationId={conversationId}
            onOpenFile={state.openFilePreview}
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
        {dockTab === 'browser' ? (
          <Suspense fallback={null}>
            <BrowserPanel key={conversationId} conversationId={conversationId} />
          </Suspense>
        ) : null}
        {dockTab === 'plan' && plan?.state ? (
          <PlanDockPanel state={plan.state} busy={plan.busy} {...plan.actions} />
        ) : null}
        {dockTab === 'thread' ? threadPanel : null}
        {dockTab === 'none' ? (
          <p className="p-6 text-center text-xs text-muted-foreground">{t('dock.none_hint')}</p>
        ) : null}
      </div>
    </div>
  )
}
