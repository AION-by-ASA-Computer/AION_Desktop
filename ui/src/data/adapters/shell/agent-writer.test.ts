// @vitest-environment happy-dom
/**
 * Tests of the shell `agentWriter` adapter against a mocked Tauri IPC: argument names of the two commands (Tauri
 * rejects a call whose keys differ from the Rust parameters), joining of the pieces, stop and error mapping.
 */
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import type { Channel } from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentWriterError } from '@/data/agent-writer'
import { createShellAgentWriter } from './agent-writer'
import type { WriterEvent } from './ipc'

afterEach(() => clearMocks())

const input = { model: 'p/m', name: 'Mail', description: 'Writes mail', instructions: 'help me' }

/** Arguments of `agent_improve_instructions` as the shell receives them. */
interface ImproveArgs {
  requestId: string
  input: unknown
  onEvent: Channel<WriterEvent>
}

/** Mock the shell: `improve` plays the part of the Rust command; cancelled request ids are collected. */
function mockShell(improve: (args: ImproveArgs) => unknown): string[] {
  const cancelled: string[] = []
  mockIPC((cmd, payload) => {
    if (cmd === 'agent_improve_instructions') return improve(payload as unknown as ImproveArgs)
    if (cmd === 'agent_improve_cancel') cancelled.push((payload as { requestId: string }).requestId)
    return null
  })
  return cancelled
}

describe('shell agentWriter', () => {
  /** Scenario: the pieces are reported as the whole text so far, a retry empties it, the answer is the command's. */
  it('sends the draft under input and reports the text so far', async () => {
    const seen: string[] = []
    let args: ImproveArgs | null = null
    mockShell((a) => {
      args = a
      for (const event of [{ type: 'delta', text: 'You ' }, { type: 'reset' }, { type: 'delta', text: 'You are' }, { type: 'delta', text: ' kind' }] as WriterEvent[]) a.onEvent.onmessage(event)
      return 'You are kind.'
    })
    const text = await createShellAgentWriter().improve(input, { signal: new AbortController().signal, onText: (t) => seen.push(t) })
    expect(text).toBe('You are kind.')
    expect(seen).toEqual(['You ', '', 'You are', 'You are kind'])
    expect(args!.input).toEqual(input)
    // A piece overtaken by the answer must not reach the editor any more.
    args!.onEvent.onmessage({ type: 'delta', text: ' late' })
    expect(seen).toHaveLength(4)
  })

  /** Scenario: aborting cancels this very request; a request registered late is cancelled again at its first piece. */
  it('cancels the request on abort', async () => {
    let args: ImproveArgs | null = null
    let reject!: (err: unknown) => void
    const cancelled = mockShell((a) => {
      args = a
      return new Promise((_, no) => (reject = no))
    })
    const controller = new AbortController()
    const onText = vi.fn()
    const result = createShellAgentWriter().improve(input, { signal: controller.signal, onText })
    await vi.waitFor(() => expect(args).not.toBeNull())
    controller.abort()
    args!.onEvent.onmessage({ type: 'delta', text: 'too late' })
    reject({ code: 'writer_cancelled', message: 'stopped by the user' })
    await expect(result).rejects.toMatchObject({ code: 'writer_cancelled' })
    expect(cancelled).toEqual([args!.requestId, args!.requestId])
    expect(onText).not.toHaveBeenCalled()
  })

  /** Scenario: the provider refuses the request; code and reason reach the UI in a typed error. */
  it('maps shell failures to AgentWriterError', async () => {
    mockShell(() => Promise.reject({ code: 'writer_failed', message: '401 bad key' }))
    const err = await createShellAgentWriter().improve(input, { signal: new AbortController().signal, onText: () => {} }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AgentWriterError)
    expect(err).toMatchObject({ code: 'writer_failed', detail: '401 bad key' })
  })
})
