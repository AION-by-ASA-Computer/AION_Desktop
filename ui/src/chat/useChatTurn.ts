/**
 * React binding for running a chat turn: start, stop, live state and the "settled" hand-over.
 *
 * Role: thin layer over `turn-store.ts`. The store consumes the `ChatPort.runTurn` stream outside
 * React (so a turn survives the view unmounting); this hook exposes the record of the open chat,
 * generates the message ids, and fires `onSettled` exactly once per finished turn so the view can
 * re-read the stored history (the pi adapter persists both messages) and then release the record.
 * Used by: `ChatView`, `side-thread/use-side-thread-chat.ts` (the thread panel).
 */
import { useCallback, useEffect, useRef } from 'react'

import { releaseTurn, runStoredTurn, stopStoredTurn, useTurn, type TurnRecord } from '@/chat/turn-store'
import type { RunTurnInput } from '@/data/chat'
import type { ChatChunk } from '@/domain/sse/types'
import { useData } from '@/data/data-context'
import { randomUUID } from '@/lib/uuid'

/** What the view provides to start a turn; ids are generated here unless given (edit/branch). */
export type SendTurnInput = Omit<RunTurnInput, 'conversationId' | 'userMessageId' | 'assistantMessageId'> & {
  /** Reuse an id chosen elsewhere (a fork already created the edited user message). */
  userMessageId?: string
}

export type ChatTurnApi = {
  /** Record of the running (or just finished, not yet released) turn of this chat. */
  turn: TurnRecord | undefined
  /** True while the turn is running. */
  streaming: boolean
  /** Start a turn in `conversationId` (override for a freshly forked chat). `onChunk` observes
   * every emitted chunk before it is reduced (dock auto-open gate, Phase 5). */
  send: (input: SendTurnInput, conversationId?: string, onChunk?: (chunk: ChatChunk) => void) => Promise<void>
  /** Stop the running turn. */
  stop: () => Promise<void>
}

/**
 * @param conversationId the chat opened by the route
 * @param onSettled called once when a turn finished; it must re-read the history, after which the
 *   hook releases the record. Returning false (message not stored yet) still releases it.
 */
export function useChatTurn(
  conversationId: string,
  onSettled: (turn: TurnRecord) => Promise<void> | void,
): ChatTurnApi {
  const { chat } = useData()
  const turn = useTurn(conversationId)
  // Assistant ids already handed to `onSettled` (a re-render must not run it twice).
  const settledRef = useRef(new Set<string>())
  const onSettledRef = useRef(onSettled)
  // Keep the latest callback without touching the ref during render (declared before the effect
  // below so it runs first).
  useEffect(() => {
    onSettledRef.current = onSettled
  })

  useEffect(() => {
    if (!turn || turn.status !== 'done' || settledRef.current.has(turn.assistantMessageId)) return
    settledRef.current.add(turn.assistantMessageId)
    void Promise.resolve(onSettledRef.current(turn)).finally(() => {
      releaseTurn(turn.conversationId, turn.assistantMessageId)
    })
  }, [turn])

  const send = useCallback(
    async (input: SendTurnInput, targetConversationId?: string, onChunk?: (chunk: ChatChunk) => void) => {
      await runStoredTurn(
        chat,
        {
          ...input,
          conversationId: targetConversationId ?? conversationId,
          userMessageId: input.userMessageId ?? randomUUID(),
          assistantMessageId: randomUUID(),
        },
        onChunk,
      )
    },
    [chat, conversationId],
  )

  const stop = useCallback(() => stopStoredTurn(chat, conversationId), [chat, conversationId])

  return { turn, streaming: turn?.status === 'running', send, stop }
}
