/**
 * `agentWriter` port on the Tauri shell: one `agent_improve_instructions` command per request, streamed and
 * stopped by `writer-stream.ts`.
 *
 * Used by: the composition root (`data/index.ts`) inside the app.
 */
import type { AgentWriterPort } from '@/data/agent-writer'
import { agentImproveCancel, agentImproveInstructions } from './ipc'
import { streamWriterText } from './writer-stream'

/** Create the shell adapter. */
export function createShellAgentWriter(): AgentWriterPort {
  return {
    improve: (input, options) => streamWriterText((id, events) => agentImproveInstructions(id, input, events), agentImproveCancel, options),
  }
}
