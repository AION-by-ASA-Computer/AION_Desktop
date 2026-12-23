/**
 * Detects a turn that was refused before it started, and gives its text back.
 *
 * Role: pi errors are stored as the answer, so after a normal failure the transcript shows them. A turn
 * refused earlier (every side process busy with another thread) stores nothing: once its live record is
 * released, both the question and the reason would vanish from the screen. The views show them instead,
 * with a "try again".
 * Used by: `ChatView` (thread opened as a full page) and `side-thread/use-side-thread-chat.ts`.
 */
import type { TurnRecord } from '@/chat/turn-store'
import type { ConversationsPort } from '@/data/conversations'

/** Why the turn was refused, and the question to send again. */
export type RefusedTurn = { error: string; input: string }

/**
 * Re-read the transcript after a turn ended.
 *
 * @param turn the finished turn, still in the turn store
 * @param reload re-reads the view's transcript; true when the answer is stored
 * @returns the refusal, or null when the turn is in the transcript (or was simply stopped)
 */
export async function settleTurn(
  turn: TurnRecord,
  reload: (opts: { expectMessageId: string }) => Promise<boolean>,
  conversations: Pick<ConversationsPort, 'history'>,
): Promise<RefusedTurn | null> {
  if (await reload({ expectMessageId: turn.assistantMessageId })) return null
  const error = turn.failure ?? turn.state.error
  if (!error) return null
  // The question is stored as soon as a turn starts: if it is there, the turn was not refused.
  const history = await conversations.history(turn.conversationId).catch(() => null)
  if (!history || history.some((m) => m.id === turn.userMessageId)) return null
  return { error, input: turn.prompt }
}
