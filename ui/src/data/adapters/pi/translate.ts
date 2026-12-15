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

/** Content block of a pi message (only the parts we read). */
type Block = { type?: string; text?: string; thinking?: string }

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

/** Create a translator; call once per turn (it tracks step numbers and open approval cards). */
export function createTranslator(): Translator {
  let step = 0
  // Ids of approval cards still waiting for an answer: closed when the turn ends.
  const openCards = new Set<string>()
  // Per assistant message: did deltas already carry the text? If not, `message_end` is the only source.
  let streamedText = false
  let streamedThinking = false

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
