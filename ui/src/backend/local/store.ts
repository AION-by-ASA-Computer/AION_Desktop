/**
 * In-memory conversation store of the local backend.
 *
 * Role: chat-ui (`ChatWorkspace`, `ThreadSidebar`) treats the server as the source of truth for
 * the transcript: after every turn it re-reads the history and merges it into its own state, and
 * the sidebar lists conversations from the server. The desktop has no server, so this store plays
 * that part for the routes in `routes.ts`. The stream handler (`chatStream.ts`) writes the user
 * and assistant messages here; the history and conversation-list routes read them back.
 *
 * Phase 0 limitation: the store lives in memory only (lost on reload) and pi holds a single
 * session. Phase 1 replaces it with the persisted conversation index backed by pi session files
 * (see docs/architettura.md); the exported function signatures are meant to stay the same.
 */
import type { ChatHistoryMessage, ConversationSummary } from '@chat-ui-original/lib/api/aion'

/** Profile slug reported for every local conversation (the desktop has a single "agent"). */
export const LOCAL_PROFILE_SLUG = 'aion_std'

/** Max title length derived from the first user message, mirroring a sidebar-friendly width. */
const TITLE_MAX_CHARS = 60

interface StoredConversation {
  id: string
  title: string | null
  createdAt: string
  updatedAt: string
  messages: ChatHistoryMessage[]
}

const conversations = new Map<string, StoredConversation>()

/** ISO timestamp used for `created_at` / `updated_at` fields. */
const now = () => new Date().toISOString()

/** Get a conversation, creating an empty one on first use (chat-ui picks the ids itself). */
function ensure(id: string): StoredConversation {
  let conv = conversations.get(id)
  if (!conv) {
    conv = { id, title: null, createdAt: now(), updatedAt: now(), messages: [] }
    conversations.set(id, conv)
  }
  return conv
}

/**
 * Insert a message, or replace the one with the same id (the stream handler stores the final
 * assistant message and chat-ui may save an interrupted partial under the same id afterwards).
 *
 * Side effects: sets the conversation title from the first user message and bumps `updated_at`.
 *
 * @param conversationId conversation to write to (created if missing)
 * @param message message without `seq`/`created_at`; those are assigned here
 */
export function upsertMessage(
  conversationId: string,
  message: Omit<ChatHistoryMessage, 'seq' | 'created_at'> & { created_at?: string },
): void {
  const conv = ensure(conversationId)
  const existing = conv.messages.findIndex((m) => m.id === message.id)
  if (existing >= 0) {
    // Keep the original position and timestamp: only the content changes.
    const prev = conv.messages[existing]
    conv.messages[existing] = { ...prev, ...message, seq: prev.seq, created_at: prev.created_at }
  } else {
    conv.messages.push({ ...message, seq: conv.messages.length + 1, created_at: message.created_at ?? now() })
  }
  if (!conv.title && message.role === 'user' && message.content.trim()) {
    conv.title = message.content.trim().replace(/\s+/g, ' ').slice(0, TITLE_MAX_CHARS)
  }
  conv.updatedAt = now()
}

/** Messages of a conversation in order (empty for an unknown id, like a brand-new chat). */
export function listMessages(conversationId: string): ChatHistoryMessage[] {
  return conversations.get(conversationId)?.messages ?? []
}

/** True when the conversation has been written to at least once. */
export function hasConversation(conversationId: string): boolean {
  return conversations.has(conversationId)
}

/** Sidebar rows, most recently updated first. Conversations with no messages are not listed. */
export function listConversations(): ConversationSummary[] {
  return [...conversations.values()]
    .filter((c) => c.messages.length > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((c) => summaryOf(c))
}

/** Summary row of one conversation, or null when unknown. */
export function getConversationSummary(conversationId: string): ConversationSummary | null {
  const conv = conversations.get(conversationId)
  return conv ? summaryOf(conv) : null
}

/** Rename a conversation (sidebar "rename"). */
export function renameConversation(conversationId: string, title: string): void {
  const conv = conversations.get(conversationId)
  if (conv) conv.title = title
}

/** Remove a conversation (sidebar "delete"). */
export function deleteConversation(conversationId: string): void {
  conversations.delete(conversationId)
}

/** Remove one message (chat-ui "delete message"). */
export function deleteMessage(conversationId: string, messageId: string): void {
  const conv = conversations.get(conversationId)
  if (conv) conv.messages = conv.messages.filter((m) => m.id !== messageId)
}

/** Drop everything; used by tests. */
export function resetStore(): void {
  conversations.clear()
}

function summaryOf(c: StoredConversation): ConversationSummary {
  return {
    id: c.id,
    profile_slug: LOCAL_PROFILE_SLUG,
    title: c.title,
    message_count: c.messages.length,
    updated_at: c.updatedAt,
    created_at: c.createdAt,
  }
}
