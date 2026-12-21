/**
 * Port `agentWriter`: rewrites the draft of an agent's instructions with a model ("Improve with AI").
 *
 * Role: the agent editor hands over what the user typed and gets back a complete prompt for the agent. Nothing
 * is stored here: the editor shows the text and the user decides whether to keep it. In the app the work is done
 * by a short-lived pi process of its own (`src-tauri/src/agent_writer.rs`), so it never touches the chats.
 * Used by: `useInstructionsWriter`.
 */

/** What the model gets: the draft, plus name and description of the agent as context. */
export interface AgentWriterInput {
  /** What is written: an agent's instructions (default) or the prompt of an automation. */
  kind?: 'agent' | 'automation'
  /** Model slug `provider/modelId`, as listed by the `models` port. */
  model: string
  name: string
  description: string
  /** The draft to rewrite; must not be blank. */
  instructions: string
}

/** Reasons a request can end without a text. All but `writer_unavailable` come from the shell. */
export type AgentWriterErrorCode =
  | 'writer_invalid'
  | 'writer_busy'
  | 'writer_cancelled'
  | 'writer_timeout'
  | 'writer_failed'
  /** Outside the desktop app there is no pi to run. */
  | 'writer_unavailable'

/** Failure of a rewrite the UI can explain. */
export class AgentWriterError extends Error {
  /** Machine-readable reason, so the UI can show a translated message. */
  readonly code: AgentWriterErrorCode
  /** For `writer_failed`: what the provider or pi said. Not translated. */
  readonly detail?: string
  constructor(code: AgentWriterErrorCode, detail?: string) {
    super(code)
    this.name = 'AgentWriterError'
    this.code = code
    this.detail = detail
  }
}

/** Port `agentWriter`. One request at a time: a second one fails with `writer_busy`. */
export interface AgentWriterPort {
  /**
   * Rewrite the draft and return the complete text.
   *
   * @param options.signal aborting it stops the model; the promise then rejects with `writer_cancelled`
   * @param options.onText called while the model writes with ALL the text so far. It can get shorter: after a
   *   temporary error the model starts again from an empty text.
   * @throws {AgentWriterError}
   */
  improve(input: AgentWriterInput, options: { signal: AbortSignal; onText: (text: string) => void }): Promise<string>
}
