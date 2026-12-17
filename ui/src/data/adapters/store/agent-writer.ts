/**
 * `agentWriter` port outside the desktop app (plain browser, tests): there is no pi to run, so it always fails
 * with `writer_unavailable`. The editor normally never gets here, because without pi there is no model to use.
 */
import { AgentWriterError, type AgentWriterPort } from '@/data/agent-writer'

/** Create the stand-in adapter. */
export function createUnavailableAgentWriter(): AgentWriterPort {
  return { improve: () => Promise.reject(new AgentWriterError('writer_unavailable')) }
}
