/**
 * Tests of `buildFeed`: how the stored transcript and the live turn are combined without
 * duplicates or flicker.
 */
import { describe, expect, it } from 'vitest'

import { newTurn } from '@/domain/sse/reducer'
import type { TurnRecord } from '@/chat/turn-store'
import { buildFeed } from './build-feed'
import type { ChatMessage } from './chat-message'

const msg = (id: string, role: ChatMessage['role'], content = id): ChatMessage => ({ id, role, content })
const turn = (over: Partial<TurnRecord> = {}): TurnRecord => ({
  conversationId: 'c',
  status: 'running',
  userMessageId: 'U',
  assistantMessageId: 'A',
  prompt: 'question',
  attachments: [],
  state: newTurn(),
  thinkingRequested: false,
  startedAt: 1_000,
  epoch: 1,
  ...over,
})

describe('buildFeed', () => {
  /** Scenario: no turn → the stored transcript as is. */
  it('returns the stored messages when no turn is tracked', () => {
    const feed = buildFeed([msg('U', 'user')], undefined, () => undefined)
    expect(feed.messages.map((m) => m.id)).toEqual(['U'])
    expect(feed.live).toBeUndefined()
  })

  /** Scenario: first frames of a turn — the user bubble is optimistic, the answer is live. */
  it('adds an optimistic user message and a live turn before anything is stored', () => {
    const t = turn()
    const feed = buildFeed([], t, () => undefined)
    expect(feed.messages).toHaveLength(1)
    expect(feed.messages[0]).toMatchObject({ id: 'U', role: 'user', content: 'question' })
    expect(feed.live).toBe(t)
  })

  /** Scenario: the store already has the user message → it must not be duplicated. */
  it('does not duplicate a stored user message', () => {
    const feed = buildFeed([msg('U', 'user', 'question')], turn(), () => undefined)
    expect(feed.messages.filter((m) => m.id === 'U')).toHaveLength(1)
    expect(feed.live).toBeDefined()
  })

  /** Scenario: the assistant message is stored → the live block disappears, no double answer. */
  it('drops the live turn once the assistant message is stored and copies the live metadata', () => {
    const feed = buildFeed(
      [msg('U', 'user'), msg('A', 'assistant')],
      turn({ status: 'done' }),
      (id) => (id === 'A' ? { durationMs: 1234, reasoningUnavailable: true } : undefined),
    )
    expect(feed.live).toBeUndefined()
    expect(feed.messages[1]).toMatchObject({ durationMs: 1234, reasoningUnavailable: true })
  })
})
