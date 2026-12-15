/**
 * Integration test of the chat data path used by `ChatView`, without React: the turn store runs
 * `createPiChat` against a simulated pi and the in-memory conversations store; afterwards the
 * history is read back and fed to `buildFeed`/`historyMessageFromApi` exactly as the view does.
 * Covers the hand-over "live turn → settled → stored transcript" that must not flicker or duplicate.
 */
import { beforeEach, describe, expect, it } from 'vitest'

import { buildFeed } from '@/chat/lib/build-feed'
import { historyMessageFromApi } from '@/chat/lib/chat-message'
import { getTurn, getTurnMeta, resetTurnStore, runStoredTurn } from '@/chat/turn-store'
import { createMemoryStore } from '@/data/adapters/store/memory'
import { createPiChat } from '@/data/adapters/pi/chat'
import type { PiCommand, PiExit, PiRecord } from '@/data/adapters/pi/client'
import { createPiModels } from '@/data/adapters/pi/models'
import type { PiTransport } from '@/data/adapters/pi/transport'

/** Minimal simulated pi: answers every command and plays `script` after `prompt`. */
function fakePi(script: PiRecord[]): PiTransport {
  const records = new Set<(r: PiRecord) => void>()
  const exits = new Set<(e: PiExit) => void>()
  return {
    subscribe: (h) => (records.add(h), () => records.delete(h)),
    onProcessExit: (h) => (exits.add(h), () => exits.delete(h)),
    async request<T>(cmd: PiCommand) {
      if (cmd.type === 'prompt') queueMicrotask(() => script.forEach((r) => records.forEach((h) => h(r))))
      return { disposition: 'started' } as T
    },
    async send() {},
  }
}

const script: PiRecord[] = [
  { type: 'agent_start' },
  { type: 'message_start', message: { role: 'assistant', content: [] } },
  { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Ciao ' } },
  { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'mondo' } },
  { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Ciao mondo' }] } },
  { type: 'agent_settled', aborted: false },
]

beforeEach(() => resetTurnStore())

describe('full turn through the turn store', () => {
  /**
   * Scenario: send a prompt; while running the feed shows the optimistic user bubble + live turn;
   * after settling and a reload the stored messages replace them with no duplicates.
   */
  it('goes from optimistic/live to the stored transcript without duplicates', async () => {
    const pi = fakePi(script)
    const store = createMemoryStore()
    const chat = createPiChat({ client: pi, conversations: store.conversations, models: createPiModels(pi) })

    const done = runStoredTurn(chat, {
      conversationId: 'c1',
      prompt: 'saluta',
      userMessageId: 'U',
      assistantMessageId: 'A',
      thinking: 'off',
    })
    // Before the first chunk: user bubble is optimistic, the answer is the live turn.
    const early = buildFeed([], getTurn('c1'), getTurnMeta)
    expect(early.messages.map((m) => [m.id, m.role])).toEqual([['U', 'user']])
    expect(early.live).toBeDefined()
    await done

    const rec = getTurn('c1')!
    expect(rec.status).toBe('done')
    // The adapter stores the messages (not awaited): read until the assistant message exists.
    let history = await store.conversations.history('c1')
    for (let i = 0; i < 10 && !history.some((m) => m.id === 'A'); i += 1) {
      await new Promise((r) => setTimeout(r, 5))
      history = await store.conversations.history('c1')
    }
    const stored = history.map((m) => historyMessageFromApi(m))
    const feed = buildFeed(stored, rec, getTurnMeta)
    expect(feed.live).toBeUndefined()
    expect(feed.messages.map((m) => [m.id, m.role, m.content])).toEqual([
      ['U', 'user', 'saluta'],
      ['A', 'assistant', 'Ciao mondo'],
    ])
    expect(feed.messages[1].durationMs).toBeGreaterThanOrEqual(0)
    expect(chat.isStreaming('c1')).toBe(false)
  })
})
