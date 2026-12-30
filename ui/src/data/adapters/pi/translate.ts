/**
 * Translator from pi RPC records to chat-ui stream chunks.
 *
 * Role: chat-ui's `reduceChunk` (`domain/sse/reducer.ts`, copied from the vendor) consumes `ChatChunk`s produced by the
 * AION server. pi speaks a different event vocabulary (docs: pi/bin/pi/docs/json.md and
 * rpc-extension-ui.md). This module maps one to the other so messages, tool cards, reasoning and
 * approval cards render unchanged. It is pure (no IPC, no React): the caller feeds records in and
 * gets chunks, side-effect replies and a "turn settled" flag back, which keeps it unit-testable
 * with recorded fixtures. Used by `chat.ts` (the `chat` port on pi).
 */
import { t } from '@/i18n/i18n-store'
import { visibleText } from '@/chat/lib/visible-text'
import { PERMISSION_CHOICES, type PermissionRequest } from '@/domain/permissions'
import { ASK_USER_TOOL, parseQuestions, parseQuestionTitle, QUESTION_TITLE, type QuestionAnswer } from '@/domain/questions'
import type { ChatChunk, PlanExecutionState } from '@/domain/sse/types'
import type { PiCommand, PiRecord } from './client'

/** What one pi record produced. */
export interface TranslateResult {
  /** Chunks to feed to `reduceChunk`, in order. */
  chunks: ChatChunk[]
  /** Commands to send back to pi right away (for example cancelling an unsupported dialog). */
  replies: PiCommand[]
  /** True once pi will not continue on its own (`agent_settled`): the turn is over. */
  settled: boolean
}

/** Stateful translator for one turn. */
export interface Translator {
  /** Translate one pi record (records unrelated to the turn yield an empty result). */
  push(record: PiRecord): TranslateResult
  /**
   * The user answered an approval card. Closes it as answered so the end-of-turn sweep does not
   * mark it "expired" (chat-ui would then show an answered card as unanswered).
   *
   * @returns the chunk to apply, or null when the card is not open (already closed)
   */
  answer(id: string, choice: string): ChatChunk | null
  /**
   * The user answered the agent's questions, or skipped them (`null`). Closes the card like {@link answer}.
   *
   * @returns the chunk to apply, or null when the card is not open (already closed)
   */
  respond(id: string, answers: QuestionAnswer[] | null): ChatChunk | null
  /** A card's timeout elapsed without an answer. Returns the chunk to apply, or null if closed. */
  expire(id: string): ChatChunk | null
}

/** Server name shown on approval cards raised by pi extensions. */
export const PI_ELICITATION_SERVER = 'pi'

/** Option values on approval cards: `<ALLOW|DENY>:<method>[:<payload>]` (see {@link parseChoice}). */
const CHOICE_SEPARATOR = ':'

/** Option labels that mean "refuse"; chat-ui decides granted/denied from a `DENY` value prefix. */
const DENY_LABEL = /^(deny|block|no|reject|refuse|cancel|don't|do not|nega|blocca|rifiuta)/i

/**
 * Title prefix of the question the `aion-permissions` extension asks before a tool runs; the rest of the
 * title is the JSON description built by the shell (`Details` in `src-tauri/src/permissions/mod.rs`).
 */
const PERMISSION_TITLE = 'aion-permission:'

/**
 * Reads the description of a permission question.
 *
 * @param options the answers pi accepts: they must be the ones described, or a button would lie
 * @returns null when it cannot be trusted; the caller then refuses the request instead of showing half of it
 */
function parsePermission(title: string, options: string[]): PermissionRequest | null {
  try {
    const r = JSON.parse(title.slice(PERMISSION_TITLE.length)) as PermissionRequest
    const known = options.length > 0 && options.every((o, i) => o === r.options[i] && (PERMISSION_CHOICES as readonly string[]).includes(o))
    if (!known || options.length !== r.options.length || !Array.isArray(r.warnings)) return null
    // What is being approved must be there to be read.
    if (r.kind === 'command') {
      // The description is optional, but it must never be something the card cannot print.
      const readable = r.description === undefined || typeof r.description === 'string'
      return typeof r.command === 'string' && readable ? r : null
    }
    if (r.kind === 'path' || r.kind === 'locked') return typeof r.path === 'string' ? r : null
    if (r.kind === 'apply') return typeof r.path === 'string' && typeof r.source === 'string' ? r : null
    if (r.kind === 'packages') {
      const list = r.packages
      return Array.isArray(list) && list.length > 0 && list.every((p) => typeof p === 'string') ? r : null
    }
    // `tool` is the only remaining kind (MCP tools of an unknown server arrive as `tool` too).
    return r.kind === 'tool' && typeof r.tool === 'string' ? r : null
  } catch {
    return null
  }
}

/** Last part of a path of any system, for the label of the "this folder" button. */
const folderName = (path = '') => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** Content block of a pi message (only the parts we read). */
type Block = { type?: string; text?: string; thinking?: string }

/**
 * pi's file-writing tools (verified against the pi 1.10.0 binary in `pi/version.json`): the only
 * tools that synthesize dock artifacts (docs/piano-fase-5-dock.md T3). `multiedit` is listed for
 * forward-compat; the shipped binary registers `write` and `edit`.
 */
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit'])

/**
 * Normalize a write/edit `path` argument to a workspace-relative stored path, or null when the
 * path is unusable (empty, absolute, or traversing with `..`). The files adapter derives the
 * `workspace/` listing from the same normalization, so ledger and artifacts always agree.
 */
function normalizeWorkspacePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const rel = raw.replace(/\\/g, '/').replace(/^\.\/+/, '').trim()
  if (!rel || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return null // absolute: outside the workspace contract
  if (rel.split('/').some((s) => s === '..')) return null
  return `workspace/${rel}`
}

/** Coarse artifact `type` from the file extension (drives icon/label in the dock; 'text' fallback). */
function artifactTypeFor(relativePath: string): string {
  const name = relativePath.split('/').filter(Boolean).pop() ?? ''
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return ext || 'text'
}

/** Concatenate the text of tool result content blocks. */
function resultText(result: unknown): string {
  const content = (result as { content?: Block[] } | undefined)?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

/** Decoded answer of an approval card, ready to become an `extension_ui_response`. */
export interface ElicitationAnswer {
  method: 'confirm' | 'select'
  allow: boolean
  /** The selected option string (select only). */
  value?: string
}

/**
 * Encode one answer option into the string chat-ui sends back on click.
 *
 * @param allow whether choosing it grants the request (decides the `ALLOW`/`DENY` prefix)
 */
export function encodeChoice(method: 'confirm' | 'select', allow: boolean, payload?: string): string {
  const head = `${allow ? 'ALLOW' : 'DENY'}${CHOICE_SEPARATOR}${method}`
  return payload === undefined ? head : `${head}${CHOICE_SEPARATOR}${payload}`
}

/** Inverse of {@link encodeChoice}; returns null for a value we did not produce. */
export function parseChoice(choice: string): ElicitationAnswer | null {
  const [verdict, method, ...rest] = choice.split(CHOICE_SEPARATOR)
  if ((verdict !== 'ALLOW' && verdict !== 'DENY') || (method !== 'confirm' && method !== 'select')) return null
  return { method, allow: verdict === 'ALLOW', value: rest.length ? rest.join(CHOICE_SEPARATOR) : undefined }
}

/**
 * Build the pi `extension_ui_response` matching a decoded answer.
 *
 * @param id the id of the `extension_ui_request` being answered
 * @param answer decoded answer, or null to cancel the dialog
 */
export function buildUiResponse(id: string, answer: ElicitationAnswer | null): PiCommand {
  if (!answer) return { type: 'extension_ui_response', id, cancelled: true }
  if (answer.method === 'confirm') return { type: 'extension_ui_response', id, confirmed: answer.allow }
  return answer.allow ? { type: 'extension_ui_response', id, value: answer.value } : { type: 'extension_ui_response', id, cancelled: true }
}

/** One in-flight write/edit call awaiting its successful end (artifact synthesis, T3). */
interface WriteCall {
  path: string | null
  /** Full file content, available on `write` args (edit has none: the artifact is path-only). */
  content?: string
}

/** Create a translator; call once per turn (it tracks step numbers and open approval cards). */
export function createTranslator(): Translator {
  let step = 0
  // Ids of approval cards still waiting for an answer: closed when the turn ends.
  const openCards = new Set<string>()
  // Per assistant message: did deltas already carry the text? If not, `message_end` is the only source.
  let streamedText = false
  let streamedThinking = false
  // Write/edit calls seen this turn (toolCallId -> args we need to synthesize the artifact at end).
  const writeCalls = new Map<string, WriteCall>()

  return {
    answer(id, choice) {
      if (!openCards.delete(id)) return null
      return { type: 'tool_event', event: { type: 'mcp_elicitation_resolved', id, status: 'answered', choice } }
    },
    respond(id, answers) {
      if (!openCards.delete(id)) return null
      const status = answers ? 'answered' : 'declined'
      return { type: 'tool_event', event: { type: 'mcp_elicitation_resolved', id, status, ...(answers ? { answers } : {}) } }
    },
    expire(id) {
      if (!openCards.delete(id)) return null
      return { type: 'tool_event', event: { type: 'mcp_elicitation_resolved', id, status: 'expired' } }
    },
    push(record) {
      const out: TranslateResult = { chunks: [], replies: [], settled: false }
      const message = record.message as { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } | undefined

      switch (record.type) {
        case 'message_start': {
          if (message?.role !== 'assistant') break
          // Each assistant message is one LLM call of the agent loop = one chat-ui "step".
          step += 1
          streamedText = false
          streamedThinking = false
          out.chunks.push({ type: 'llm_step', step })
          break
        }

        case 'message_update': {
          const ev = record.assistantMessageEvent as { type?: string; delta?: string } | undefined
          if (ev?.type === 'text_delta' && ev.delta) {
            streamedText = true
            out.chunks.push({ type: 'token', content: ev.delta })
          } else if (ev?.type === 'thinking_delta' && ev.delta) {
            streamedThinking = true
            out.chunks.push({ type: 'reasoning', reasoning: ev.delta })
          }
          // toolcall_* are ignored on purpose: the card appears at tool_execution_start.
          break
        }

        case 'message_end': {
          if (message?.role !== 'assistant') break
          // Providers that do not stream: message_end carries the complete text.
          const blocks = Array.isArray(message.content) ? (message.content as Block[]) : []
          if (!streamedThinking) {
            for (const b of blocks) if (b.type === 'thinking' && b.thinking) out.chunks.push({ type: 'reasoning', reasoning: b.thinking })
          }
          if (!streamedText) {
            for (const b of blocks) if (b.type === 'text' && b.text) out.chunks.push({ type: 'token', content: b.text })
          }
          if (message.stopReason === 'error') {
            out.chunks.push({ type: 'llm_error', message: message.errorMessage || 'The model request failed.' })
          } else if (message.stopReason === 'length') {
            out.chunks.push({
              type: 'turn_outcome',
              code: 'length',
              message: 'The answer was cut off because the output limit was reached.',
            })
          }
          break
        }

        case 'tool_execution_start': {
          // The question card (or the plan's dialog) already shows this call.
          if (record.toolName === ASK_USER_TOOL) break
          out.chunks.push({
            type: 'tool_event',
            event: { type: 'tool_start', id: record.toolCallId, name: record.toolName, input: record.args },
          })
          // Remember write/edit calls so a successful end can synthesize the dock artifact. No
          // artifact chunks are emitted here on purpose: pi's write/edit `execute()` ignores
          // `_onUpdate` (verified against the binary), so there is nothing to stream, and emitting
          // at start would leave a phantom artifact when the tool then fails (T3 acceptance).
          if (WRITE_TOOLS.has(String(record.toolName).toLowerCase())) {
            const args = (record.args ?? {}) as { path?: unknown; content?: unknown }
            writeCalls.set(String(record.toolCallId), {
              path: normalizeWorkspacePath(args.path),
              content: typeof args.content === 'string' ? args.content : undefined,
            })
          }
          break
        }

        case 'tool_execution_end': {
          if (record.toolName === ASK_USER_TOOL) break
          const text = resultText(record.result)
          out.chunks.push({
            type: 'tool_event',
            event: record.isError
              ? { type: 'tool_error', id: record.toolCallId, name: record.toolName, error: text || 'Tool failed' }
              : { type: 'tool_end', id: record.toolCallId, name: record.toolName, output: text },
          })
          // Inline chart: the `render_chart` tool (`pi/extensions/aion-charts.ts`) returns its normalised
          // payload in `result.details.chart`. The reducer's `chart` event draws it right after the tool
          // step; a failed call (`isError`) carries no payload and only shows the error card above.
          if (record.toolName === 'render_chart' && !record.isError) {
            const chart = (record.result as { details?: { chart?: unknown } } | undefined)?.details?.chart
            if (chart && typeof chart === 'object') {
              out.chunks.push({
                type: 'tool_event',
                event: { type: 'chart', id: String(record.toolCallId), tool_call_id: String(record.toolCallId), chart },
              })
            }
          }
          // Artifact synthesis (docs/piano-fase-5-dock.md T3): a successful write/edit becomes one
          // complete artifact (start + content + end emitted together at the end — the fallback the
          // plan prescribes when pi does not stream partials; failed tools produce nothing).
          // PiRecord fields are `unknown` (open record shape); the map keys are the string ids.
          const toolCallId = String(record.toolCallId)
          const writeCall = writeCalls.get(toolCallId)
          if (writeCall) {
            writeCalls.delete(toolCallId)
            if (!record.isError && writeCall.path) {
              const identifier = record.toolCallId
              const title = writeCall.path.split('/').filter(Boolean).pop() ?? writeCall.path
              out.chunks.push({
                type: 'artifact_start',
                artifact: { identifier, title, type: artifactTypeFor(writeCall.path) },
              })
              // `write` knows its full content (args); `edit` has none, so the artifact is born
              // path-only and the panel renders the file from the chat folder (shell adapter).
              if (writeCall.content !== undefined) {
                out.chunks.push({ type: 'artifact_content', artifact_id: identifier, content: writeCall.content })
              }
              out.chunks.push({ type: 'artifact_end', artifact: { identifier, path: writeCall.path, version: 1 } })
            }
          }
          break
        }

        case 'auto_retry_start': {
          out.chunks.push({
            type: 'turn_status',
            message: `Retrying (attempt ${record.attempt}/${record.maxAttempts}): ${record.errorMessage ?? ''}`.trim(),
          })
          break
        }

        case 'compaction_start':
          out.chunks.push({ type: 'context_compacting', active: true })
          break
        case 'compaction_end':
          out.chunks.push({ type: 'context_compacting', active: false })
          break

        case 'extension_ui_request':
          translateUiRequest(record, out, openCards)
          break

        case 'agent_settled': {
          // pi will not resolve cards that are still open: close them so they stop asking.
          for (const id of openCards) {
            out.chunks.push({ type: 'tool_event', event: { type: 'mcp_elicitation_resolved', id, status: 'expired' } })
          }
          openCards.clear()
          if (record.aborted) out.chunks.push({ type: 'turn_outcome', code: 'aborted', message: 'Stopped.' })
          out.chunks.push({ type: 'final' })
          out.settled = true
          break
        }
      }
      return out
    },
  }
}

/** Widget key under which the `aion-plan` pi extension publishes the Plan Mode snapshot. */
export const PLAN_WIDGET_KEY = 'aion-plan'

/** Widget key under which the `aion-context` pi extension publishes what fills the model's context. */
export const CONTEXT_WIDGET_KEY = 'aion-context'

/** Stable plan id used for the `orchestration_plan_pending` chunk (pi holds one plan per session). */
export const PI_PLAN_ID = 'pi-plan'

/**
 * Translate the `aion-plan` widget (contract v1, see `pi/extensions/aion-plan.ts`) into chunks.
 *
 * - `widgetLines` missing/empty: the extension cleared the plan, so a `plan_execution` with
 *   `status: "none"` is emitted (consumers drop their plan state).
 * - `status: "review"`: an `orchestration_plan_pending` chunk (the shape the vendored reducer and
 *   plan dock already handle) precedes the `plan_execution` chunk.
 * - Any other status: only `plan_execution` (progress of the running plan, or the final `done`).
 * - Invalid JSON or an unknown contract: warns and yields no chunks, leaving the previous state.
 *
 * @param record the raw `extension_ui_request` with `method: "setWidget"`
 * @returns the chunks to apply, in order
 */
export function translatePlanWidget(record: PiRecord): ChatChunk[] {
  const lines = Array.isArray(record.widgetLines) ? (record.widgetLines as unknown[]) : []
  if (lines.length === 0) {
    return [{ type: 'plan_execution', mode: 'normal', status: 'none', steps: [], revision: 0 }]
  }
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(String(lines[0])) as Record<string, unknown>
  } catch {
    console.warn('[pi] aion-plan widget is not valid JSON; ignored')
    return []
  }
  const mode = payload?.mode
  const status = payload?.status
  const validMode = mode === 'plan' || mode === 'execute' || mode === 'normal'
  const validStatus = status === 'review' || status === 'executing' || status === 'done'
  if (!payload || payload.v !== 1 || !validMode || !validStatus || !Array.isArray(payload.steps)) {
    console.warn('[pi] aion-plan widget has an unexpected shape; ignored')
    return []
  }
  const steps = (payload.steps as Record<string, unknown>[]).map((s, i) => ({
    step: typeof s?.step === 'number' ? s.step : i + 1,
    text: String(s?.text ?? ''),
    completed: s?.completed === true,
  }))
  const revision = typeof payload.revision === 'number' ? payload.revision : 0
  const questions = status === 'review' ? parseQuestions(payload.questions) : null
  const snapshot: PlanExecutionState = { mode, status, steps, revision, ...(questions ? { questions } : {}) }
  const chunks: ChatChunk[] = []
  // Without steps there are only questions: nothing to open the plan tab for.
  if (status === 'review' && steps.length > 0) {
    chunks.push({
      type: 'orchestration_plan_pending',
      plan_id: PI_PLAN_ID,
      goal: '',
      plan: { goal: '', tasks: steps.map((s) => ({ id: `step-${s.step}`, title: s.text })) },
      plan_markdown: typeof payload.markdown === 'string' ? payload.markdown : '',
      todos: steps,
      revision,
    })
  }
  chunks.push({ type: 'plan_execution', ...snapshot })
  return chunks
}

/** A finite, non-negative number, or null. */
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/** Reads `[{key, tokens}]`, dropping what is malformed. */
function parseTokenList(raw: unknown): { key: string; tokens: number; items?: unknown }[] {
  if (!Array.isArray(raw)) return []
  return (raw as Record<string, unknown>[]).filter((p) => typeof p?.key === 'string' && count(p.tokens) !== null) as never
}

/**
 * Translate the `aion-context` widget (`ContextPayload` in `pi/extensions/aion-context-utils.ts`) into a
 * `context_budget` chunk. An unreadable or unknown payload yields nothing: the meter keeps its last reading.
 */
export function translateContextWidget(record: PiRecord): ChatChunk[] {
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(String((record.widgetLines as unknown[] | undefined)?.[0])) as Record<string, unknown>
  } catch {
    return []
  }
  const total = count(payload?.total)
  const window = count(payload?.window)
  if (payload?.v !== 1 || total === null || !window) return []
  return [
    {
      type: 'context_budget',
      total,
      max_prompt: window,
      // A window smaller than the reserve has no usable threshold: 0 means "unknown".
      trigger: Math.max(0, window - (count(payload.reserve) ?? 0)),
      message_count: count(payload.messages) ?? 0,
      parts: parseTokenList(payload.parts).map((p) => ({
        key: p.key,
        tokens: p.tokens,
        items: parseTokenList(p.items).map((i) => ({ key: i.key, tokens: i.tokens })),
      })),
    },
  ]
}

/** When a dialog closes, in Unix seconds like the AION server sends; pi resolves it by itself at that time. */
function expiresAt(record: PiRecord): number | undefined {
  return typeof record.timeout === 'number' && record.timeout > 0 ? Math.floor((Date.now() + record.timeout) / 1000) : undefined
}

/**
 * Map an `extension_ui_request` to an approval card (confirm/select), a status line (notify) or
 * an automatic cancel (input/editor, which the UI cannot show). The exception is an `input` titled
 * `aion-question:` (the `ask_user` tool): a question card. `setWidget` with the `aion-plan` key becomes
 * Plan Mode chunks ({@link translatePlanWidget}), with `aion-context` the context reading
 * ({@link translateContextWidget}). Other methods (setStatus, other widgets, ...)
 * are fire-and-forget and ignored.
 */
function translateUiRequest(record: PiRecord, out: TranslateResult, openCards: Set<string>): void {
  const id = String(record.id ?? '')
  const method = String(record.method ?? '')
  const title = typeof record.title === 'string' ? record.title : undefined

  const rawOptions = Array.isArray(record.options) ? (record.options as unknown[]).map(String) : []

  if (method === 'select' && title?.startsWith(PERMISSION_TITLE)) {
    const permission = parsePermission(title, rawOptions)
    if (!permission) {
      // Cancelling means "no": the extension blocks the tool.
      out.replies.push({ type: 'extension_ui_response', id, cancelled: true })
      return
    }
    openCards.add(id)
    out.chunks.push({
      type: 'tool_event',
      event: {
        type: 'mcp_elicitation',
        id,
        server: PI_ELICITATION_SERVER,
        tool_name: permission.tool,
        permission,
        options: permission.options.map((opt) => ({
          value: encodeChoice('select', opt !== 'deny', opt),
          // On a document card "once" replaces the file, after a backup: the button says so.
          label: t(`desktop.permissions.choices.${permission.kind === 'apply' && opt === 'once' ? 'replace' : opt}`, {
            folder: visibleText(folderName(permission.folder)),
          }),
        })),
      },
    })
    return
  }

  if (method === 'input' && title?.startsWith(QUESTION_TITLE)) {
    const questions = parseQuestionTitle(title)
    if (!questions) {
      // Unreadable: cancelling tells the agent to go on without an answer.
      out.replies.push(buildUiResponse(id, null))
      return
    }
    openCards.add(id)
    out.chunks.push({
      type: 'tool_event',
      event: {
        type: 'mcp_elicitation',
        id,
        server: PI_ELICITATION_SERVER,
        tool_name: ASK_USER_TOOL,
        questions,
        options: [],
        expires_at: expiresAt(record),
      },
    })
    return
  }

  if (method === 'confirm' || method === 'select') {
    const options =
      method === 'confirm'
        ? [
            { value: encodeChoice('confirm', true), label: 'Allow' },
            { value: encodeChoice('confirm', false), label: 'Deny' },
          ]
        : rawOptions.map((opt) => ({
            value: encodeChoice('select', !DENY_LABEL.test(opt), opt),
            label: opt,
          }))
    openCards.add(id)
    out.chunks.push({
      type: 'tool_event',
      event: {
        type: 'mcp_elicitation',
        id,
        server: PI_ELICITATION_SERVER,
        tool_name: '',
        title,
        message: typeof record.message === 'string' ? record.message : undefined,
        options,
        expires_at: expiresAt(record),
      },
    })
  } else if (method === 'setWidget') {
    if (record.widgetKey === PLAN_WIDGET_KEY) out.chunks.push(...translatePlanWidget(record))
    else if (record.widgetKey === CONTEXT_WIDGET_KEY) out.chunks.push(...translateContextWidget(record))
  } else if (method === 'notify') {
    if (typeof record.message === 'string') out.chunks.push({ type: 'turn_status', message: record.message })
  } else if (method === 'input' || method === 'editor') {
    // Not supported yet: cancelling unblocks the extension instead of hanging the run.
    console.warn(`[pi] extension_ui_request "${method}" is not supported in the desktop UI; cancelled`)
    out.replies.push(buildUiResponse(id, null))
  }
}
