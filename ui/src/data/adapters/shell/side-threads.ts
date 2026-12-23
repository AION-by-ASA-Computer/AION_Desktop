/**
 * `sideThreads` port on the Tauri shell (SQLite index, `store/side_threads.rs`).
 *
 * Role: a thin wrapper over `ipc.ts`; every rule (one level only, one thread per passage, what is
 * inherited from the chat) lives in Rust. Used by the composition root when running inside Tauri.
 */
import type { SideThreadsPort } from '@/data/sideThreads'
import * as ipc from './ipc'
import type { WriteQueue } from './write-queue'

/** Create the shell-backed port; `queue` is the one of the conversations adapter. */
export function createShellSideThreads(queue: WriteQueue): SideThreadsPort {
  return {
    list: (conversationId) => ipc.sideThreadList(conversationId),
    // Queued behind the pending writes of the chat: the message the thread is anchored to must be
    // stored before the shell checks that it exists.
    create: ({ conversationId, parentMessageId, anchor }) =>
      queue.run(conversationId, () => ipc.sideThreadCreate(conversationId, parentMessageId, anchor)),
  }
}
