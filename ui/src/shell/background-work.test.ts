// @vitest-environment happy-dom
/**
 * Tests of what the shell is told to survive a closed window: the number of running turns and its
 * texts. The shell is a mocked Tauri IPC; turns run through the real `turn-store`.
 */
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetTurnStore, runStoredTurn } from '@/chat/turn-store'
import type { ChatPort } from '@/data/chat'
import { setLocale } from '@/i18n/i18n-store'
import { startBackgroundWork } from './background-work'

let counts: number[]
let texts: (Record<string, string> & { automation: Record<string, string> })[]
let stop: () => void

beforeEach(() => {
  counts = []
  texts = []
  resetTurnStore()
  setLocale('en')
  mockIPC((cmd, args) => {
    if (cmd === 'turns_running') counts.push((args as { count: number }).count)
    if (cmd === 'shell_texts_set') texts.push((args as { texts: (typeof texts)[number] }).texts)
  })
  // `isTauri()` reads this flag, which `mockIPC` does not set.
  vi.stubGlobal('isTauri', true)
  stop = startBackgroundWork()
})
afterEach(() => {
  stop()
  vi.unstubAllGlobals()
  clearMocks()
})

/** A turn that streams nothing until `gate` opens, like one whose session is still being opened. */
function silentTurn(conversationId: string, gate: Promise<void>) {
  const chat = {
    async *runTurn() {
      await gate
      yield { type: 'token', content: 'x' }
      yield { type: 'final' }
    },
  } as unknown as ChatPort
  return runStoredTurn(chat, { conversationId, prompt: 'p', userMessageId: `u-${conversationId}`, assistantMessageId: `a-${conversationId}` })
}

describe('startBackgroundWork', () => {
  /** Scenario: the turn counts from the moment it is sent, before any sign of life of pi, to its very end. */
  it('reports a turn as soon as it is sent and once it is over', async () => {
    let open = () => {}
    const ended = silentTurn('c1', new Promise((r) => (open = r)))
    expect(counts).toEqual([0, 1])
    open()
    await ended
    expect(counts).toEqual([0, 1, 0])
  })

  /** Scenario: with two chats answering, the end of one does not make the shell think all is over. */
  it('counts chats that answer together', async () => {
    let first = () => {}
    let second = () => {}
    const a = silentTurn('c1', new Promise((r) => (first = r)))
    const b = silentTurn('c2', new Promise((r) => (second = r)))
    first()
    await a
    expect(counts.at(-1)).toBe(1)
    second()
    await b
    expect(counts).toEqual([0, 1, 2, 1, 0])
  })

  /** Scenario: the shell gets every text at start and again, translated, when the language changes. */
  it('sends the texts in the language of the UI', () => {
    setLocale('it')
    expect(texts.map((x) => x.quit)).toEqual(['Quit', 'Esci'])
    // A missing translation comes back as its own key.
    expect(JSON.stringify(texts)).not.toContain('desktop.shell')
    // The shell fills in the name of the automation.
    expect(texts[1]!.automation.startedTitle).toBe('{{name}}: avviata')
  })
})
