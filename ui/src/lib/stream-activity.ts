/**
 * Which chats are processing a turn right now, for the sidebar's "processing" indicator.
 *
 * Adapted from AION_Agents chat-ui (`lib/stream-activity.ts`, commit c860fcd, Apache-2.0); see
 * docs/ui-port-manifest.md. The web version merged a backend poller (`/stream-active`) with local
 * hints. The desktop has no server to poll and every turn runs through this window, so
 * the local hints are the only source: the chat view calls `markConversationStreaming(id, true)`
 * when a turn starts and `(id, false)` when it ends (in a `finally`, so a failed turn never leaves
 * a row animating). Unlike the web hints there is no expiry for that same reason: a turn can
 * legitimately run for minutes and nothing else would re-confirm it.
 *
 * The store also keeps which pi processes ("lanes") run a turn: the shell names the lane, not the chat,
 * in the events of the agent browser, and the Browser panel shows the agent as driving only while
 * that lane works. The lane router (`data/adapters/pi/lanes.ts`) marks them.
 *
 * The module-level set is shared by every row through `useSyncExternalStore`, so a long chat list
 * only re-renders the rows whose own boolean flips.
 */
import { useSyncExternalStore } from 'react'

/** Ids of the chats with a running turn. Replaced (never mutated) so snapshots stay comparable. */
let active: ReadonlySet<string> = new Set()
/** Ids of the lanes with a running turn (`main`, `side-1`, ...). Replaced, never mutated, as above. */
let activeLanes: ReadonlySet<string> = new Set()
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

/** Copy of `set` with `id` added (`present`) or removed. */
function withMember(set: ReadonlySet<string>, id: string, present: boolean): ReadonlySet<string> {
  const next = new Set(set)
  if (present) next.add(id)
  else next.delete(id)
  return next
}

/**
 * Record that this app started (`true`) or finished (`false`) a turn on `conversationId`.
 * Called by the chat view whenever its streaming state changes.
 */
export function markConversationStreaming(conversationId: string, streaming: boolean): void {
  if (!conversationId || active.has(conversationId) === streaming) return
  active = withMember(active, conversationId, streaming)
  notify()
}

/** Record that the pi of `lane` started (`true`) or finished (`false`) a turn. Called by the lane router. */
export function markLaneStreaming(lane: string, streaming: boolean): void {
  if (activeLanes.has(lane) === streaming) return
  activeLanes = withMember(activeLanes, lane, streaming)
  notify()
}

/** Lanes currently running a turn (snapshot; a new set only when it changes). */
export function streamingLanes(): ReadonlySet<string> {
  return activeLanes
}

/** Ids currently marked as streaming (snapshot; used by tests and by the chat view). */
export function streamingConversationIds(): string[] {
  return [...active]
}

/** Forget every hint (tests, "reset app data"). */
export function resetStreamActivity(): void {
  active = new Set()
  activeLanes = new Set()
  notify()
}

/** {@link streamingLanes} that re-renders on change (used by `dock/browser/agent-activity.ts`). */
export function useStreamingLanes(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, streamingLanes, streamingLanes)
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
