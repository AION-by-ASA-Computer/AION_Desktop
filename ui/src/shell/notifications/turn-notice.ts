/**
 * What a chat turn has to tell the user right now: the pure rules behind the system notifications.
 *
 * Role: `agent-notifications.ts` calls {@link turnNotices} at every change of a turn and sends the
 * notices it has not sent yet, recognised by `key`. Nothing here depends on the window or on settings.
 */
import type { TurnRecord } from '@/chat/turn-store'

/** Reason of a notification; also the last part of its text key (`desktop.notifications.reason.*`). */
export type NoticeReason = 'done' | 'failed' | 'question' | 'permission' | 'confirm' | 'plan_questions' | 'plan_ready' | 'browser' | 'service'

export interface TurnNotice {
  /** Same event, same key: it is announced once. */
  key: string
  reason: NoticeReason
}

/** The reasons that only say "it is over"; with all the others the agent waits for the user. */
export const isDoneReason = (reason: NoticeReason): boolean => reason === 'done' || reason === 'failed'

/**
 * Notices due for a turn in its current state.
 *
 * While it runs: one per card waiting for an answer. When it ends: exactly one, which says what the
 * user finds (a plan to approve, questions about it, an answer, an error), or none when the user
 * stopped the turn, since they know already.
 */
export function turnNotices(turn: TurnRecord): TurnNotice[] {
  if (turn.status === 'running') {
    return turn.state.segments.flatMap((seg): TurnNotice[] => {
      if (seg.kind !== 'elicitation' || seg.status !== 'pending') return []
      const reason = seg.questions ? 'question' : seg.permission ? 'permission' : 'confirm'
      return [{ key: `card:${seg.id}`, reason }]
    })
  }
  if (turn.stopped) return []
  const plan = turn.state.planState
  let reason: NoticeReason = 'done'
  if (turn.failure || turn.state.error) reason = 'failed'
  // Only a plan published by this turn is here; outside Plan Mode it is not waiting for approval.
  else if (plan?.mode === 'plan' && plan.status === 'review') reason = plan.questions?.length ? 'plan_questions' : 'plan_ready'
  return [{ key: `end:${turn.assistantMessageId}`, reason }]
}
