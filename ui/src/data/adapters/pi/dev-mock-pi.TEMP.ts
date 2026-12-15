/**
 * TEMPORARY dev-only simulated pi for the Phase 4 visual check (removed before the phase ends).
 *
 * Role: a plain browser has no Tauri, so there is no pi. This transport answers pi commands and
 * streams scripted records depending on keywords in the prompt, so the real `createPiChat` adapter
 * and the whole chat UI can be exercised: reasoning, tool calls, an approval card, markdown with
 * code and mermaid, a long stream that can be stopped. Activated by `?mock=1` in dev builds only.
 */
import type { PiCommand, PiExit, PiRecord } from './client'
import type { PiTransport } from './transport'

const MD = `Here is a **markdown** answer with a list:

- first item
- second item with \`inline code\`

\`\`\`ts
export function add(a: number, b: number): number {
  return a + b
}
\`\`\`

And a diagram:

\`\`\`mermaid
graph TD
  A[User] --> B[Chat]
  B --> C[pi]
\`\`\`
`

export function createDevMockPi(): PiTransport {
  const handlers = new Set<(r: PiRecord) => void>()
  const exits = new Set<(e: PiExit) => void>()
  let timers: number[] = []
  let aborted = false
  const emit = (r: PiRecord) => handlers.forEach((h) => h(r))
  const later = (ms: number, fn: () => void) => void timers.push(window.setTimeout(fn, ms))
  const delta = (d: string): PiRecord => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: d } })
  const think = (d: string): PiRecord => ({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: d } })
  const start: PiRecord = { type: 'message_start', message: { role: 'assistant', content: [] } }
  const end = (text: string): PiRecord => ({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } })
  const settle = (): PiRecord => ({ type: 'agent_settled', aborted })

  /** Play records one by one with a delay between them. */
  const play = (records: PiRecord[], gap = 60) => records.forEach((r, i) => later(30 + i * gap, () => !aborted && emit(r)))

  const chunks = (text: string, n = 6) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) ?? []

  function run(message: string) {
    aborted = false
    const m = message.toLowerCase()
    if (m.includes('hold')) {
      // Long stream that only ends through "stop".
      const long = chunks('This answer keeps streaming so that the stop button can be tested. '.repeat(30), 8)
      play([{ type: 'agent_start' }, start, ...long.map(delta)], 120)
      return
    }
    if (m.includes('approval')) {
      play([
        { type: 'agent_start' },
        start,
        delta('I need your approval to continue.'),
        end('I need your approval to continue.'),
        { type: 'extension_ui_request', id: 'ui1', method: 'confirm', title: 'Run the command `rm -rf build/`?', timeout: 600000 },
      ], 80)
      // The turn settles after the user answers (see `send`).
      return
    }
    if (m.includes('tool')) {
      play([
        { type: 'agent_start' },
        start,
        ...chunks('Let me look at the repository first to decide.', 8).map(think),
        { type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'ls -la' } },
        { type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', result: { content: [{ type: 'text', text: 'total 8\nREADME.md\nsrc' }] } },
        end(''),
        start,
        ...chunks('The folder has a README and a src directory.', 6).map(delta),
        end('The folder has a README and a src directory.'),
        settle(),
      ])
      return
    }
    if (m.includes('markdown') || m.includes('mermaid') || m.includes('code')) {
      play([{ type: 'agent_start' }, start, ...chunks(MD, 14).map(delta), end(MD), settle()], 40)
      return
    }
    // Default: short reasoning + answer.
    const answer = 'Ciao! This is a simulated answer from the dev mock, streamed in small pieces.'
    play([
      { type: 'agent_start' },
      start,
      ...chunks('The user greets me, I answer politely.', 8).map(think),
      ...chunks(answer, 5).map(delta),
      end(answer),
      settle(),
    ])
  }

  return {
    subscribe: (h) => (handlers.add(h), () => handlers.delete(h)),
    onProcessExit: (h) => (exits.add(h), () => exits.delete(h)),
    async request<T>(cmd: PiCommand) {
      switch (cmd.type) {
        case 'get_available_models':
          return { models: [
            { provider: 'anthropic', id: 'claude-x', name: 'Claude X' },
            { provider: 'openai', id: 'gpt-x', name: 'GPT X' },
          ] } as T
        case 'get_state':
          return { model: { provider: 'anthropic', id: 'claude-x' } } as T
        case 'prompt':
          run(String((cmd as { message?: string }).message ?? ''))
          return { disposition: 'started' } as T
        case 'abort':
          aborted = true
          timers.forEach(clearTimeout)
          timers = []
          later(20, () => emit(settle()))
          return {} as T
        default:
          return {} as T
      }
    },
    async send(cmd: PiCommand) {
      // The approval answer lets the paused turn finish.
      if (cmd.type === 'extension_ui_response') {
        later(100, () => {
          emit(start)
          emit(delta('Approved, continuing.'))
          emit(end('Approved, continuing.'))
          emit(settle())
        })
      }
    },
  }
}
