/**
 * Which chats are processing a turn right now, for the sidebar's "processing" indicator.
 *
 * Adapted from AION_Agents chat-ui (`lib/stream-activity.ts`, commit c860fcd, Apache-2.0); see
 * docs/ui-port-manifest.md. The web version merged a backend poller (`/stream-active`) with local
 * hints. The desktop has no server to poll and pi runs one turn at a time inside this process, so
 * the local hints are the only source: the chat view calls `markConversationStreaming(id, true)`
 * when a turn starts and `(id, false)` when it ends (in a `finally`, so a failed turn never leaves
 * a row animating). Unlike the web hints there is no expiry for that same reason: a turn can
 * legitimately run for minutes and nothing else would re-confirm it.
 *
 * The module-level set is shared by every row through `useSyncExternalStore`, so a long chat list
 * only re-renders the rows whose own boolean flips.
 */
import { useSyncExternalStore } from 'react'

/** Ids of the chats with a running turn. Replaced (never mutated) so snapshots stay comparable. */
let active: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function notify() {
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Record that this app started (`true`) or finished (`false`) a turn on `conversationId`.
 * Called by the chat view whenever its streaming state changes.
 */
export function markConversationStreaming(conversationId: string, streaming: boolean): void {
  if (!conversationId || active.has(conversationId) === streaming) return
  const next = new Set(active)
  if (streaming) next.add(conversationId)
  else next.delete(conversationId)
  active = next
  notify()
}

/** Ids currently marked as streaming (snapshot; used by tests and by the chat view). */
export function streamingConversationIds(): string[] {
  return [...active]
}

/** Forget every hint (tests, "reset app data"). */
export function resetStreamActivity(): void {
  active = new Set()
  notify()
}

/**
 * True while any chat is processing a turn (the Browser panel shows the agent as driving only
 * during a turn).
 */
export function useAnyConversationStreaming(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => active.size > 0,
    () => false,
  )
}

/**
 * True while `conversationId` is processing a turn. Re-renders only the rows whose value flips
 * (`useSyncExternalStore` compares the boolean snapshot).
 */
export function useConversationStreaming(conversationId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => active.has(conversationId),
    () => false,
  )
}
