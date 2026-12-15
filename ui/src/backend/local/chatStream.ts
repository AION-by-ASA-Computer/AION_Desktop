/**
 * Local implementation of `POST /v1/chat/stream`: runs one chat turn on pi and replays it to
 * chat-ui as the Server-Sent Events stream the AION server would have produced.
 *
 * Role: this is the heart of the local backend. chat-ui's `ChatWorkspace` calls the unmodified
 * vendor `postChatStream` (lib/api/aion.ts); our fetch interceptor (`install.ts`) routes the call
 * here. We send the prompt to pi, translate every pi record to `ChatChunk`s with the pure
 * translator (`../pi/translate`), write them to the response as `data: {json}\n\n` frames, and on
 * settle persist the assistant message into the local store so the post-turn history re-read of
 * chat-ui finds it (same contract as the server's turn persistence).
 *
 * Used by: `routes.ts` (stream, stop and elicitation-answer routes).
 */
import { newTurn, reduceChunk, segmentsForPersist } from '@/lib/sse/reducer'
import type { ChatChunk, TurnSegment, TurnState } from '@/lib/sse/types'
import type { ChatRequestBody } from '@chat-ui-original/lib/api/aion'
import { piClient, type PiRecord } from '../pi/client'
import { createTranslator, type Translator } from '../pi/translate'
import { translateDesktop } from '../../i18n/desktop'
import { upsertMessage } from './store'

/** Provider slug chat-ui sends for an explicit "default model" pick (no model switch needed). */
const DEFAULT_PROVIDER_SLUG = '__default__'

/** State of the one turn that may run at a time (pi processes a single prompt stream). */
interface ActiveTurn {
  conversationId: string
  translator: Translator
  /** Cards waiting for an answer, each with its local timeout timer. */
  timers: Set<ReturnType<typeof setTimeout>>
}

let active: ActiveTurn | null = null

/** Conversation pi currently holds in its session; a different one needs `new_session` first. */
let piConversationId: string | null = null

/** Ids for messages the client did not name itself. */
const newId = () => crypto.randomUUID()

/** Plain text of a timeline: the `content` column of the stored assistant message. */
function plainText(segments: TurnSegment[]): string {
  return segments
    .map((s) => (s.kind === 'text' ? s.content : ''))
    .filter(Boolean)
    .join('\n\n')
}

/** Conversation id with an active turn, for `GET .../stream-active`; empty when idle. */
export function activeConversationIds(): string[] {
  return active ? [active.conversationId] : []
}

/** True while a turn runs on `conversationId`. */
export function isStreaming(conversationId: string): boolean {
  return active?.conversationId === conversationId
}

/**
 * Abort the running turn (user pressed stop, or the stream request was aborted).
 *
 * `clear_queue` first so a queued follow-up does not start right after the abort. The turn then
 * ends by itself when pi reports `agent_settled`, which also persists the partial answer.
 */
export async function stopActiveTurn(): Promise<void> {
  if (!active) return
  await piClient.request({ type: 'clear_queue' }).catch(() => {})
  await piClient.request({ type: 'abort' }).catch(() => {})
}

/**
 * The user answered an approval card: tell the running turn so the card closes as "answered"
 * instead of being swept as "expired" at the end of the turn (pi never confirms a dialog).
 *
 * @returns true when an open card matched and its resolution was sent to the client
 */
export function resolveElicitation(id: string, choice: string): boolean {
  return active ? emitResolution(active.translator.answer(id, choice)) : false
}

/** Hook the streaming loop installs so out-of-band chunks (card resolutions) reach the response. */
let emitOutOfBand: ((chunk: ChatChunk) => void) | null = null

function emitResolution(chunk: ChatChunk | null): boolean {
  if (!chunk || !emitOutOfBand) return false
  emitOutOfBand(chunk)
  return true
}

/**
 * Switch pi to the model chat-ui selected, when it differs from "default".
 *
 * The slug is `provider/modelId` as built by the llm-providers route. Failures are ignored on
 * purpose: pi then runs with its current model and any real problem (no key) surfaces as the
 * normal provider error of the turn.
 */
async function applyModel(slug: string | undefined): Promise<void> {
  if (!slug || slug === DEFAULT_PROVIDER_SLUG) return
  const cut = slug.indexOf('/')
  if (cut < 0) return
  await piClient
    .request({ type: 'set_model', provider: slug.slice(0, cut), modelId: slug.slice(cut + 1) })
    .catch(() => {})
}

/**
 * Start a turn and return the SSE response.
 *
 * Flow: emit `turn_started` (ids the client may have chosen) → store the user message → prepare
 * pi (new session if the conversation changed, model) → `prompt` → stream chunks until
 * `agent_settled` → store the assistant message → close.
 *
 * @param body parsed JSON body of the request (`ChatRequestBody` with `conversation_id`)
 * @param signal abort signal of the fetch; aborting stops the turn but the partial answer is
 *   still stored when pi settles
 */
export function startChatStream(
  body: ChatRequestBody & { conversation_id?: string },
  signal?: AbortSignal,
): Response {
  const conversationId = body.conversation_id ?? body.session_id
  const userMessageId = body.user_message_id ?? newId()
  const assistantMessageId = body.assistant_message_id ?? newId()
  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      /** Write one chunk as an SSE frame; a no-op once the consumer is gone (aborted fetch). */
      const write = (chunk: ChatChunk) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
        } catch {
          closed = true
        }
      }
      const close = () => {
        if (closed) return
        closed = true
        try {
          controller.close()
        } catch {
          /* already closed by an abort */
        }
      }

      // Only one turn at a time: pi has a single session (phase 0).
      if (active) {
        write({ type: 'error', content: translateDesktop('desktop.chat.busy') })
        write({ type: 'final' })
        close()
        return
      }

      const translator = createTranslator()
      const turn: ActiveTurn = { conversationId, translator, timers: new Set() }
      active = turn
      let state: TurnState = newTurn()
      let unsubscribe = () => {}
      let unsubscribeExit = () => {}

      /** Fold a chunk into the persisted-turn state and send it to the client. */
      const emit = (chunk: ChatChunk) => {
        state = reduceChunk(state, chunk)
        write(chunk)
      }
      emitOutOfBand = emit

      /** End of turn: persist what was produced, release the single-turn lock, close. */
      const finish = () => {
        if (active !== turn) return
        turn.timers.forEach(clearTimeout)
        unsubscribe()
        unsubscribeExit()
        emitOutOfBand = null
        active = null
        const segments = segmentsForPersist(state.segments)
        if (segments.length > 0) {
          upsertMessage(conversationId, {
            id: assistantMessageId,
            role: 'assistant',
            content: plainText(segments),
            timeline: segments,
          })
        }
        close()
      }

      // Aborted fetch (stop button): stop pi; the turn finishes when pi settles.
      signal?.addEventListener('abort', () => void stopActiveTurn(), { once: true })

      // pi records belong to this turn from now on (the prompt is sent below).
      unsubscribe = piClient.subscribe((record: PiRecord) => {
        const result = translator.push(record)
        result.chunks.forEach(emit)
        for (const reply of result.replies) void piClient.send(reply).catch(() => {})
        // pi does not announce a dialog timeout, so each card gets a local timer.
        for (const chunk of result.chunks) {
          const ev = chunk.type === 'tool_event' ? (chunk.event as Record<string, unknown> | undefined) : undefined
          if (ev?.type === 'mcp_elicitation' && typeof ev.expires_at === 'number') {
            const id = String(ev.id)
            const timer = setTimeout(() => {
              turn.timers.delete(timer)
              const expired = translator.expire(id)
              if (expired) emit(expired)
            }, Math.max(0, ev.expires_at * 1000 - Date.now()))
            turn.timers.add(timer)
          }
        }
        if (result.settled) finish()
      })

      // pi died mid-turn: end with whatever arrived so the UI does not wait forever.
      unsubscribeExit = piClient.onProcessExit(() => {
        piConversationId = null
        emit({ type: 'error', content: translateDesktop('desktop.chat.piStopped') })
        emit({ type: 'final' })
        finish()
      })

      void (async () => {
        emit({ type: 'turn_started', user_message_id: userMessageId, assistant_message_id: assistantMessageId })
        upsertMessage(conversationId, { id: userMessageId, role: 'user', content: body.message })
        try {
          // pi holds one session: start a fresh one when the user moved to another conversation.
          if (piConversationId !== conversationId) {
            await piClient.request({ type: 'new_session' })
            piConversationId = conversationId
          }
          await applyModel(body.llm_provider_name)
          const data = await piClient.request<{ disposition?: string }>({ type: 'prompt', message: body.message })
          // "handled": an extension consumed the prompt, so no run starts and no agent_settled comes.
          if (data?.disposition === 'handled') {
            emit({ type: 'final' })
            finish()
          }
        } catch (err) {
          // Rejected before the run started (no model, pi gone): show it as a provider-style error.
          emit({
            type: 'llm_error',
            message: translateDesktop('desktop.chat.sendFailed', {
              error: String(err instanceof Error ? err.message : err),
            }),
          })
          emit({ type: 'final' })
          finish()
        }
      })()
    },
  })

  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}
