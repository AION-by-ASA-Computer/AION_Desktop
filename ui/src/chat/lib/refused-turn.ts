/**
 * Detects a turn that was refused before it started, and keeps what is needed to send it again.
 *
 * Role: pi errors are stored as the answer, so after a normal failure the transcript shows them. A turn
 * refused earlier (every pi process busy with other chats and threads) stores nothing: once its live
 * record is released, both the question and the reason would vanish from the screen. The views show them
 * instead, with a "try again".
 * Used by: `ChatView` and `side-thread/use-side-thread-chat.ts`.
 */
import type { TurnRecord } from '@/chat/turn-store'
import type { ConversationsPort } from '@/data/conversations'
import type { AttachmentRef } from '@/domain/entities'

/** What "try again" has to do: the refused action, not always a plain send. */
export type RefusedAction =
  /** Send the question. Only references of the files: the bytes are read back from the chat folder. */
  | { kind: 'send'; attachments: AttachmentRef[]; planExecute?: { text: string }[] }
  /** Ask the last question of the transcript again (it is still there, with its answer if it had one). */
  | { kind: 'regenerate' }
  /** Branch from `messageId` with the edited text (no branch was made). */
  | { kind: 'edit'; messageId: string }

/** Why the turn was refused, and the question to send again. */
export type RefusedTurn = {
  error: string
  input: string
  /** Absent for a question of the thread panel, which is text only. */
  action?: RefusedAction
}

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
  return {
    error,
    input: turn.prompt,
    action: { kind: 'send', attachments: turn.attachments, planExecute: turn.planExecute },
  }
}

/**
 * Store the refused question of a chat that has no message yet.
 *
 * Why: an empty chat is not listed in the sidebar, so leaving it (to look at the answers it is waiting
 * for) would lose the question for good. Once stored, the chat has its row and "try again" is a resend.
 *
 * @returns the refusal to show: changed to a resend when the question was stored, else as given
 */
export async function keepFirstQuestion(
  turn: TurnRecord,
  refused: RefusedTurn,
  conversations: Pick<ConversationsPort, 'history' | 'upsertMessage'>,
): Promise<RefusedTurn> {
  try {
    if ((await conversations.history(turn.conversationId)).length > 0) return refused
    await conversations.upsertMessage(turn.conversationId, {
      id: turn.userMessageId,
      role: 'user',
      content: turn.prompt,
      ...(turn.attachments.length ? { attachments: turn.attachments } : {}),
    })
    return { ...refused, action: { kind: 'regenerate' } }
  } catch {
    // Not stored: the question is still in the notice, as for any other chat.
    return refused
  }
}
