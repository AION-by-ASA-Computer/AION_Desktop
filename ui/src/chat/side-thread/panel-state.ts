/**
 * What the user left in a thread panel: the text not sent yet and the question that was refused.
 *
 * Role: small store outside React, one entry per thread (or draft of a thread). It cannot be state of
 * `SideThreadPanel`, because the shell mounts the dock twice (desktop column and narrow-window sheet,
 * see `shell/AppShell.tsx`) and unmounts it when the dock closes or shows another tab: each copy would
 * have its own text, and closing the panel would throw it away. Nor of `ChatView`, which would redraw
 * the whole conversation at every key press.
 * Kept in memory only: it is gone when the app closes, like the text of an unsent chat message.
 * A chat open as a page keeps its refused question here too, under its own key (`pageStateKey`), so it
 * is still there after a look at the other chats.
 * Used by: `dock/SideThreadPanel.tsx` (text), `use-side-thread-chat.ts` and `ChatView` (refused question).
 */
import { useCallback, useSyncExternalStore } from 'react'

import type { SideThreadTarget } from '@/chat/side-thread/useSideThreads'
import type { RefusedTurn } from '@/chat/lib/refused-turn'

export type PanelState = {
  /** Text in the composer. */
  text: string
  /** Last question that never reached the thread, with the reason (null = none). */
  failure: RefusedTurn | null
}

const EMPTY: PanelState = { text: '', failure: null }
const states = new Map<string, PanelState>()
const listeners = new Set<() => void>()

/** Entry of a target. A draft is known by its passage, so selecting it again finds the text back. */
export function panelStateKey(target: SideThreadTarget): string {
  return target.kind === 'thread' ? target.thread.id : `draft:${target.messageId}:${target.anchor.quote}`
}

/**
 * Entry of a chat open as a page. Not the plain id: a thread can be open as a page and in the dock, and
 * the panel can only send text again, not repeat every action a page can (`RefusedAction`).
 */
export function pageStateKey(conversationId: string): string {
  return `page:${conversationId}`
}

/** Change one entry and tell the panels; an entry with nothing in it is dropped. */
function patchPanelState(key: string, patch: (current: PanelState) => Partial<PanelState>): void {
  const current = states.get(key) ?? EMPTY
  const next = { ...current, ...patch(current) }
  if (next.text === '' && next.failure === null) states.delete(key)
  else states.set(key, next)
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Test helper: forget every entry (panels keep their subscriptions). */
export function resetPanelStates(): void {
  states.clear()
  for (const listener of listeners) listener()
}

/** Read and change the entry of `key` (from `panelStateKey` or `pageStateKey`). */
export function usePanelState(key: string): {
  state: PanelState
  patch: (patch: (current: PanelState) => Partial<PanelState>) => void
} {
  const state = useSyncExternalStore(subscribe, () => states.get(key) ?? EMPTY)
  const patch = useCallback((change: (current: PanelState) => Partial<PanelState>) => patchPanelState(key, change), [key])
  return { state, patch }
}
