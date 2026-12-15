/**
 * Tests of `mergeChatHistory` (ported helper): a stale server read must not downgrade a richer
 * local copy, and the server stays the source of truth for the order and the existing ids.
 */
import { describe, expect, it } from 'vitest'

import { mergeChatHistory } from './merge-chat-history'

type M = { id: string; content: string; reasoning?: string }

describe('mergeChatHistory', () => {
  /** Scenario: an empty server answer keeps what is shown locally. */
  it('keeps the local list when the server returns nothing', () => {
    const local: M[] = [{ id: 'a', content: 'x' }]
    expect(mergeChatHistory(local, [])).toBe(local)
  })
  /** Scenario: first load — the server list is taken as is. */
  it('takes the server list when there is no local list', () => {
    const server: M[] = [{ id: 'a', content: 'x' }]
    expect(mergeChatHistory([], server)).toBe(server)
  })
  /** Scenario: a server copy with less text than the live one must not win. */
  it('prefers the richer message of the two', () => {
    const merged = mergeChatHistory<M>([{ id: 'a', content: 'full answer' }], [{ id: 'a', content: 'ful' }, { id: 'b', content: 'next' }])
    expect(merged.find((m) => m.id === 'a')!.content).toBe('full answer')
    expect(merged.map((m) => m.id)).toEqual(['a', 'b'])
  })
})
