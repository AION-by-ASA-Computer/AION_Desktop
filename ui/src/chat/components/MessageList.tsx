/**
 * The scrolling transcript: stored messages, the live turn and the stick-to-bottom behaviour.
 *
 * Role: the message-list JSX of the vendor `ChatWorkspace` (scroll container + centered column +
 * per-message wrapper with the same gap classes), fed by `buildFeed`. It owns no conversation
 * state: edit/branch/regenerate/rating are callbacks so `ChatView` stays the only place that talks
 * to the ports. The scroll container is handed to the view because side threads read the selection and
 * paint their passages on it. Used by: `ChatView`.
 */
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'

import { AssistantMessage, LiveAssistantTurn } from '@/chat/components/AssistantMessage'
import { useMarkdownLink } from '@/chat/components/ChatMarkdown'
import { UserMessage } from '@/chat/components/UserMessage'
import type { ToolsViewMode } from '@/chat/components/WebResearchViews'
import { buildFeed } from '@/chat/lib/build-feed'
import type { ChatMessage } from '@/chat/lib/chat-message'
import { useStickToBottom } from '@/chat/lib/use-stick-to-bottom'
import { getTurnMeta, type TurnRecord } from '@/chat/turn-store'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import type { MessageRating } from '@/lib/message-feedback'

type Props = {
  conversationId: string
  messages: ChatMessage[]
  turn: TurnRecord | undefined
  streaming: boolean
  toolsView: ToolsViewMode
  editingMessageId: string | null
  /** Bump to force a scroll to the bottom (after sending or loading a chat). */
  scrollKey: number
  onStartEdit: (m: ChatMessage) => void
  onCancelEdit: () => void
  onSaveEdit: (messageId: string, text: string) => void
  onNavigateBranch: (conversationId: string) => void
  onRate: (messageId: string, rating: MessageRating | null) => void
  onRegenerate: () => void
  /** Drawn above the messages, scrolling with them (origin of a side thread). */
  header?: ReactNode
  /** Number of side threads opened from a message. */
  threadCount: (messageId: string) => number
  onOpenThreads: (messageId: string) => void
  /** Receives the scroll container (null on unmount). Must be stable. */
  onContainer: (el: HTMLElement | null) => void
  /** Opens a generated file in the right dock (Phase 5; forwarded to the timelines). */
  onOpenFile: (conversationId: string, relativePath: string) => void
}

/** Scroll container + message column. */
export function MessageList({
  conversationId,
  messages,
  turn,
  streaming,
  toolsView,
  editingMessageId,
  scrollKey,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onNavigateBranch,
  onRate,
  onRegenerate,
  header,
  threadCount,
  onOpenThreads,
  onContainer,
  onOpenFile,
}: Props) {
  const t = useT()
  const renderMarkdownLink = useMarkdownLink()
  const scrollRef = useRef<HTMLDivElement>(null)
  const attachScroller = useCallback(
    (el: HTMLDivElement | null) => {
      scrollRef.current = el
      onContainer(el)
    },
    [onContainer],
  )
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollToBottom = useStickToBottom(scrollRef, contentRef)

  const feed = useMemo(() => buildFeed(messages, turn, getTurnMeta), [messages, turn])
  const visible = feed.messages.filter((m) => m.role !== 'internal')
  const lastUserId = [...visible].reverse().find((m) => m.role === 'user')?.id
  const lastMessageId = visible[visible.length - 1]?.id

  // Forced scrolls: opening a chat and sending a message always jump to the newest content.
  useEffect(() => {
    scrollToBottom(true)
  }, [scrollKey, scrollToBottom])

  return (
    <div ref={attachScroller} className="flex-1 overflow-y-auto px-3 py-4 [overflow-anchor:none] sm:px-4 sm:py-8">
      <div ref={contentRef} className="aion-chat-column mx-auto w-full max-w-3xl">
        {header}
        {visible.map((m, idx) => {
          const prev = idx > 0 ? visible[idx - 1] : null
          const afterUser = m.role === 'assistant' && prev?.role === 'user'
          // Same vertical rhythm as the web chat: tight between a question and its answer.
          const gap =
            idx === 0 ? '' : afterUser ? 'mt-0.5' : prev?.role === 'assistant' && m.role === 'user' ? 'mt-6' : 'mt-4'
          return (
            // Named group: an unnamed `group` here would also trigger every `group-hover:` of the cards
            // inside the message (file names underlined while the pointer is anywhere on the message).
            <div
              key={m.id}
              data-message-id={m.id}
              data-message-role={m.role}
              className={cn('group/message relative w-full flex flex-col transition-opacity', gap, m.archived && 'opacity-[0.88]')}
            >
              {m.archived ? (
                <p className="mb-1 px-5 text-[0.643em] font-medium uppercase tracking-wide text-muted-foreground/70">
                  {t('chat.message.archived_context')}
                </p>
              ) : null}
              {m.role === 'user' ? (
                <UserMessage
                  message={m}
                  isLast={m.id === lastUserId}
                  streaming={streaming}
                  editing={editingMessageId === m.id}
                  renderMarkdownLink={renderMarkdownLink}
                  onStartEdit={onStartEdit}
                  onCancelEdit={onCancelEdit}
                  onSaveEdit={onSaveEdit}
                  onResend={onRegenerate}
                  onNavigateBranch={onNavigateBranch}
                  onOpenAttachment={(rp) => onOpenFile(conversationId, rp)}
                />
              ) : (
                <AssistantMessage
                  message={m}
                  conversationId={conversationId}
                  toolsView={toolsView}
                  afterUser={afterUser}
                  isLast={m.id === lastMessageId}
                  streaming={streaming}
                  renderMarkdownLink={renderMarkdownLink}
                  onRate={onRate}
                  onRegenerate={onRegenerate}
                  threadCount={threadCount(m.id)}
                  onOpenThreads={onOpenThreads}
                  onOpenFile={onOpenFile}
                />
              )}
            </div>
          )
        })}
        {feed.live ? (
          <LiveAssistantTurn
            turn={feed.live}
            conversationId={conversationId}
            toolsView={toolsView}
            renderMarkdownLink={renderMarkdownLink}
            onOpenFile={onOpenFile}
          />
        ) : null}
        <div className="h-4 w-full shrink-0" aria-hidden="true" />
      </div>
    </div>
  )
}
