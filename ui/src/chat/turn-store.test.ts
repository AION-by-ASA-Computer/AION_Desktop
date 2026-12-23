/**
 * Tests of the module-level turn store: record lifecycle, metadata, busy handling and the
 * sidebar "streaming" flag. The store is driven with a scripted `ChatPort` (no pi, no React).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatPort } from '@/data/chat'
import type { ChatChunk } from '@/domain/sse/types'
import { getTurn, getTurnMeta, releaseTurn, resetTurnStore, runStoredTurn, stopStoredTurn, subscribeTurns } from './turn-store'

/** Chat port whose `runTurn` plays back `chunks` (optionally pausing on `gate`) or throws. */
function scriptedChat(chunks: ChatChunk[], opts: { gate?: Promise<void>; throws?: string } = {}) {
  const stops: string[] = []
  const port: ChatPort = {
    async *runTurn() {
      for (const c of chunks) yield c
      if (opts.gate) await opts.gate
      if (opts.throws) throw new Error(opts.throws)
    },
    async stop() {
      stops.push('stop')
    },
    async answerElicitation() {},
    busyReason: async () => null,
    isStreaming: () => false,
    activeConversationIds: () => [],
    planCommand: async () => [],
  }
  return { port, stops }
}

const ids = { userMessageId: 'U', assistantMessageId: 'A' }

beforeEach(() => resetTurnStore())

describe('runStoredTurn', () => {
  /** Scenario: a normal turn ends `done`, keeps its text in the reduced state and records metadata. */
  it('reduces chunks into the record and marks it done with duration metadata', async () => {
    const { port } = scriptedChat([{ type: 'token', content: 'Hel' }, { type: 'token', content: 'lo' }, { type: 'final' }])
    await runStoredTurn(port, { conversationId: 'c', prompt: 'hi', thinking: 'off', ...ids })
    const rec = getTurn('c')!
    expect(rec.status).toBe('done')
    expect(rec.prompt).toBe('hi')
    expect(rec.state.segments.filter((s) => s.kind === 'text').map((s) => (s as { content: string }).content).join('')).toBe('Hello')
    expect(getTurnMeta('A')).toMatchObject({ reasoningUnavailable: false })
    expect(getTurnMeta('A')!.durationMs).toBeGreaterThanOrEqual(0)
  })

  /** Scenario: thinking was requested and an answer came without any reasoning → the UI note. */
  it('flags reasoningUnavailable when thinking was on but no reasoning arrived', async () => {
    const { port } = scriptedChat([{ type: 'token', content: 'answer' }, { type: 'final' }])
    await runStoredTurn(port, { conversationId: 'c', prompt: 'q', thinking: 'medium', ...ids })
    expect(getTurnMeta('A')!.reasoningUnavailable).toBe(true)
  })

  /** Scenario: the stream throws; the record still finishes and carries the failure text. */
  it('records a transport failure and still settles', async () => {
    const { port } = scriptedChat([{ type: 'token', content: 'x' }], { throws: 'pipe closed' })
    await runStoredTurn(port, { conversationId: 'c', prompt: 'q', ...ids })
    expect(getTurn('c')).toMatchObject({ status: 'done', failure: 'pipe closed' })
    expect(getTurnMeta('A')!.reasoningUnavailable).toBe(false)
  })

  /** Scenario: the record exists (running) before any chunk, so the user bubble shows at once. */
  it('creates the running record before the first chunk arrives', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { port } = scriptedChat([{ type: 'token', content: 'a' }], { gate })
    const done = runStoredTurn(port, { conversationId: 'c', prompt: 'q', ...ids })
    expect(getTurn('c')).toMatchObject({ status: 'running', userMessageId: 'U' })
    release()
    await done
    expect(getTurn('c')!.status).toBe('done')
  })
})

describe('releaseTurn / stopStoredTurn', () => {
  /** Scenario: releasing the record of an older turn must not drop a newer turn of the same chat. */
  it('ignores a release naming a different assistant message', async () => {
    const { port } = scriptedChat([{ type: 'final' }])
    await runStoredTurn(port, { conversationId: 'c', prompt: 'q', ...ids })
    releaseTurn('c', 'OTHER')
    expect(getTurn('c')).toBeDefined()
    releaseTurn('c', 'A')
    expect(getTurn('c')).toBeUndefined()
  })

  /** Scenario: stop only reaches the port while the chat has a running turn. */
  it('stops only a running turn', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { port, stops } = scriptedChat([], { gate })
    const done = runStoredTurn(port, { conversationId: 'c', prompt: 'q', ...ids })
    await stopStoredTurn(port, 'c')
    release()
    await done
    await stopStoredTurn(port, 'c')
    expect(stops).toHaveLength(1)
  })
})

describe('notifications', () => {
  /**
   * Scenario: many chunks arrive within one frame → the record has them all at once, but the views are
   * told once, and the end of the turn does not wait for a frame.
   */
  it('groups streamed chunks and announces the end at once', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { port } = scriptedChat(Array.from({ length: 50 }, () => ({ type: 'token', content: 'x' }) as ChatChunk), { gate })
    const seen = vi.fn()
    const unsubscribe = subscribeTurns(seen)
    try {
      const done = runStoredTurn(port, { conversationId: 'c', prompt: 'q', ...ids })
      expect(seen).toHaveBeenCalledTimes(1) // the start
      // Let the store consume the chunks without any time passing.
      for (let i = 0; i < 500; i += 1) await Promise.resolve()
      expect(getTurn('c')!.state.assistantContent).toHaveLength(50)
      expect(seen).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1_000)
      expect(seen).toHaveBeenCalledTimes(2)

      release()
      await done
      expect(getTurn('c')!.status).toBe('done')
      expect(seen).toHaveBeenCalledTimes(3)
      // Nothing is left waiting.
      vi.advanceTimersByTime(1_000)
      expect(seen).toHaveBeenCalledTimes(3)
    } finally {
      unsubscribe()
      vi.useRealTimers()
    }
  })
})
