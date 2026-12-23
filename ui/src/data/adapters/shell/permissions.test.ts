// @vitest-environment happy-dom
/**
 * Test of `explainCommand` of the shell `permissions` adapter against a mocked Tauri IPC: names of the commands
 * and of their arguments. Joining of the pieces and errors are covered by `agent-writer.test.ts` (same helper).
 */
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, describe, expect, it } from 'vitest'
import { createShellPermissions } from './permissions'

afterEach(() => clearMocks())

describe('shell permissions', () => {
  /** Scenario: the user closes the bubble while the model writes: that very request is cancelled. */
  it('explains a command and cancels the same request', async () => {
    const seen: [string, Record<string, unknown>][] = []
    let finish!: (text: string) => void
    mockIPC((cmd, payload) => {
      seen.push([cmd, payload as Record<string, unknown>])
      return cmd === 'permission_explain' ? new Promise((done) => (finish = done)) : null
    })
    const input = { conversationId: 'c1', model: 'p/m', command: 'ls', description: '', language: 'it' as const }
    const controller = new AbortController()
    const result = createShellPermissions().explainCommand(input, { signal: controller.signal, onText: () => {} })
    controller.abort()
    finish('Elenca i file.')
    await expect(result).resolves.toBe('Elenca i file.')
    expect(seen.map(([cmd]) => cmd)).toEqual(['permission_explain', 'permission_explain_cancel'])
    expect(seen[0][1]).toMatchObject({ input })
    expect(seen[1][1]).toEqual({ requestId: seen[0][1].requestId })
  })
})
