/**
 * usePlanState — the latest Plan Mode snapshot of one conversation, kept across turns and reloads.
 *
 * Role: the reducer only keeps `TurnState.planState` per turn, but the plan dock tab must outlive
 * turns, chat switches and app restarts. This hook holds the newest `plan_execution` snapshot published
 * by the `aion-plan` pi extension (through the pi adapter) and mirrors it to the conversation metadata
 * (`plan_snapshot`) so the tab and the "Piano" chip state come back before the first turn of a reopened
 * chat (the extension itself republishes on session start, but only once pi is on that chat).
 * Fed by `ChatView` with (a) every chunk of the chat's turns and (b) the chunks returned by
 * `ChatPort.planCommand`. A snapshot with `status: "none"` (plan cleared) removes the plan.
 * Used by: `chat/ChatView.tsx`, `dock/DockShell.tsx` (through the props ChatView passes).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useData } from '@/data/data-context'
import type { ConversationSummary } from '@/domain/entities'
import { parseQuestions } from '@/domain/questions'
import type { ChatChunk, PlanExecutionState } from '@/domain/sse/types'

/** Conversation metadata key holding the last plan snapshot. */
export const PLAN_METADATA_KEY = 'plan_snapshot'

/** Validate a persisted snapshot (metadata is free-form JSON); null when it is not a usable plan. */
export function parsePlanSnapshot(value: unknown): PlanExecutionState | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Partial<PlanExecutionState>
  if (v.status !== 'review' && v.status !== 'executing' && v.status !== 'done') return null
  if (!Array.isArray(v.steps)) return null
  const steps = v.steps
    .filter((s) => s && typeof s.text === 'string')
    .map((s, i) => ({ step: typeof s.step === 'number' ? s.step : i + 1, text: s.text, completed: s.completed === true }))
  const questions = v.status === 'review' ? parseQuestions(v.questions) : null
  return {
    mode: v.mode === 'plan' || v.mode === 'execute' ? v.mode : 'normal',
    status: v.status,
    steps,
    revision: typeof v.revision === 'number' ? v.revision : 0,
    ...(questions ? { questions } : {}),
  }
}

/**
 * Whether a snapshot returned by `PlanStateApi.ingest` ends Plan Mode (chip back on Normale).
 * Only a finished plan (`done`) does. A cleared plan (`null`) does not: the extension publishes
 * "no plan" whenever Plan Mode is switched on before any step exists and on every pi session start,
 * so reading it as "Plan Mode over" switched the chip off during the first planning turn (bug of
 * 18/12). An explicit discard resets the mode in `ChatView` instead.
 */
export function endsPlanMode(snapshot: PlanExecutionState | null | undefined): boolean {
  return snapshot?.status === 'done'
}

/** What `ChatView` needs from the plan state. */
export type PlanStateApi = {
  /** Latest snapshot, or null when the chat has no plan. */
  plan: PlanExecutionState | null
  /**
   * Feed chunks (a turn's chunk, or the result of `planCommand`). Returns the snapshot they produced
   * (`undefined` when none of them was a plan snapshot, `null` when the plan was cleared).
   */
  ingest: (chunks: ChatChunk | ChatChunk[]) => PlanExecutionState | null | undefined
}

/**
 * @param conversationId the open chat
 * @param conversation its row (null while loading / for a brand-new chat)
 * @param loading true until the row finished loading, so the metadata is not read too early
 */
export function usePlanState(
  conversationId: string,
  conversation: ConversationSummary | null,
  loading: boolean,
): PlanStateApi {
  const { conversations } = useData()
  const [plan, setPlan] = useState<PlanExecutionState | null>(null)
  // True once a live chunk set the plan: the stored copy must not overwrite a newer live one.
  const liveRef = useRef(false)
  const restoredRef = useRef(false)

  // Restore the stored snapshot once per opened chat (ChatView is keyed by conversation id).
  useEffect(() => {
    if (loading || restoredRef.current) return
    restoredRef.current = true
    if (liveRef.current) return
    const stored = parsePlanSnapshot(conversation?.metadata?.[PLAN_METADATA_KEY])
    // Restoring external state (conversation metadata) into local state is this effect's purpose.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored) setPlan(stored)
  }, [loading, conversation])

  const ingest = useCallback(
    (input: ChatChunk | ChatChunk[]) => {
      const list = Array.isArray(input) ? input : [input]
      let result: PlanExecutionState | null | undefined
      for (const chunk of list) {
        if (chunk.type !== 'plan_execution') continue
        // `status: "none"` = the extension cleared the plan.
        const c = chunk as { type: 'plan_execution' } & PlanExecutionState
        result =
          c.status === 'none'
            ? null
            : { mode: c.mode, status: c.status, steps: c.steps, revision: c.revision, ...(c.questions ? { questions: c.questions } : {}) }
      }
      if (result === undefined) return undefined
      liveRef.current = true
      setPlan(result)
      // Best effort: losing the stored copy only costs the pre-first-turn restore after a reload.
      void conversations.updateMetadata(conversationId, { [PLAN_METADATA_KEY]: result }).catch(() => {})
      return result
    },
    [conversations, conversationId],
  )

  // Memoized: ChatView's dock layout effect depends on callbacks derived from this object.
  return useMemo(() => ({ plan, ingest }), [plan, ingest])
}
