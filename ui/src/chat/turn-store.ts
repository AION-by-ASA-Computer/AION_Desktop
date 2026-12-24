/**
 * Module-level store of the turns that are running (or just finished) per conversation.
 *
 * Role: on the web, a turn lives on the server and the chat re-attaches to its Redis stream after a
 * reload ("stream recovery"). On the desktop pi runs in-process and there is no server stream to
 * re-attach to, so the equivalent guarantee is this store: the `AsyncIterable` of a turn is consumed
 * HERE, outside React, and the live `TurnState` is kept per conversation. A view that unmounts
 * (the user opens another chat) loses nothing; when it mounts again it reads the record and keeps
 * rendering the running turn. Only an explicit stop aborts a turn.
 * The pi adapter persists both messages of the turn itself, so this store never writes history:
 * views re-read it when a record turns `done`.
 * Views are told about streamed chunks at most once per frame: a chunk arrives per token, far more often
 * than the screen can show, and each notification renders the chat. The record itself is always up to
 * date, and what is not streamed text (start, end, failure, release) is notified at once.
 * Also owns the sidebar spinner contract: `markConversationStreaming(id, true)` when a turn starts
 * and `false` in a `finally` (otherwise the spinner would stick after an error).
 * Used by: `useChatTurn` (start/stop/subscribe) and, through it, `ChatView`;
 * `shell/notifications/agent-notifications.ts` watches all the turns.
 */
import { useSyncExternalStore } from 'react'

import type { ChatPort, RunTurnInput } from '@/data/chat'
import { newTurn, reduceChunk } from '@/domain/sse/reducer'
import type { ChatChunk, TurnState } from '@/domain/sse/types'
import { markConversationStreaming } from '@/lib/stream-activity'

/** A turn tracked by the store. */
export type TurnRecord = {
  conversationId: string
  /** `running` while chunks arrive; `done` until a view has re-read the history and released it. */
  status: 'running' | 'done'
  userMessageId: string
  assistantMessageId: string
  /** The prompt, kept so the view can show the user bubble even when it mounts mid-turn. */
  prompt: string
  attachments: NonNullable<RunTurnInput['attachments']>
  /** Approved steps when the turn runs a plan, kept so a refused turn can be sent again as it was. */
  planExecute?: RunTurnInput['planExecute']
  /** Live reduction of the chunks received so far. */
  state: TurnState
  /** Thinking was requested for this turn. */
  thinkingRequested: boolean
  startedAt: number
  /** Set when the turn ended; `durationMs = finishedAt - startedAt`. */
  finishedAt?: number
  /** Bumped when a new turn replaces the previous one, to remount the live timeline. */
  epoch: number
  /** The user stopped the turn (or deleted its chat): its end is no news to them. */
  stopped?: boolean
  /** Transport-level failure (the iterable threw); stream errors are segments in `state`. */
  failure?: string
}

/** Per-assistant-message facts that the stored message does not carry (kept for the session). */
export type TurnMeta = { durationMs: number; reasoningUnavailable: boolean }

const records = new Map<string, TurnRecord>()
const metaByAssistantId = new Map<string, TurnMeta>()
const listeners = new Set<() => void>()
let epochCounter = 0

/**
 * Longest wait (ms) for a frame. A hidden or fully covered window gets no animation frames, yet a card
 * waiting for the user must still be in the page when the window comes back.
 */
const FRAME_FALLBACK_MS = 100

/** Cancels the notification waiting for the next frame, when there is one. */
let cancelPending: (() => void) | null = null

/** Notify every subscriber now (records are replaced immutably, so selectors see new objects). */
function emit(): void {
  // Subscribers read the current records, so this also covers a notification still waiting.
  cancelPending?.()
  listeners.forEach((l) => l())
}

/** Notify every subscriber at the next frame; calls made before it share one notification. */
function emitNextFrame(): void {
  if (cancelPending) return
  const timer = setTimeout(emit, FRAME_FALLBACK_MS)
  // No `requestAnimationFrame` outside a page (tests in node): the timer alone does the job.
  const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(emit) : null
  cancelPending = () => {
    cancelPending = null
    clearTimeout(timer)
    if (frame !== null) cancelAnimationFrame(frame)
  }
}

/** Subscribe to any change of any record (the hook then selects its conversation). */
export function subscribeTurns(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Current record of a conversation, if a turn is running or waiting to be released. */
export function getTurn(conversationId: string): TurnRecord | undefined {
  return records.get(conversationId)
}

/** Facts about a finished turn (duration, reasoning hint), looked up by assistant message id. */
export function getTurnMeta(assistantMessageId: string): TurnMeta | undefined {
  return metaByAssistantId.get(assistantMessageId)
}

/** Every record: the running turns and the finished ones not released yet (system notifications). */
export function allTurns(): TurnRecord[] {
  return [...records.values()]
}

/** Ids of the conversations with a running turn. */
export function runningConversationIds(): string[] {
  return [...records.values()].filter((r) => r.status === 'running').map((r) => r.conversationId)
}

/**
 * Drop a finished record once its view has re-read the stored history (no-op for a running turn,
 * so a late release can never hide a turn that started after it).
 */
export function releaseTurn(conversationId: string, assistantMessageId?: string): void {
  const rec = records.get(conversationId)
  if (!rec || rec.status !== 'done') return
  if (assistantMessageId && rec.assistantMessageId !== assistantMessageId) return
  records.delete(conversationId)
  emit()
}

/**
 * Replace a record immutably so subscribers see a new object.
 *
 * @param notify how to tell the views: at once, or with the next frame for streamed chunks
 */
function patch(conversationId: string, change: Partial<TurnRecord>, notify: () => void = emit): void {
  const rec = records.get(conversationId)
  if (!rec) return
  records.set(conversationId, { ...rec, ...change })
  notify()
}

/**
 * Run a turn to completion, mirroring it into the store.
 *
 * Side effects: marks the conversation as streaming (sidebar spinner), consumes `chat.runTurn`,
 * and leaves a `done` record behind. Never throws: a transport failure is stored in `failure`.
 * The returned promise resolves when the turn is over (useful for tests and for the caller that
 * wants to chain a follow-up).
 *
 * @param input everything `ChatPort.runTurn` needs; `userMessageId`/`assistantMessageId` must be set
 * @param onChunk optional observer called with every chunk before it is reduced (the chat's
 *   `useDockState.notifyArtifactActivity` uses it for the dock auto-open gate, Phase 5)
 */
export async function runStoredTurn(
  chat: ChatPort,
  input: RunTurnInput & { userMessageId: string; assistantMessageId: string },
  onChunk?: (chunk: ChatChunk) => void,
): Promise<void> {
  const { conversationId } = input
  // The record starts before the first chunk so the view shows the user bubble at once. If a turn
  // is already running the adapter answers with its "busy" error chunk and `final`.
  epochCounter += 1
  records.set(conversationId, {
    conversationId,
    status: 'running',
    userMessageId: input.userMessageId,
    assistantMessageId: input.assistantMessageId,
    prompt: input.prompt,
    attachments: input.attachments ?? [],
    planExecute: input.planExecute,
    state: newTurn(),
    thinkingRequested: Boolean(input.thinking && input.thinking !== 'off'),
    startedAt: Date.now(),
    epoch: epochCounter,
  })
  markConversationStreaming(conversationId, true)
  emit()
  try {
    for await (const chunk of chat.runTurn(input)) {
      // Observe first: the dock gate must see the chunk even if the record was already released.
      onChunk?.(chunk)
      const rec = records.get(conversationId)
      if (!rec) continue
      // Reduce here (not in the view) so the state is complete whoever is watching.
      patch(conversationId, { state: reduceChunk(rec.state, chunk) }, emitNextFrame)
    }
  } catch (err) {
    patch(conversationId, { failure: err instanceof Error ? err.message : String(err) })
  } finally {
    const rec = records.get(conversationId)
    const finishedAt = Date.now()
    if (rec) {
      const sawText = rec.state.segments.some((s) => s.kind === 'text' && s.content.trim())
      const sawReasoning = rec.state.segments.some((s) => s.kind === 'reasoning')
      metaByAssistantId.set(rec.assistantMessageId, {
        durationMs: finishedAt - rec.startedAt,
        // Same rule as the web chat: thinking requested, an answer arrived, but no reasoning did.
        reasoningUnavailable: rec.thinkingRequested && sawText && !sawReasoning && !rec.failure,
      })
      patch(conversationId, { status: 'done', finishedAt })
    }
    // Always clear the sidebar spinner, whatever happened above.
    markConversationStreaming(conversationId, false)
  }
}

/** Stop the running turn of a conversation (the adapter ends the stream when pi settles). */
export async function stopStoredTurn(chat: ChatPort, conversationId: string): Promise<void> {
  if (records.get(conversationId)?.status !== 'running') return
  // Before the stop itself: the turn may end while we wait for it.
  patch(conversationId, { stopped: true })
  // Named, because a side thread and its parent chat may be answering at the same time.
  await chat.stop(conversationId)
}

/** React binding: the record of `conversationId`, re-rendering when it changes (streamed chunks: once per frame). */
export function useTurn(conversationId: string): TurnRecord | undefined {
  return useSyncExternalStore(
    subscribeTurns,
    () => records.get(conversationId),
    () => undefined,
  )
}

/** Test helper: forget everything (records, meta, listeners keep their subscriptions). */
export function resetTurnStore(): void {
  records.clear()
  metaByAssistantId.clear()
  epochCounter = 0
  emit()
}
