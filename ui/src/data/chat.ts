/**
 * Port `chat`: run a chat turn, stop it, answer an approval card.
 *
 * Role: the contract between the chat view (`useChatTurn`, Phase 4) and whatever executes turns.
 * It replaces the vendor's `postChatStream` + SSE parsing + `chatStop` + `answerElicitation`:
 * a turn is an `AsyncIterable<ChatChunk>` that feeds `reduceChunk` directly, with no HTTP and no
 * SSE serialization in between. The implementation lives in `data/adapters/pi/chat.ts`.
 * Interfaces only: no behaviour here.
 */
import type { ChatChunk } from '@/domain/sse/types'
import type { AttachmentRef, ThinkingLevel } from '@/domain/entities'

/** Everything needed to start one turn. */
export interface RunTurnInput {
  conversationId: string
  /** The user's prompt text. */
  prompt: string
  /** Ids chosen by the UI so its optimistic messages match the stored ones (generated if omitted). */
  userMessageId?: string
  assistantMessageId?: string
  /** Files attached to this turn (stored on the user message and shown as chips). */
  attachments?: AttachmentRef[]
  /**
   * Image bytes sent to the model with the prompt (pi's `images`, base64 without the data-URL
   * prefix). pi accepts nothing but images inline; the other attachments (text/code) are already
   * stored in the chat folder and the adapter cites their paths in the prompt for pi's `read`.
   * `images[i]` pairs with `attachments[i]` for the leading image entries (images come first).
   */
  images?: { data: string; mimeType: string }[]
  /** Model slug (`provider/modelId`); omitted or `"__default__"` keeps the runtime's current model. */
  model?: string
  /** Reasoning level for this turn; omitted keeps the runtime's current level. */
  thinking?: ThinkingLevel
}

/** What a user answered on an approval card. */
export type ElicitationAnswer = { action: 'accept'; choice: string } | { action: 'decline' }

/** Port `chat`. */
export interface ChatPort {
  /**
   * Run a turn. The returned stream starts with `turn_started`, ends with `final`, and finishes
   * when the turn is over. Breaking out of the `for await` loop (or calling `return()`) stops the
   * turn, like the stop button; the partial answer is still stored when the runtime settles.
   * Only one turn runs at a time: a second call yields an `error` chunk and `final`.
   *
   * @param signal aborting it is equivalent to leaving the loop early
   */
  runTurn(input: RunTurnInput, signal?: AbortSignal): AsyncIterable<ChatChunk>
  /** Stop the running turn (no-op when idle). */
  stop(): Promise<void>
  /**
   * Answer an approval card of the running turn.
   *
   * @throws when the runtime can no longer accept the answer (the card expired)
   */
  answerElicitation(conversationId: string, elicitationId: string, answer: ElicitationAnswer): Promise<void>
  /** True while a turn runs on `conversationId`. */
  isStreaming(conversationId: string): boolean
  /** Ids of the conversations with a running turn (empty when idle). */
  activeConversationIds(): string[]
}
