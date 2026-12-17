/**
 * `agentWriter` port on the Tauri shell: one `agent_improve_instructions` command per request.
 *
 * Role: gives each request an id (the handle to stop it), joins the pieces that arrive on the IPC channel into
 * the text so far, and turns the abort signal into `agent_improve_cancel`.
 * Used by: the composition root (`data/index.ts`) inside the app.
 */
import { Channel } from '@tauri-apps/api/core'
import { AgentWriterError, type AgentWriterPort } from '@/data/agent-writer'
import { randomUUID } from '@/lib/uuid'
import { agentImproveCancel, agentImproveInstructions, type WriterEvent } from './ipc'

/** Create the shell adapter. */
export function createShellAgentWriter(): AgentWriterPort {
  return {
    async improve(input, { signal, onText }) {
      if (signal.aborted) throw new AgentWriterError('writer_cancelled')
      const requestId = randomUUID()
      // Best effort: when the request is already over there is nothing left to stop.
      const cancel = () => void agentImproveCancel(requestId).catch(() => {})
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
        return await agentImproveInstructions(requestId, input, events)
      } finally {
        over = true
        signal.removeEventListener('abort', cancel)
      }
    },
  }
}
