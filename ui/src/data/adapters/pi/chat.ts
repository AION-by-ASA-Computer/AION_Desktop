/**
 * `chat` port implemented on pi: runs one chat turn and streams it as `ChatChunk`s.
 *
 * Role: the heart of the data layer. It sends the prompt to pi, translates every pi record into
 * chunks with the pure translator (`translate.ts`) and hands them to the UI as an
 * `AsyncIterable<ChatChunk>` that feeds `reduceChunk` directly: no HTTP, no SSE frames. When pi
 * settles it stores the assistant message in the conversation store, so the post-turn history
 * re-read of the chat view finds it (same contract as the AION server's turn persistence).
 * Ported from `ui/legacy/backend/local/chatStream.ts`, minus the Response/SSE serialization.
 *
 * Why the adapter persists (and not the UI): the turn must be stored even when the consumer has
 * walked away (stop button, navigation); the partial answer still arrives when pi settles.
 *
 * Used by: `lanes.ts`, which creates one adapter per pi process and routes each conversation.
 */
import { CONTEXT_METADATA_KEY } from '@/chat/lib/context-usage'
import { newTurn, reduceChunk, segmentsForPersist } from '@/domain/sse/reducer'
import type { ChatChunk, TurnSegment, TurnState } from '@/domain/sse/types'
import type { ChatPort, ElicitationAnswer, PlanCommand, RunTurnInput } from '@/data/chat'
import type { ConversationsPort } from '@/data/conversations'
import type { MemoryFilesAdapter } from '@/data/adapters/store/files'
import type { ModelsPort } from '@/data/models'
import { t as defaultTranslate } from '@/i18n/i18n-store'
import { createChannel } from './channel'
import type { PiRecord } from './client'
import { PermissionError } from '@/data/permissions'
import { buildUiResponse, createTranslator, parseChoice, type Translator } from './translate'
import type { SessionSync, SessionTurn } from './session-sync'
import type { PiTransport } from './transport'

/** Model slug the UI sends for an explicit "default model" pick (no model switch needed). */
export const DEFAULT_MODEL_SLUG = '__default__'

/** Dependencies of {@link createPiChat}. */
export interface PiChatDeps {
  /** The pi client (the real singleton, or a simulated pi in tests). */
  client: PiTransport
  /** Where user and assistant messages, and the last context reading of the chat, are written. */
  conversations: Pick<ConversationsPort, 'upsertMessage' | 'updateMetadata'>
  /** Applies the model/reasoning level chosen for a turn. */
  models: Pick<ModelsPort, 'select' | 'setThinkingLevel'>
  /** Translates `desktop.chat.*` messages; defaults to the app's i18n store. */
  translate?: (key: string, vars?: Record<string, string | number>) => string
  /** Id generator for messages the UI did not name itself. */
  newId?: () => string
  /**
   * Files adapter: when it has `recordUpload` (the memory adapter), the turn's upload bytes are
   * mirrored into it so the right dock can list and preview them (docs/piano-fase-5-dock.md T2).
   * The shell adapter has no such method: its bytes are already on disk. `images[i]` pairs by
   * index with `attachments[i]` (`toTurnAttachments` builds both from the same `ready` list).
   */
  files?: Partial<Pick<MemoryFilesAdapter, 'recordUpload'>>
  /**
   * pi session per conversation (Phase 6): switches pi to the chat's session file before every
   * prompt and realigns it with the transcript. Provided only inside the Tauri shell; without it
   * (browser preview, tests with the memory store) pi keeps one throwaway session and the adapter
   * starts a `new_session` whenever the conversation changes, as before Phase 6.
   */
  session?: SessionSync
}

/** State of the one turn this pi may run at a time (a pi process handles a single prompt stream). */
interface ActiveTurn {
  conversationId: string
  translator: Translator
  /** Local timeout timers of the approval cards still open. */
  timers: Set<ReturnType<typeof setTimeout>>
  /** Emit a chunk that does not come from a pi record (card resolutions). */
  emit: (chunk: ChatChunk) => void
  /** Ends the turn locally (used by the stop watchdog). */
  finish: () => Promise<void>
}

/**
 * After a stop, how long pi has to settle the run before the turn is ended locally. pi normally
 * settles at once (it aborts the model request and the running tool); this only covers a run that
 * never settles, so Stop always gives the user their chat back.
 */
const STOP_GRACE_MS = 5000

/** Plain text of a timeline: the `content` column of the stored assistant message. */
function plainText(segments: TurnSegment[]): string {
  return segments
    .map((s) => (s.kind === 'text' ? s.content : ''))
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Segments to store for a turn that ended in error: the persisted ones plus the error as a text
 * segment ("Errore: …"), as the web chat does when it stores the turn (`ChatWorkspace`, content
 * `chat.error`).
 *
 * Why: the reducer shows the error as a live `status` segment, and `segmentsForPersist` drops
 * status segments. A turn that failed before producing anything (e.g. a provider 400 on an image
 * prompt) was then stored as an empty message: once the chat re-read its history the warning was
 * gone and the user saw no reply and no error. As text the error is also the message's content,
 * so the stored message renders and can be copied.
 *
 * @param segments segments already normalized by `segmentsForPersist`
 * @param error `TurnState.error` of the turn (null when it did not fail)
 * @param translate i18n lookup (`chat.error`)
 * @returns `segments` unchanged without an error, otherwise a copy ending with the error text
 */
export function withErrorText(
  segments: TurnSegment[],
  error: string | null,
  translate: NonNullable<PiChatDeps['translate']>,
): TurnSegment[] {
  if (!error?.trim()) return segments
  return [...segments, { kind: 'text', id: 'turn_error', content: translate('chat.error', { msg: error.trim() }) }]
}

/** Decode a base64 payload (no data-URL prefix) to bytes; returns null on malformed input. */
function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

/**
 * Absolute path of an upload, from the chat folder (`sessions/<root>`) and the stored relative
 * path (`uploads/<uuid>/<name>`, always written with `/`). The separator of `sessionRoot` is kept
 * so a Windows path does not end up half with backslashes and half with slashes.
 */
export function uploadAbsolutePath(sessionRoot: string, relativePath: string): string {
  const sep = sessionRoot.includes('\\') && !sessionRoot.includes('/') ? '\\' : '/'
  const base = sessionRoot.replace(/[\\/]+$/, '')
  return `${base}${sep}${sep === '/' ? relativePath : relativePath.replace(/\//g, sep)}`
}

/**
 * Prompt sent to pi: the user's text plus the paths of the attached files pi cannot take inline
 * (everything but images). pi's tools run in `sessions/<root>/workspace/` (the cwd the shell writes
 * in the session header) while uploads live NEXT to it, in `sessions/<root>/uploads/<uuid>/<name>`,
 * so the stored relative path (`uploads/...`) is no longer valid from the cwd. When the chat
 * folder is known (`sessionRoot`, from the session sync) the ABSOLUTE path is cited: it does not
 * depend on how pi resolves `../`. Without a session (memory/test mode, no files on disk) the
 * stored relative path is cited as before. Paths are quoted because names may contain spaces.
 * The stored user message keeps the original text: the chips come from `attachments`.
 *
 * To confirm by hand with a real provider key: that pi's `read` accepts an absolute path outside
 * its cwd (the T0 spike did not finish).
 */
export function promptWithAttachments(prompt: string, attachments: RunTurnInput['attachments'], sessionRoot?: string): string {
  const files = (attachments ?? []).filter((a) => !a.mime?.toLowerCase().startsWith('image/'))
  if (files.length === 0) return prompt
  const cite = (rel: string) => `"${sessionRoot ? uploadAbsolutePath(sessionRoot, rel) : rel}"`
  // PDF and Office files are cited through their extracted text, since `read` cannot open the binary. The
  // original is named too: it is what the agent has to work on when asked to change the document.
  const line = (a: (typeof files)[number]) => {
    if (a.text_path) return `- ${cite(a.text_path)} (text extracted from ${cite(a.relative_path)})`
    return `- ${cite(a.relative_path)}${a.text_error ? ' (binary file, its text could not be extracted)' : ''}`
  }
  const list = files.map(line).join('\n')
  return `${prompt}\n\nAttached files (read them with the read tool):\n${list}`
}

/**
 * Add a hint to a provider error of a turn that carried images, when the provider answered 400.
 *
 * Why: OpenAI-compatible servers (vLLM behind a router, in the case that prompted this) reject an
 * `image_url` part with a bare "400 Bad Request" when the model is not served with vision, and the
 * router hides the server's explanation. The raw message alone does not tell the user that the
 * image is the problem nor what to change ("Accetta immagini" of the connection).
 *
 * @param chunk a chunk produced for the turn; only `llm_error` chunks are touched
 * @param hadImages whether the turn's prompt sent images inline
 * @param hint translated hint appended on a new line
 * @returns the chunk unchanged, or a copy whose `message` ends with the hint
 */
export function withImageHint(chunk: ChatChunk, hadImages: boolean, hint: string): ChatChunk {
  if (!hadImages || chunk.type !== 'llm_error') return chunk
  const message = typeof chunk.message === 'string' ? chunk.message : ''
  // "400" as a whole number (status code), not as part of a port or a longer figure.
  if (!/(^|\D)400(\D|$)/.test(message)) return chunk
  return { ...chunk, message: `${message}\n${hint}` }
}

/**
 * Create the `chat` port on top of ONE pi process. One instance per lane (it owns that process'
 * single-turn lock); `lanes.ts` combines them into the port the app uses.
 */
export function createPiChat(deps: PiChatDeps): ChatPort {
  const { client, conversations, models, files, session } = deps
  const translate = deps.translate ?? defaultTranslate
  const newId = deps.newId ?? (() => crypto.randomUUID())

  let active: ActiveTurn | null = null
  // Without `session`: conversation pi currently holds; a different one needs `new_session` first.
  let piConversationId: string | null = null
  // With `session`: the pending write of the last turn's pi entry id. The next turn waits for it,
  // otherwise its realignment could read a transcript that does not know the previous prompt yet
  // and rewind a perfectly valid exchange.
  let recording: Promise<void> = Promise.resolve()

  /**
   * Abort the running turn (only if it belongs to `conversationId`, when given). `clear_queue` goes first so a queued follow-up does not start right
   * after the abort; the turn then ends by itself when pi reports `agent_settled`.
   *
   * Both commands are written at once without waiting for replies: pi answers `abort` with no
   * response record at all (checked against pi 0.x: only `clear_queue` is answered), and waiting
   * for one reply before sending the next command used to leave Stop with no effect whenever a
   * reply did not come. If pi has not settled after `STOP_GRACE_MS`, the turn is ended here.
   */
  async function stop(conversationId?: string): Promise<void> {
    const turn = active
    if (!turn || (conversationId !== undefined && turn.conversationId !== conversationId)) return
    await client.send({ type: 'clear_queue' }).catch(() => {})
    await client.send({ type: 'abort' }).catch(() => {})
    const watchdog = setTimeout(() => {
      turn.timers.delete(watchdog)
      if (active !== turn) return
      turn.emit({ type: 'error', content: translate('desktop.chat.stopForced') })
      turn.emit({ type: 'final' })
      void turn.finish()
    }, STOP_GRACE_MS)
    turn.timers.add(watchdog)
  }

  /**
   * Apply the model and reasoning level chosen for the turn. Failures are ignored on purpose: pi
   * then runs with its current settings and any real problem (no key) surfaces as the normal
   * provider error of the turn.
   */
  async function applyRuntimeSettings(input: RunTurnInput): Promise<void> {
    if (input.model && input.model !== DEFAULT_MODEL_SLUG) await models.select(input.model).catch(() => {})
    if (input.thinking) await models.setThinkingLevel(input.thinking).catch(() => {})
    // Plan Mode: `execute` (approved steps) wins over a plain mode switch. The extension answers
    // these prompts as "handled" (no run), so they can safely precede the real prompt. JSON.stringify
    // emits no newline, so the argument stays on one line.
    if (input.planExecute?.length) {
      await sendPlanPrompt(`/aion-plan execute ${JSON.stringify(input.planExecute.map((s) => ({ text: s.text })))}`)
    } else if (input.agentMode) {
      await sendPlanPrompt(`/aion-plan mode ${input.agentMode}`)
    }
  }

  /** Send an `/aion-plan` command as a prompt; failures are ignored like the other runtime settings. */
  async function sendPlanPrompt(message: string): Promise<void> {
    await client.request({ type: 'prompt', message }).catch(() => {})
  }

  return {
    runTurn(input, signal) {
      const channel = createChannel<ChatChunk>()
      const userMessageId = input.userMessageId ?? newId()
      const assistantMessageId = input.assistantMessageId ?? newId()
      const { conversationId } = input

      // Only one turn at a time per pi process (the turn is refused, not queued).
      if (active) {
        channel.push({ type: 'error', content: translate('desktop.chat.busy') })
        channel.push({ type: 'final' })
        channel.close()
        return channel.iterable()
      }

      const translator = createTranslator()
      const turn: ActiveTurn = {
        conversationId,
        translator,
        timers: new Set(),
        emit: () => {},
        finish: async () => {},
      }
      active = turn
      let state: TurnState = newTurn()
      let unsubscribe = () => {}
      let unsubscribeExit = () => {}
      // Set once pi is on this conversation's session (only with the `session` dependency).
      let sessionTurn: SessionTurn | null = null

      /** Fold a chunk into the persisted-turn state and send it to the consumer. */
      const emit = (chunk: ChatChunk) => {
        state = reduceChunk(state, chunk)
        channel.push(chunk)
      }
      turn.emit = emit

      /** End of turn: release the single-turn lock, persist what was produced, then close the stream. */
      const finish = async () => {
        if (active !== turn) return
        turn.timers.forEach(clearTimeout)
        unsubscribe()
        unsubscribeExit()
        active = null
        // Remember which pi entry this turn's prompt became (before the stream closes, and awaited
        // by the next turn through `recording`).
        recording = sessionTurn ? sessionTurn.recordEntry() : Promise.resolve()
        // pi can end without closing its cards (crash, forced stop): never store one that still asks.
        const closed = state.segments.map((s) =>
          s.kind === 'elicitation' && s.status === 'pending' ? { ...s, status: 'expired' as const } : s,
        )
        const segments = withErrorText(segmentsForPersist(closed), state.error, translate)
        if (segments.length > 0) {
          // Await the write BEFORE closing the stream: the chat view re-reads the history when the
          // stream ends, and with the shell adapter the write is an IPC round trip. A failed write
          // must not leave the stream open, so it is only swallowed here (the turn text was shown).
          await conversations
            .upsertMessage(conversationId, {
              id: assistantMessageId,
              role: 'assistant',
              content: plainText(segments),
              timeline: segments,
            })
            .catch(() => {})
          // Kept with the chat so the context meter is there when the chat is reopened. Same condition as
          // the message above, and before the stream closes, for the same reason.
          if (state.contextBudget) {
            await conversations.updateMetadata(conversationId, { [CONTEXT_METADATA_KEY]: state.contextBudget }).catch(() => {})
          }
        }
        await recording
        channel.close()
      }

      turn.finish = finish

      // The consumer left early or the caller aborted: stop pi; the turn finishes when pi settles.
      const iterable = channel.iterable(() => void stop())
      signal?.addEventListener('abort', () => void stop(), { once: true })

      // From now on pi records belong to this turn (the prompt is sent below).
      unsubscribe = client.subscribe((record: PiRecord) => {
        const result = translator.push(record)
        // A provider 400 on a turn with images most likely means the model takes no images.
        const hadImages = Boolean(input.images?.length)
        result.chunks.forEach((chunk) => emit(withImageHint(chunk, hadImages, translate('desktop.chat.imageRejected'))))
        for (const reply of result.replies) void client.send(reply).catch(() => {})
        // pi does not announce a dialog timeout, so each approval card gets a local timer.
        for (const chunk of result.chunks) {
          const ev = chunk.type === 'tool_event' ? (chunk.event as Record<string, unknown> | undefined) : undefined
          if (ev?.type === 'mcp_elicitation' && typeof ev.expires_at === 'number') {
            const id = String(ev.id)
            const timer = setTimeout(
              () => {
                turn.timers.delete(timer)
                const expired = translator.expire(id)
                if (expired) emit(expired)
              },
              Math.max(0, ev.expires_at * 1000 - Date.now()),
            )
            turn.timers.add(timer)
          }
        }
        if (result.settled) void finish()
      })

      // pi died mid-turn: end with whatever arrived so the UI does not wait forever.
      unsubscribeExit = client.onProcessExit(() => {
        piConversationId = null
        emit({ type: 'error', content: translate('desktop.chat.piStopped') })
        emit({ type: 'final' })
        void finish()
      })

      void (async () => {
        emit({ type: 'turn_started', user_message_id: userMessageId, assistant_message_id: assistantMessageId })
        // Not awaited (the turn must start now); the shell queue keeps it ahead of the assistant write.
        const userWrite = conversations
          .upsertMessage(conversationId, {
            id: userMessageId,
            role: 'user',
            content: input.prompt,
            ...(input.attachments?.length ? { attachments: input.attachments } : {}),
          })
          .catch(() => {})
        // Mirror upload bytes into the files adapter (index-aligned with `images`) so the dock can
        // preview/download them this session (docs/piano-fase-5-dock.md T2).
        const recordUpload = files?.recordUpload
        if (recordUpload && input.attachments?.length) {
          input.attachments.forEach((ref, i) => {
            const img = input.images?.[i]
            if (!img) return
            const bytes = base64ToBytes(img.data)
            if (bytes) recordUpload(conversationId, ref, bytes)
          })
        }
        try {
          if (session) {
            // The shell must know the prompt before the sync reads the transcript, and the last
            // turn's entry id must be stored.
            await userWrite
            await recording
            sessionTurn = await session.ensureSession(conversationId, userMessageId)
          } else if (piConversationId !== conversationId) {
            // pi holds one session: start a fresh one when the user moved to another conversation.
            await client.request({ type: 'new_session' })
            piConversationId = conversationId
          }
          await applyRuntimeSettings(input)
          const data = await client.request<{ disposition?: string }>({
            type: 'prompt',
            message: promptWithAttachments(input.prompt, input.attachments, sessionTurn?.sessionRoot),
            // pi's inline attachments are images only (see `RunTurnInput.images`).
            ...(input.images?.length ? { images: input.images.map((i) => ({ type: 'image', ...i })) } : {}),
          })
          // "handled": an extension consumed the prompt, so no run starts and no agent_settled comes.
          if (data?.disposition === 'handled') {
            emit({ type: 'final' })
            void finish()
          }
        } catch (err) {
          // Rejected before the run started (no model, pi gone): show it as a provider-style error.
          // Without the permission check the shell lets no prompt through: say it in words.
          const reason = err instanceof PermissionError ? translate(`desktop.permissions.errors.${err.code}`) : String(err instanceof Error ? err.message : err)
          emit({
            type: 'llm_error',
            message: translate('desktop.chat.sendFailed', { error: reason }),
          })
          emit({ type: 'final' })
          void finish()
        }
      })()

      return iterable
    },

    stop,

    async answerElicitation(_conversationId: string, elicitationId: string, answer: ElicitationAnswer) {
      if (answer.action === 'respond' || answer.action === 'skip') {
        const answers = answer.action === 'respond' ? answer.answers : null
        // The dialog value is the JSON that `decodeReply` (pi/extensions/aion-ask-utils.ts) reads.
        const value = JSON.stringify(answers ? { answers } : { skipped: true })
        try {
          await client.send({ type: 'extension_ui_response', id: elicitationId, value })
        } catch (err) {
          throw new Error('elicitation_expired', { cause: err })
        }
        const resolved = active?.translator.respond(elicitationId, answers)
        if (resolved) active?.emit(resolved)
        return
      }
      // The option value was produced by the translator, so it says which dialog method it answers.
      const decoded = answer.action === 'accept' ? parseChoice(answer.choice) : null
      try {
        await client.send(buildUiResponse(elicitationId, decoded))
      } catch (err) {
        throw new Error('elicitation_expired', { cause: err })
      }
      // Let the running turn close the card as "answered" instead of sweeping it as "expired" at
      // the end of the turn (pi never confirms a dialog by itself).
      if (answer.action === 'accept' && active) {
        const resolved = active.translator.answer(elicitationId, answer.choice)
        if (resolved) active.emit(resolved)
      }
    },

    async planCommand(conversationId: string, cmd: PlanCommand): Promise<ChatChunk[]> {
      // Refused, not queued: a command during a run would race the extension's state.
      if (active) throw new Error('plan_busy')
      // Put pi on this conversation first, as runTurn does (the plan lives in the pi session).
      if (session) {
        // No prompt follows, so the "current user message" id is a placeholder that matches nothing.
        await session.ensureSession(conversationId, '__plan-command__')
      } else if (piConversationId !== conversationId) {
        await client.request({ type: 'new_session' })
        piConversationId = conversationId
      }
      // The widget record arrives as an event around the command's response: collect it meanwhile.
      const translator = createTranslator()
      const collected: ChatChunk[] = []
      const unsubscribe = client.subscribe((record: PiRecord) => {
        collected.push(...translator.push(record).chunks)
      })
      try {
        const message = cmd.type === 'discard' ? '/aion-plan discard' : `/aion-plan update ${JSON.stringify(cmd.steps)}`
        await client.request({ type: 'prompt', message })
      } finally {
        unsubscribe()
      }
      return collected.filter((c) => c.type === 'plan_execution' || c.type === 'orchestration_plan_pending')
    },

    // One process, one turn: whatever the conversation, a running turn blocks the next one.
    busyReason: async () => (active ? translate('desktop.chat.busy') : null),

    isStreaming: (conversationId) => active?.conversationId === conversationId,

    activeConversationIds: () => (active ? [active.conversationId] : []),
  }
}
