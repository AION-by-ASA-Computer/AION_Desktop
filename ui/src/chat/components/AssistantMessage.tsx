/**
 * Assistant side of the transcript: a stored message and the live (streaming) turn.
 *
 * Role: markup of the vendor `ChatWorkspace` assistant branch and of its "live turn" block, built on
 * `TurnTimeline`. A stored message renders from its saved timeline; the live block renders the
 * `TurnState` of the running turn from `turn-store`, so the transition from live to stored looks
 * the same. Pruned vs the web chat: memorization notes, plan execution, post-turn
 * generated-file listing (no workspace files adapter on the desktop yet).
 * Used by: `MessageList`.
 */
import { memo } from 'react'

import { AgentWorkingShimmer } from '@/chat/components/ShimmerText'
import { GeneratedFileCard } from '@/chat/components/GeneratedFileCard'
import type { MarkdownLinkRenderer } from '@/chat/components/ChatMarkdown'
import { MessageActions } from '@/chat/components/MessageActions'
import { StatusProgressCard } from '@/chat/components/StatusProgressCard'
import { TurnTimeline } from '@/chat/components/TurnTimeline'
import type { ToolsViewMode } from '@/chat/components/WebResearchViews'
import { WebSourcesBar } from '@/chat/components/WebResearchViews'
import { sessionDownloadUrl, sessionOpenFile } from '@/chat/api-shim'
import { displaySegments, formatTextWithCitations, type ChatMessage } from '@/chat/lib/chat-message'
import type { TurnRecord } from '@/chat/turn-store'
import type { SessionFileRow } from '@/domain/entities'
import { Database } from 'lucide-react'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { extractAssistantCopyText } from '@/lib/extract-message-text'
import { formatMessageTime, formatTurnDuration } from '@/lib/format-turn-time'
import type { MessageRating } from '@/lib/message-feedback'

type StoredProps = {
  message: ChatMessage
  conversationId: string
  toolsView: ToolsViewMode
  /** The previous message is a user message (tighter spacing, like the web chat). */
  afterUser: boolean
  /** Last message of the transcript: shows the regenerate button and keeps the actions visible. */
  isLast: boolean
  streaming: boolean
  renderMarkdownLink: MarkdownLinkRenderer
  onRate: (messageId: string, rating: MessageRating | null) => void
  onRegenerate: () => void
  /** Side threads opened from this message (0 hides the chip) and how to open them. */
  threadCount: number
  onOpenThreads: (messageId: string) => void
  /** Opens a generated file in the right dock's file tab (Phase 5). */
  onOpenFile: (conversationId: string, relativePath: string) => void
  /**
   * Files of the chat. Not read here: the links of the file cards come from a resolver outside React
   * (`api-shim`), which can answer only once the files are listed, so a new list must render again.
   */
  sessionFiles?: SessionFileRow[]
}

/**
 * Content + action row of a stored assistant message. Memoised: a long chat holds hundreds of steps,
 * and none of them changes while the next answer streams.
 */
export const AssistantMessage = memo(function AssistantMessage({
  message: m,
  conversationId,
  toolsView,
  afterUser,
  isLast,
  streaming,
  renderMarkdownLink,
  onRate,
  onRegenerate,
  threadCount,
  onOpenThreads,
  onOpenFile,
}: StoredProps) {
  const t = useT()
  const hasContent = Boolean(m.reasoning || m.steps?.length || m.artifacts?.length || m.content)
  const assistantTime = m.completedAt || m.createdAt
  const formattedTime = formatMessageTime(assistantTime)
  const formattedDuration = formatTurnDuration(m.durationMs)
  return (
    <>
      <div
        className={cn(
          'w-full px-5 chat-font mr-auto max-w-[min(92%,48rem)] bg-transparent text-foreground',
          afterUser ? 'pt-0.5 pb-2' : 'py-3',
        )}
      >
        {hasContent ? (
          <div className={cn(afterUser ? 'mb-2' : 'mb-3')}>
            <TurnTimeline
              segments={displaySegments(m)}
              toolsView={toolsView}
              conversationId={conversationId}
              renderMarkdownLink={renderMarkdownLink}
              formatTextWithCitations={formatTextWithCitations}
              messageId={m.id}
              onOpenFile={onOpenFile}
              documentPreviews={m.documentPreviews}
            />
          </div>
        ) : null}
        {m.webSources && m.webSources.length > 0 ? <WebSourcesBar cards={m.webSources} messageId={m.id} /> : null}
        {m.reasoningUnavailable ? (
          <p className="mt-2 border-t border-border pt-2 text-[0.786em] leading-snug text-muted-foreground">
            {t('chat.edit.no_reasoning', { level: 'min' })}
          </p>
        ) : null}
        {m.generatedFiles && m.generatedFiles.length > 0 ? (
          <div className="mt-3.5 mb-2 w-full max-w-xl space-y-2">
            {m.generatedFiles.map((f) => (
              <GeneratedFileCard
                key={f.rp}
                filename={f.label}
                downloadUrl={sessionDownloadUrl(conversationId, f.rp)}
                onOpen={() => onOpenFile(conversationId, f.rp)}
                onOpenExternal={sessionOpenFile(conversationId, f.rp) ?? undefined}
              />
            ))}
          </div>
        ) : null}
      </div>

      {!streaming ? (
        <div className="mt-0.5 flex flex-col items-start justify-start pl-1 w-full">
          <div
            className={cn(
              'flex items-center gap-2.5 w-full max-w-[min(92%,48rem)] pr-2 transition-opacity duration-150',
              isLast
                ? 'opacity-100'
                : 'opacity-100 lg:opacity-0 lg:group-hover/message:opacity-100 lg:group-focus-within/message:opacity-100 focus-within:opacity-100',
            )}
          >
            {formattedTime ? (
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground/60 select-none">
                <span className="tabular-nums">{formattedTime}</span>
                {formattedDuration ? (
                  <>
                    <span className="opacity-40">·</span>
                    <span className="font-mono text-[10.5px] opacity-75">{formattedDuration}</span>
                  </>
                ) : null}
              </div>
            ) : null}
            <MessageActions
              messageId={m.id}
              copyText={extractAssistantCopyText(m)}
              rating={m.rating ?? null}
              onRate={onRate}
              onRegenerate={onRegenerate}
              showRegenerate={isLast}
              threadCount={threadCount}
              onOpenThreads={() => onOpenThreads(m.id)}
              pinned
            />
          </div>
        </div>
      ) : null}
    </>
  )
})

type LiveProps = {
  turn: TurnRecord
  conversationId: string
  toolsView: ToolsViewMode
  renderMarkdownLink: MarkdownLinkRenderer
  /** Opens a generated file in the right dock's file tab (Phase 5). */
  onOpenFile: (conversationId: string, relativePath: string) => void
}

/** The turn that is running (or just finished and not yet re-read from the store). */
export function LiveAssistantTurn({ turn, conversationId, toolsView, renderMarkdownLink, onOpenFile }: LiveProps) {
  const t = useT()
  const running = turn.status === 'running'
  const { state } = turn
  // Nothing streamed yet: show the "working" shimmer like the web chat does.
  const showWorking = running && state.segments.length === 0
  return (
    <div className="mr-auto mt-0.5 w-full max-w-4xl min-h-[3.5rem] bg-transparent px-5 pt-0 pb-3 chat-font text-foreground">
      {running && state.contextCompacting ? (
        <StatusProgressCard
          className="mb-3"
          icon={Database}
          title={t('chat.agent_status.compacting')}
          subtitle={t('chat.agent_status.compacting_desc')}
        />
      ) : showWorking ? (
        <AgentWorkingShimmer label={t('chat.agent_status.thinking')} />
      ) : null}
      <TurnTimeline
        key={turn.epoch}
        segments={state.segments}
        toolsView={toolsView}
        streaming={running}
        conversationId={conversationId}
        renderMarkdownLink={renderMarkdownLink}
        formatTextWithCitations={formatTextWithCitations}
        messageId={turn.assistantMessageId}
        onOpenFile={onOpenFile}
      />
      {state.webSourceCards.length > 0 ? (
        <WebSourcesBar cards={state.webSourceCards} messageId={turn.assistantMessageId} />
      ) : null}
      {turn.failure ? (
        <p role="alert" className="mt-2 flex items-center gap-2 text-sm text-destructive">
          {turn.failure}
        </p>
      ) : null}
    </div>
  )
}
