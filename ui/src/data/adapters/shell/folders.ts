/**
 * `folders` port on the Tauri shell (SQLite index, `store/commands.rs`).
 *
 * Role: thin wrapper over `ipc.ts`. Limits and uniqueness rules are enforced in Rust; failures
 * arrive as {@link FolderError} thanks to the error mapping in `ipc.ts`. Moving a chat is queued
 * with the writes of that conversation so it cannot overtake a pending message write.
 */
import type { FoldersPort } from '@/data/folders'
import * as ipc from './ipc'
import { createWriteQueue, type WriteQueue } from './write-queue'

/** Create the shell-backed folders port; pass the conversations adapter's queue to share ordering. */
export function createShellFolders(queue: WriteQueue = createWriteQueue()): FoldersPort {
  return {
    list: () => ipc.folderList(),
    create: (name) => ipc.folderCreate(name),
    update: (folderId, patch) => ipc.folderUpdate(folderId, patch),
    delete: (folderId) => ipc.folderDelete(folderId),
    moveConversation: (conversationId, folderId) => queue.run(conversationId, () => ipc.folderMove(conversationId, folderId)),
  }
}
