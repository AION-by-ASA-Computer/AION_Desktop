/**
 * Runs one streamed text request of the shell (`src-tauri/src/agent_writer.rs` and `command_explainer.rs`).
 *
 * Role: gives the request an id (the handle to stop it), joins the pieces that arrive on the IPC channel into
 * the text so far, and turns the abort signal into the cancel command.
 * Used by: the shell adapters `agent-writer.ts` and `permissions.ts`.
 */
import { Channel } from '@tauri-apps/api/core'
import { AgentWriterError } from '@/data/agent-writer'
import { randomUUID } from '@/lib/uuid'
import type { WriterEvent } from './ipc'

/**
 * @param start sends the command that writes the text; resolves with the complete one
 * @param stop sends the command that cancels a request by id
 * @throws {AgentWriterError}
 */
export async function streamWriterText(
  start: (requestId: string, events: Channel<WriterEvent>) => Promise<string>,
  stop: (requestId: string) => Promise<void>,
  { signal, onText }: { signal: AbortSignal; onText: (text: string) => void },
): Promise<string> {
  if (signal.aborted) throw new AgentWriterError('writer_cancelled')
  const requestId = randomUUID()
  // Best effort: when the request is already over there is nothing left to stop.
  const cancel = () => void stop(requestId).catch(() => {})
  let text = ''
  // The channel and the answer of the command travel apart, so a late piece can follow the final text.
  let over = false
  const events = new Channel<WriterEvent>()
  events.onmessage = (event) => {
    if (over) return
    // Still writing after an abort: the first cancel reached the shell before the request was registered.
    if (signal.aborted) return cancel()
    text = event.type === 'delta' ? text + event.text : ''
    onText(text)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await start(requestId, events)
  } finally {
    over = true
    signal.removeEventListener('abort', cancel)
  }
}
