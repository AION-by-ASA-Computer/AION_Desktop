/**
 * Port `conversations`: the conversation index and the stored transcripts.
 *
 * Role: replaces the vendor calls `listChatUiConversations`, `fetchConversationDetails`,
 * `fetchConversationHistory`, `updateConversation*`, `deleteConversation`, `saveChatMessage`,
 * `patchMessageTimeline` and `forkConversation`. The shell (sidebar) lists/renames/deletes
 * through it and the chat view re-reads the history after each turn. Implementations: in-memory
 * (`data/adapters/store`, Phase 2) and Tauri/SQLite (Phase 6); both must honour this interface.
 * Interfaces only: no behaviour here.
 */
import type { ChatHistoryMessage, ChatMessageInput, ConversationSummary } from '@/domain/entities'
import type { TurnSegment } from '@/domain/sse/types'

/** Filters of {@link ConversationsPort.list}. */
export interface ListConversationsOptions {
  /** Only the chats of this folder; omit for the whole sidebar list. */
  folderId?: string
}

/** Result of {@link ConversationsPort.fork}. */
export interface ForkResult {
  conversation_id: string
  /** Id of the edited copy of the source message in the new branch. */
  message_id: string
  root_conversation_id: string
  fork_seq: number
}

/** Port `conversations`. */
export interface ConversationsPort {
  /** Sidebar rows, most recently updated first; empty chats are not listed. */
  list(opts?: ListConversationsOptions): Promise<ConversationSummary[]>
  /** One row, or null when the conversation is unknown. */
  get(conversationId: string): Promise<ConversationSummary | null>
  /** Change the title (sidebar "rename"). */
  rename(conversationId: string, title: string): Promise<void>
  /** Merge keys into the free-form metadata (favorite flag, chosen model, ...). */
  updateMetadata(conversationId: string, metadata: Record<string, unknown>): Promise<void>
  /** Set the agent profile of the chat. */
  setProfile(conversationId: string, profileSlug: string): Promise<void>
  /** Delete a chat with its branches; returns the ids removed (the chat first). */
  delete(conversationId: string): Promise<string[]>
  /** Messages in order; an unknown id is a brand-new chat and yields `[]`. */
  history(conversationId: string): Promise<ChatHistoryMessage[]>
  /** Insert a message or replace the one with the same id (keeps its position). */
  upsertMessage(conversationId: string, message: ChatMessageInput): Promise<void>
  /** Remove one message ("delete message"). */
  deleteMessage(conversationId: string, messageId: string): Promise<void>
  /** Replace the timeline of a stored assistant message (post-turn fix-ups). */
  patchTimeline(conversationId: string, messageId: string, timeline: TurnSegment[]): Promise<void>
  /** Create a branch from an older user message, with its content replaced by `newContent`. */
  fork(conversationId: string, sourceMessageId: string, newContent: string): Promise<ForkResult>
}
