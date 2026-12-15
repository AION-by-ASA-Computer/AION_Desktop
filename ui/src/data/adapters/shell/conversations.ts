/**
 * `conversations` port on the Tauri shell (SQLite index, `store/commands.rs`).
 *
 * Role: a thin wrapper over `ipc.ts`; the rules (title from the first message, branch info,
 * cascade delete) live in Rust. The only logic here is ordering: writes of one conversation go
 * through a promise queue so the `seq` assigned by the shell follows the order the UI issued them,
 * and reads wait for the writes already queued for that conversation (the chat view re-reads the
 * history right after a turn). Used by the composition root when running inside Tauri.
 */
import type { ConversationsPort } from '@/data/conversations'
import * as ipc from './ipc'
import { createWriteQueue, type WriteQueue } from './write-queue'

/** Create the shell-backed conversations port; `queue` is injectable so folders can share it. */
export function createShellConversations(queue: WriteQueue = createWriteQueue()): ConversationsPort {
  return {
    // Listing spans every chat so it is not queued; the sidebar refreshes after `history`, which
    // already waited for the pending writes of the chat that changed.
    list: (opts) => ipc.convList(opts?.folderId),
    get: (id) => queue.run(id, () => ipc.convGet(id)),
    rename: (id, title) => queue.run(id, () => ipc.convRename(id, title)),
    updateMetadata: (id, metadata) => queue.run(id, () => ipc.convUpdateMetadata(id, metadata)),
    setProfile: (id, slug) => queue.run(id, () => ipc.convSetProfile(id, slug)),
    delete: (id) => queue.run(id, () => ipc.convDelete(id)),
    history: (id) => queue.run(id, () => ipc.convHistory(id)),
    upsertMessage: (id, message) => queue.run(id, () => ipc.convUpsertMessage(id, message)),
    deleteMessage: (id, messageId) => queue.run(id, () => ipc.convDeleteMessage(id, messageId)),
    patchTimeline: (id, messageId, timeline) => queue.run(id, () => ipc.convPatchTimeline(id, messageId, timeline)),
    fork: (id, sourceMessageId, newContent) => queue.run(id, () => ipc.convFork(id, sourceMessageId, newContent)),
  }
}
