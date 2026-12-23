/**
 * React binding of `buildFeed` that keeps the transcript stable while a turn streams.
 *
 * Role: a running turn replaces its record at every update, but the transcript only depends on who
 * asked what, not on the text streamed so far. Building it again each time gave every stored
 * message a new identity, so the whole chat (and the dock rows derived from it) was rendered again
 * at each update, slower the longer the chat. Here `messages` changes only when the transcript does.
 * Used by: `ChatView`, `side-thread/use-side-thread-chat.ts`.
 */
import { useMemo } from 'react'

import { feedMessages, liveTurn, type Feed } from '@/chat/lib/build-feed'
import type { ChatMessage } from '@/chat/lib/chat-message'
import { getTurnMeta, type TurnRecord } from '@/chat/turn-store'

/**
 * @param stored transcript read from the conversations port
 * @param turn record of the running/just-finished turn of this chat, if any
 */
export function useFeed(stored: ChatMessage[], turn: TurnRecord | undefined): Feed {
  const { userMessageId, prompt, attachments, startedAt } = turn ?? {}
  const messages = useMemo(() => {
    const running = userMessageId !== undefined && prompt !== undefined && attachments && startedAt !== undefined
    return feedMessages(stored, running ? { userMessageId, prompt, attachments, startedAt } : undefined, getTurnMeta)
  }, [stored, userMessageId, prompt, attachments, startedAt])
  const live = liveTurn(messages, turn)
  return useMemo(() => ({ messages, live }), [messages, live])
}
