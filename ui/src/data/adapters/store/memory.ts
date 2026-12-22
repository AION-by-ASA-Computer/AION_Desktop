/**
 * In-memory implementation of the `conversations`, `folders` and `sideThreads` ports.
 *
 * Role: fallback implementation used when the app does NOT run inside the Tauri shell (browser
 * preview with `vite`, and the vitest suites); in the shell the SQLite-backed `adapters/shell/*`
 * adapters are used instead (composition root: `data/index.ts`). Both implementations honour the
 * same port interfaces (`data/conversations.ts`, `data/folders.ts`, `data/sideThreads.ts`) so the UI never notices which
 * one it got, and this one doubles as the executable reference of the rules the Rust store must
 * follow. The pi chat adapter writes the user and assistant messages here when a turn runs.
 *
 * Limitation: everything is lost on reload (nothing is persisted). Side threads follow
 * `store/side_threads.rs`. Behaviour of folders and branches follows the AION server (`src/api/chat_folders.py`, `docs/clients/chat-folders.md`).
 * Started from `ui/legacy/backend/local/store.ts`.
 *
 * Used by: the composition root outside Tauri, the pi chat adapter and the tests.
 */
import type { ChatFolder, ChatHistoryMessage, ChatMessageInput, ConversationSummary, SideThreadAnchor, SideThreadSummary } from '@/domain/entities'
import type { TurnSegment } from '@/domain/sse/types'
import type { ConversationsPort, ForkResult } from '@/data/conversations'
import { FolderError, type FoldersPort } from '@/data/folders'
import type { SideThreadsPort } from '@/data/sideThreads'
import { LOCAL_PROFILE_SLUG } from './profiles'

/** Max title length derived from the first user message, mirroring a sidebar-friendly width. */
const TITLE_MAX_CHARS = 60

/** Max folder name length and folder count: the limits the AION server enforces. */
const FOLDER_NAME_MAX = 128
const MAX_FOLDERS = 200

/** Limits of a side thread, in characters (the ones of `store/side_threads.rs`). */
const QUOTE_MAX = 2000
const AFFIX_MAX = 64
const THREAD_TITLE_MAX = 80

/** Chat settings a side thread starts from (permissions live in their own adapter here). */
const INHERITED_KEYS = ['agent_mode', 'plan_mode', 'thinking_enabled', 'reasoning_effort', 'llm_provider_name']

/** Internal record of one conversation (a superset of the summary the ports expose). */
interface StoredConversation {
  id: string
  title: string | null
  profileSlug: string
  metadata: Record<string, unknown>
  folderId: string | null
  createdAt: string
  updatedAt: string
  messages: ChatHistoryMessage[]
  /** Branch bookkeeping: the chat it was forked from and the message position it diverges at. */
  forkedFromId: string | null
  rootId: string | null
  forkSeq: number | null
  /** Side threads only: the chat, message and passage the thread was opened from. */
  thread: { parentId: string; messageId: string; anchor: SideThreadAnchor } | null
}

/** The ports, backed by the same state. */
export interface MemoryStore {
  conversations: ConversationsPort
  folders: FoldersPort
  sideThreads: SideThreadsPort
  /** Drop everything (tests, "reset app data"). */
  reset(): void
}

/** ISO timestamp for `created_at` / `updated_at` fields. */
const now = () => new Date().toISOString()

/**
 * Create an empty in-memory store.
 *
 * @param newId id generator (injectable so tests get stable ids); defaults to `crypto.randomUUID`
 */
export function createMemoryStore(newId: () => string = () => crypto.randomUUID()): MemoryStore {
  const conversations = new Map<string, StoredConversation>()
  let folders: ChatFolder[] = []

  /** Get a conversation, creating an empty one on first use (the UI chooses ids itself). */
  function ensure(id: string): StoredConversation {
    let conv = conversations.get(id)
    if (!conv) {
      conv = {
        id,
        title: null,
        profileSlug: LOCAL_PROFILE_SLUG,
        metadata: {},
        folderId: null,
        createdAt: now(),
        updatedAt: now(),
        messages: [],
        forkedFromId: null,
        rootId: null,
        forkSeq: null,
        thread: null,
      }
      conversations.set(id, conv)
    }
    return conv
  }

  /** Is this chat a branch (it appears nested under its parent, never in a folder count). */
  const isBranch = (c: StoredConversation) => c.forkedFromId !== null

  /** Threads opened from a chat, oldest first (a Map keeps the insertion order). */
  const threadsOf = (parentId: string) => [...conversations.values()].filter((c) => c.thread?.parentId === parentId)

  /** Row of a side thread, as the `sideThreads` port exposes it. */
  function threadSummaryOf(c: StoredConversation, thread: NonNullable<StoredConversation['thread']>): SideThreadSummary {
    return structuredClone({
      id: c.id,
      title: c.title,
      parent_conversation_id: thread.parentId,
      parent_message_id: thread.messageId,
      anchor: thread.anchor,
      message_count: c.messages.length,
      profile_slug: c.profileSlug,
      created_at: c.createdAt,
      updated_at: c.updatedAt,
    })
  }

  /** Row of the sidebar for one conversation. */
  function summaryOf(c: StoredConversation): ConversationSummary {
    return structuredClone({
      id: c.id,
      profile_slug: c.profileSlug,
      title: c.title,
      message_count: c.messages.length,
      metadata: c.metadata,
      updated_at: c.updatedAt,
      created_at: c.createdAt,
      folder_id: c.folderId,
      forked_from_id: c.forkedFromId,
      root_conversation_id: c.rootId,
      thread_count: threadsOf(c.id).length,
      parent_conversation_id: c.thread?.parentId ?? null,
      ...(c.thread
        ? {
            parent_message_id: c.thread.messageId,
            parent_title: conversations.get(c.thread.parentId)?.title ?? null,
            anchor: c.thread.anchor,
          }
        : {}),
    })
  }

  /** Children of `parentId` forked at message position `seq`, in creation order. */
  function branchesAt(parentId: string, seq: number): StoredConversation[] {
    return [...conversations.values()]
      .filter((c) => c.forkedFromId === parentId && c.forkSeq === seq)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * Branch navigator data for the message at `seq` of `conv`.
   *
   * The message was authored by the nearest ancestor-or-self `A` that was not forked after `seq`.
   * If `A` itself forked at `seq`, the alternatives are its siblings under the same parent;
   * otherwise `A` holds the original and its children forked at `seq` are the alternatives.
   * Returns undefined when the message has no alternative version.
   */
  function branchInfo(conv: StoredConversation, seq: number): ChatHistoryMessage['branches'] {
    let author = conv
    while (author.forkSeq !== null && author.forkSeq > seq && author.forkedFromId) {
      const parent = conversations.get(author.forkedFromId)
      if (!parent) break
      author = parent
    }
    const group = author.forkSeq === seq && author.forkedFromId ? conversations.get(author.forkedFromId) : author
    if (!group) return undefined
    const variants = [group, ...branchesAt(group.id, seq)]
    if (variants.length < 2) return undefined
    const current = variants.findIndex((v) => v.id === author.id)
    const messageAt = (c: StoredConversation) => c.messages[seq - 1]?.id ?? ''
    return {
      total: variants.length,
      // 1-based position: the ported BranchNavigator prints it as is ("1 / 2"), like the web backend.
      current_index: current + 1,
      prev_branch_conversation_id: current > 0 ? variants[current - 1].id : null,
      next_branch_conversation_id: current < variants.length - 1 ? variants[current + 1].id : null,
      variants: variants.map((v, index) => ({ conversation_id: v.id, message_id: messageAt(v), index })),
    }
  }

  /** Everything deleted with `id`: the chat itself first, then its branches and side threads. */
  function subtree(id: string): StoredConversation[] {
    const out: StoredConversation[] = []
    const visit = (cid: string) => {
      const c = conversations.get(cid)
      if (!c) return
      out.push(c)
      for (const child of conversations.values()) if (child.forkedFromId === cid || child.thread?.parentId === cid) visit(child.id)
    }
    visit(id)
    return out
  }

  /** Validate and normalise a folder name the way the server does (trim, collapse spaces). */
  function cleanFolderName(raw: string, excludeId?: string): string {
    const name = raw.split(/\s+/).filter(Boolean).join(' ')
    if (!name) throw new FolderError('folder_name_required')
    if (name.length > FOLDER_NAME_MAX) throw new FolderError('folder_name_too_long')
    // Case-insensitive uniqueness, as in the server (the DB index alone is case-sensitive).
    if (folders.some((f) => f.id !== excludeId && f.name.toLowerCase() === name.toLowerCase())) {
      throw new FolderError('folder_name_taken')
    }
    return name
  }

  /** Folder row with the live chat count (branches are not counted). */
  function folderOf(f: ChatFolder): ChatFolder {
    const count = [...conversations.values()].filter((c) => c.folderId === f.id && !isBranch(c) && c.messages.length > 0).length
    return { ...f, conversation_count: count }
  }

  const conversationsPort: ConversationsPort = {
    async list(opts) {
      return [...conversations.values()]
        // Threads are listed under their parent, never by themselves.
        .filter((c) => c.messages.length > 0 && !c.thread)
        .filter((c) => !opts?.folderId || c.folderId === opts.folderId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(summaryOf)
    },

    async get(id) {
      const conv = conversations.get(id)
      return conv ? summaryOf(conv) : null
    },

    async rename(id, title) {
      const conv = conversations.get(id)
      if (conv) conv.title = title
    },

    async updateMetadata(id, metadata) {
      const conv = ensure(id)
      conv.metadata = { ...conv.metadata, ...structuredClone(metadata) }
    },

    async setProfile(id, profileSlug) {
      ensure(id).profileSlug = profileSlug
    },

    async delete(id) {
      // A chat is deleted together with its branches and threads, like on the server.
      const doomed = subtree(id)
      doomed.forEach((c) => conversations.delete(c.id))
      return doomed.map((c) => c.id)
    },

    async history(id) {
      const conv = conversations.get(id)
      if (!conv) return []
      return structuredClone(conv.messages).map((m) => {
        const branches = branchInfo(conv, m.seq)
        return branches ? { ...m, branches } : m
      })
    },

    async upsertMessage(id, message: ChatMessageInput) {
      const conv = ensure(id)
      const existing = conv.messages.findIndex((m) => m.id === message.id)
      if (existing >= 0) {
        // Keep the original position and timestamp: only the content changes (the stream handler
        // stores the final assistant message and the UI may save an interrupted partial after it).
        const prev = conv.messages[existing]
        conv.messages[existing] = { ...prev, ...structuredClone(message), seq: prev.seq, created_at: prev.created_at }
      } else {
        conv.messages.push({ ...structuredClone(message), seq: conv.messages.length + 1, created_at: message.created_at ?? now() })
      }
      // The first user message names the chat, unless the user already renamed it.
      if (!conv.title && message.role === 'user' && message.content.trim()) {
        conv.title = message.content.trim().replace(/\s+/g, ' ').slice(0, TITLE_MAX_CHARS)
      }
      conv.updatedAt = now()
    },

    async deleteMessage(id, messageId) {
      const conv = conversations.get(id)
      if (!conv) return
      // Re-number so `seq` stays the 1-based position (branch bookkeeping relies on it).
      conv.messages = conv.messages.filter((m) => m.id !== messageId).map((m, i) => ({ ...m, seq: i + 1 }))
    },

    async patchTimeline(id, messageId, timeline: TurnSegment[]) {
      const msg = conversations.get(id)?.messages.find((m) => m.id === messageId)
      if (msg) msg.timeline = structuredClone(timeline)
    },

    async fork(id, sourceMessageId, newContent): Promise<ForkResult> {
      const source = conversations.get(id)
      const at = source?.messages.find((m) => m.id === sourceMessageId)
      if (!source || !at) throw new Error(`Cannot fork ${id}: message ${sourceMessageId} not found`)
      const branch = ensure(newId())
      // The branch keeps everything before the edited message, then the edited message itself.
      const edited: ChatHistoryMessage = {
        ...structuredClone(at),
        id: newId(),
        content: newContent,
        timeline: null,
        branches: undefined,
        created_at: now(),
      }
      branch.messages = [...structuredClone(source.messages.slice(0, at.seq - 1)), edited]
      branch.title = source.title
      branch.profileSlug = source.profileSlug
      branch.metadata = structuredClone(source.metadata)
      branch.folderId = source.folderId
      branch.forkedFromId = source.id
      branch.rootId = source.rootId ?? source.id
      branch.forkSeq = at.seq
      return { conversation_id: branch.id, message_id: edited.id, root_conversation_id: branch.rootId, fork_seq: at.seq }
    },
  }

  const foldersPort: FoldersPort = {
    async list() {
      return [...folders].sort((a, b) => a.position - b.position).map(folderOf)
    },

    async create(name) {
      const clean = cleanFolderName(name)
      if (folders.length >= MAX_FOLDERS) throw new FolderError('folder_limit_reached')
      const stamp = now()
      const folder: ChatFolder = {
        id: newId(),
        name: clean,
        position: folders.reduce((max, f) => Math.max(max, f.position), -1) + 1,
        conversation_count: 0,
        created_at: stamp,
        updated_at: stamp,
      }
      folders.push(folder)
      return folderOf(folder)
    },

    async update(folderId, patch) {
      const folder = folders.find((f) => f.id === folderId)
      if (!folder) throw new FolderError('folder_not_found')
      if (patch.name !== undefined) folder.name = cleanFolderName(patch.name, folderId)
      if (patch.position !== undefined) folder.position = patch.position
      folder.updated_at = now()
      return folderOf(folder)
    },

    async delete(folderId) {
      folders = folders.filter((f) => f.id !== folderId)
      // Chats are never deleted with their folder: they return to "Recent".
      for (const c of conversations.values()) if (c.folderId === folderId) c.folderId = null
    },

    async moveConversation(conversationId, folderId) {
      if (folderId !== null && !folders.some((f) => f.id === folderId)) throw new FolderError('folder_not_found')
      const conv = conversations.get(conversationId)
      if (conv) conv.folderId = folderId
    },
  }

  const sideThreadsPort: SideThreadsPort = {
    async list(conversationId) {
      return threadsOf(conversationId).map((c) => threadSummaryOf(c, c.thread!))
    },

    async create({ conversationId, parentMessageId, anchor }) {
      const quote = anchor.quote.trim().slice(0, QUOTE_MAX)
      if (!quote) throw new Error('empty_quote')
      const parent = conversations.get(conversationId)
      if (!parent) throw new Error('not_found')
      // One level only, as upstream.
      if (parent.thread) throw new Error('thread_nested')
      if (!parent.messages.some((m) => m.id === parentMessageId)) throw new Error('not_found')
      // The same passage of the same message has one thread: opening it twice finds the first.
      const found = threadsOf(conversationId).find((c) => c.thread!.messageId === parentMessageId && c.thread!.anchor.quote === quote)
      if (found) return { ...threadSummaryOf(found, found.thread!), created: false }

      const thread = ensure(newId())
      const title = quote.replace(/\s+/g, ' ')
      thread.title = title.length <= THREAD_TITLE_MAX ? title : `${title.slice(0, THREAD_TITLE_MAX - 1).trimEnd()}…`
      thread.profileSlug = parent.profileSlug
      thread.metadata = { source: 'side_thread' }
      for (const key of INHERITED_KEYS) if (parent.metadata[key] != null) thread.metadata[key] = structuredClone(parent.metadata[key])
      thread.thread = {
        parentId: conversationId,
        messageId: parentMessageId,
        anchor: { quote, prefix: (anchor.prefix ?? '').slice(-AFFIX_MAX), suffix: (anchor.suffix ?? '').slice(0, AFFIX_MAX) },
      }
      return { ...threadSummaryOf(thread, thread.thread), created: true }
    },
  }

  return {
    conversations: conversationsPort,
    folders: foldersPort,
    sideThreads: sideThreadsPort,
    reset() {
      conversations.clear()
      folders = []
    },
  }
}
