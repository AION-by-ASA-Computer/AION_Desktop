/**
 * Loads a conversation (row + stored transcript) through the `conversations` port.
 *
 * Role: the desktop counterpart of the vendor's "load history" effects in `ChatWorkspace`. It owns
 * the stored messages the view renders, guards against out-of-order loads (opening chat B while
 * chat A is still loading must never show A's messages) and exposes `reload`, which the view calls
 * after a turn settles. The pi adapter writes the assistant message without awaiting the store, so
 * `reload({ expectMessageId })` retries a few times until that message shows up.
 * Used by: `ChatView`, `side-thread/use-side-thread-chat.ts` (the thread panel).
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { historyMessageFromApi, type ChatMessage } from '@/chat/lib/chat-message'
import { mergeChatHistory } from '@/chat/lib/merge-chat-history'
import { useData } from '@/data/data-context'
import type { ConversationSummary } from '@/domain/entities'
import { loadMessageRatings } from '@/lib/message-feedback'

/** How many times (and how far apart) `reload` re-reads while waiting for a message to be stored. */
const RELOAD_ATTEMPTS = 6
const RELOAD_DELAY_MS = 150

export type ConversationState = {
  /** The conversation row; null while loading or for a brand-new chat that has no row yet. */
  conversation: ConversationSummary | null
  messages: ChatMessage[]
  /** True until the first load finished (the empty state must not flash while loading). */
  loading: boolean
  error: string | null
  /**
   * Re-read the transcript.
   *
   * @param opts.expectMessageId keep re-reading (a few times) until this message is stored
   * @returns true when the expected message (if any) was found
   */
  reload: (opts?: { expectMessageId?: string }) => Promise<boolean>
  /** Optimistic edit of the local list (e.g. truncate before a fork or regenerate). */
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>
}

/** Sleep helper for the retry loop. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Load and keep the stored transcript of `conversationId`.
 *
 * @param conversationId the chat opened by the route or the thread open in the dock; null for a thread
 *   that is still a draft: there is nothing to load. The caller must remount (React `key`) when it
 *   changes.
 */
export function useConversation(conversationId: string | null): ConversationState {
  const { conversations } = useData()
  const [conversation, setConversation] = useState<ConversationSummary | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(conversationId !== null)
  const [error, setError] = useState<string | null>(null)
  // Incremented per load: only the latest load may write state.
  const epochRef = useRef(0)
  const idRef = useRef(conversationId)
  // Updated in an effect (not during render); declared before the load effect so it runs first.
  useEffect(() => {
    idRef.current = conversationId
  }, [conversationId])

  /** One read of row + history; returns the mapped messages, or null when superseded. */
  const loadOnce = useCallback(
    async (id: string): Promise<ChatMessage[] | null> => {
      const epoch = ++epochRef.current
      try {
        const [row, history] = await Promise.all([conversations.get(id), conversations.history(id)])
        if (epoch !== epochRef.current || idRef.current !== id) return null
        const ratings = loadMessageRatings()
        const mapped = history.map((m) => historyMessageFromApi(m, ratings))
        setConversation(row)
        // Merge (not replace) so a richer local copy of a message is not downgraded by a stale read.
        setMessages((prev) => mergeChatHistory(prev, mapped, id))
        setError(null)
        return mapped
      } catch (err) {
        if (epoch === epochRef.current && idRef.current === id) {
          setError(err instanceof Error ? err.message : String(err))
        }
        return null
      }
    },
    [conversations],
  )

  // Initial load. The view is remounted per chat (`key={id}` in `App`), so the state above always
  // starts from its empty/loading defaults and needs no reset here (the thread panel does the same).
  useEffect(() => {
    if (conversationId === null) return
    let cancelled = false
    // The state writes happen after the awaited port calls (never synchronously in the effect body).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadOnce(conversationId).then(() => {
      if (cancelled) return
      setLoading(false)
    })
    return () => {
      cancelled = true
      // Invalidate in-flight loads of this chat.
      epochRef.current += 1
    }
  }, [conversationId, loadOnce])

  const reload = useCallback(
    async (opts?: { expectMessageId?: string }): Promise<boolean> => {
      const id = idRef.current
      if (id === null) return false
      const expect = opts?.expectMessageId
      for (let attempt = 0; attempt < (expect ? RELOAD_ATTEMPTS : 1); attempt += 1) {
        const mapped = await loadOnce(id)
        if (mapped === null) return false
        if (!expect || mapped.some((m) => m.id === expect)) return true
        await sleep(RELOAD_DELAY_MS)
      }
      return false
    },
    [loadOnce],
  )

  return { conversation, messages, loading, error, reload, setMessages }
}
