/**
 * Port `chat`: run a chat turn, stop it, answer an approval card.
 *
 * Role: the contract between the chat view (`useChatTurn`, Phase 4) and whatever executes turns.
 * It replaces the vendor's `postChatStream` + SSE parsing + `chatStop` + `answerElicitation`:
 * a turn is an `AsyncIterable<ChatChunk>` that feeds `reduceChunk` directly, with no HTTP and no
 * SSE serialization in between. The implementation lives in `data/adapters/pi/chat.ts` (one pi
 * process) and `data/adapters/pi/lanes.ts` (which process serves which conversation).
 * Interfaces only: no behaviour here.
 */
import type { ChatChunk } from '@/domain/sse/types'
import type { AttachmentRef, ThinkingLevel } from '@/domain/entities'
import type { QuestionAnswer } from '@/domain/questions'

/** Everything needed to start one turn. */
export interface RunTurnInput {
  conversationId: string
  /** The user's prompt text. */
  prompt: string
  /** Ids chosen by the UI so its optimistic messages match the stored ones (generated if omitted). */
  userMessageId?: string
  assistantMessageId?: string
  /** Files attached to this turn (stored on the user message and shown as chips). */
  attachments?: AttachmentRef[]
  /**
   * Image bytes sent to the model with the prompt (pi's `images`, base64 without the data-URL
   * prefix). pi accepts nothing but images inline; the other attachments (text/code) are already
   * stored in the chat folder and the adapter cites their paths in the prompt for pi's `read`.
   * `images[i]` pairs with `attachments[i]` for the leading image entries (images come first).
   */
  images?: { data: string; mimeType: string }[]
  /** Model slug (`provider/modelId`); omitted or `"__default__"` keeps the runtime's current model. */
  model?: string
  /** Reasoning level for this turn; omitted keeps the runtime's current level. */
  thinking?: ThinkingLevel
  /**
   * Plan Mode of this turn ("Normale"/"Piano" chip). The adapter sends it before the prompt
   * (`/aion-plan mode ...`); omitted leaves the runtime's mode untouched. Ignored by the runtime
   * while a plan is executing.
   */
  agentMode?: 'normal' | 'plan'
  /**
   * Approved plan steps ("Esegui"): the adapter fixes them and switches the runtime to execute mode
   * before the prompt (`/aion-plan execute ...`). Takes precedence over `agentMode`.
   */
  planExecute?: { text: string }[]
}

/** Plan Mode command issued outside a turn (manual edit of the draft, or discarding the plan). */
export type PlanCommand =
  | { type: 'update'; steps: { text: string; completed?: boolean }[] }
  | { type: 'discard' }

/**
 * What a user answered on a card: `accept` / `decline` for approvals; `respond` (one answer per question)
 * or `skip` (the agent decides) for the agent's own questions.
 */
export type ElicitationAnswer =
  | { action: 'accept'; choice: string }
  | { action: 'decline' }
  | { action: 'respond'; answers: QuestionAnswer[] }
  | { action: 'skip' }

/** Port `chat`. */
export interface ChatPort {
  /**
   * Run a turn. The returned stream starts with `turn_started`, ends with `final`, and finishes
   * when the turn is over. Breaking out of the `for await` loop (or calling `return()`) stops the
   * turn, like the stop button; the partial answer is still stored when the runtime settles.
   * Several conversations (chats and side threads) can answer together, up to a fixed number. A turn
   * too many, or a second one on a conversation that is already answering, is refused and not queued:
   * it yields an `error` chunk and `final`, and nothing is stored.
   *
   * @param signal aborting it is equivalent to leaving the loop early
   */
  runTurn(input: RunTurnInput, signal?: AbortSignal): AsyncIterable<ChatChunk>
  /**
   * Stop the running turn of `conversationId` (no-op when it has none). Without an id every running
   * turn stops; the UI always names one, because other conversations may be answering too.
   */
  stop(conversationId?: string): Promise<void>
  /**
   * Answer an approval or question card of the running turn.
   *
   * @throws when the runtime can no longer accept the answer (the card expired)
   */
  answerElicitation(conversationId: string, elicitationId: string, answer: ElicitationAnswer): Promise<void>
  /**
   * Send a Plan Mode command outside a turn (starts no agent run). Resolves with the plan chunks
   * the runtime published in response (`plan_execution`, and `orchestration_plan_pending` while in
   * review), which the caller feeds to its reducer: there is no turn stream to carry them.
   *
   * @throws `plan_busy` when a turn is running on the same pi process (the extension state would
   * race the run, and the UI does not allow edits while it runs) or every process is working for
   * other conversations; pi's own error when it rejects the command
   */
  planCommand(conversationId: string, cmd: PlanCommand): Promise<ChatChunk[]>
  /**
   * Why a turn started now would be refused, as text for the user; null when it can start. For
   * actions that change the transcript before asking again (regenerate, edit), which must not touch
   * it for a turn that cannot run. It reserves nothing, so `runTurn` may still refuse.
   *
   * @param conversationId where the turn would run; omitted for a chat that does not exist yet (a branch)
   */
  busyReason(conversationId?: string): Promise<string | null>
  /** True while a turn runs on `conversationId`. */
  isStreaming(conversationId: string): boolean
  /** Ids of the conversations with a running turn (empty when idle). */
  activeConversationIds(): string[]
}
