/**
 * Combines the stored transcript with the turn tracked by `turn-store` into what the list renders.
 *
 * Role: while a turn runs, the user message is not stored yet on the first frames and the assistant
 * message is only a live `TurnState`; after the turn settles the stored messages arrive but the
 * record stays until the view has re-read them. This pure function makes both phases render the
 * same way without duplicates: a stored message always wins over its live twin, and facts that only
 * the live turn knows (duration, "reasoning unavailable") are copied onto the stored assistant
 * message. Used by: `use-feed.ts`, its React binding (and unit-tested on its own).
 */
import type { ChatMessage } from '@/chat/lib/chat-message'
import type { TurnMeta, TurnRecord } from '@/chat/turn-store'

export type Feed = {
  /** Stored messages (+ the optimistic user message of the running turn when not stored yet). */
  messages: ChatMessage[]
  /** The turn to render as the live assistant block, or undefined when it is already stored. */
  live: TurnRecord | undefined
}

/** What the transcript needs to know of a turn: none of it changes while the answer streams. */
export type TurnQuestion = Pick<TurnRecord, 'userMessageId' | 'prompt' | 'attachments' | 'startedAt'>

/**
 * The messages to render above the live turn.
 *
 * @param stored transcript read from the conversations port
 * @param turn question of the running/just-finished turn of this chat, if any
 * @param metaFor lookup of `TurnMeta` by assistant message id
 */
export function feedMessages(
  stored: ChatMessage[],
  turn: TurnQuestion | undefined,
  metaFor: (assistantMessageId: string) => TurnMeta | undefined,
): ChatMessage[] {
  // Decorate stored assistant messages with the facts only the live turn knew.
  const messages = stored.map((m) => {
    if (m.role !== 'assistant') return m
    const meta = metaFor(m.id)
    return meta
      ? { ...m, durationMs: m.durationMs ?? meta.durationMs, reasoningUnavailable: meta.reasoningUnavailable }
      : m
  })
  if (!turn) return messages

  // The user bubble must show from the first frame, before the store has the message.
  if (!messages.some((m) => m.id === turn.userMessageId)) {
    messages.push({
      id: turn.userMessageId,
      role: 'user',
      content: turn.prompt,
      attachments: turn.attachments,
      createdAt: new Date(turn.startedAt).toISOString(),
    })
  }
  return messages
}

/** The turn to render as the live block: none once its answer is part of `messages`. */
export function liveTurn(messages: ChatMessage[], turn: TurnRecord | undefined): TurnRecord | undefined {
  return turn && messages.some((m) => m.id === turn.assistantMessageId) ? undefined : turn
}

/** Both halves of the feed in one call; same parameters as `feedMessages`, with the whole record. */
export function buildFeed(
  stored: ChatMessage[],
  turn: TurnRecord | undefined,
  metaFor: (assistantMessageId: string) => TurnMeta | undefined,
): Feed {
  const messages = feedMessages(stored, turn, metaFor)
  return { messages, live: liveTurn(messages, turn) }
}
