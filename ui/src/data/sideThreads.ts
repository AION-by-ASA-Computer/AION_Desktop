/**
 * Port `sideThreads`: side threads opened from a passage of an assistant message.
 *
 * Role: replaces the vendor `listSideThreads` / `createSideThread`. A side thread is a child
 * conversation (`parent_conversation_id`): once created it is read through the `conversations` port
 * and answers through the `chat` port like any other chat; only its creation and its list are here.
 * Implemented by `adapters/shell/side-threads.ts` (SQLite) and `adapters/store/memory.ts`.
 * Used by: `chat/side-thread/*` and the sidebar. Interfaces only: no behaviour here.
 */
import type { SideThreadAnchor, SideThreadSummary } from '@/domain/entities'

/** Port `sideThreads`. */
export interface SideThreadsPort {
  /** Side threads opened from a chat (all its messages), oldest first. */
  list(conversationId: string): Promise<SideThreadSummary[]>
  /**
   * Create an empty thread anchored to a quote of an assistant message. It inherits agent, project
   * and settings of the chat. The first question is sent afterwards, as a normal turn.
   *
   * @returns the new thread, or the existing one of the same message and quote (`created: false`)
   * @throws when the quote is empty, the message does not exist, or the chat is itself a thread
   */
  create(input: { conversationId: string; parentMessageId: string; anchor: SideThreadAnchor }): Promise<SideThreadSummary>
}
