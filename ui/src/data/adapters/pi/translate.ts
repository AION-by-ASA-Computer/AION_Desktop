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
import type { ChatChunk } from '@/domain/sse/types'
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
 * Question the `aion-mcp` extension asks before an MCP tool that is not declared read-only runs
 * (`pi/extensions/aion-mcp.ts`): title `Run <tool> on <server>?` then the arguments as JSON, with exactly
 * these three options. The option strings are also the values pi gets back, so they never change here: only
 * the labels the user reads are translated.
 */
const MCP_ASK_TITLE = /^Run (\S+) on (\S+)\?\n([\s\S]*)$/
const MCP_ASK_OPTIONS: Record<string, string> = {
  'Allow once': 'desktop.mcp.allowOnce',
  'Always allow for this agent': 'desktop.mcp.allowAlways',
  Deny: 'desktop.mcp.deny',
}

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
          const text = resultText(record.result)
          out.chunks.push({
            type: 'tool_event',
            event: record.isError
              ? { type: 'tool_error', id: record.toolCallId, name: record.toolName, error: text || 'Tool failed' }
              : { type: 'tool_end', id: record.toolCallId, name: record.toolName, output: text },
          })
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

/**
 * Map an `extension_ui_request` to an approval card (confirm/select), a status line (notify) or
 * an automatic cancel (input/editor, which the phase 0 UI cannot show). Other methods
 * (setStatus, setWidget, ...) are fire-and-forget and ignored.
 */
function translateUiRequest(record: PiRecord, out: TranslateResult, openCards: Set<string>): void {
  const id = String(record.id ?? '')
  const method = String(record.method ?? '')
  const title = typeof record.title === 'string' ? record.title : undefined

  // The MCP tool question becomes a card naming the server and the tool, with the arguments shown as code.
  const mcp = method === 'select' && title ? MCP_ASK_TITLE.exec(title) : null
  const rawOptions = Array.isArray(record.options) ? (record.options as unknown[]).map(String) : []
  const isMcpAsk = mcp !== null && rawOptions.length === 3 && rawOptions.every((o) => o in MCP_ASK_OPTIONS)

  if (isMcpAsk && mcp) {
    openCards.add(id)
    const args = mcp[3].trim()
    out.chunks.push({
      type: 'tool_event',
      event: {
        type: 'mcp_elicitation',
        id,
        // Pi's name for the server is `plugin_<plugin>_<server>`: the prefix says nothing to the user.
        server: mcp[2].replace(/^plugin_/, ''),
        tool_name: mcp[1],
        message: args && args !== '{}' ? '````json\n' + args + '\n````' : undefined,
        options: rawOptions.map((opt) => ({ value: encodeChoice('select', !DENY_LABEL.test(opt), opt), label: t(MCP_ASK_OPTIONS[opt]) })),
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
        : (Array.isArray(record.options) ? (record.options as unknown[]).map(String) : []).map((opt) => ({
            value: encodeChoice('select', !DENY_LABEL.test(opt), opt),
            label: opt,
          }))
    const timeoutMs = typeof record.timeout === 'number' ? record.timeout : undefined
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
        // Unix seconds, like the AION server sends; pi resolves the dialog itself at the timeout.
        expires_at: timeoutMs ? Math.floor(Date.now() / 1000 + timeoutMs / 1000) : undefined,
      },
    })
  } else if (method === 'notify') {
    if (typeof record.message === 'string') out.chunks.push({ type: 'turn_status', message: record.message })
  } else if (method === 'input' || method === 'editor') {
    // Not supported yet: cancelling unblocks the extension instead of hanging the run.
    console.warn(`[pi] extension_ui_request "${method}" is not supported in the desktop UI; cancelled`)
    out.replies.push(buildUiResponse(id, null))
  }
}
