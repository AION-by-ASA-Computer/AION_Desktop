/**
 * Tests of the message mappers: stored history → `ChatMessage`, and the segments used for display.
 */
import { describe, expect, it } from 'vitest'

import type { ChatHistoryMessage } from '@/domain/entities'
import { displaySegments, historyMessageFromApi } from './chat-message'

const stored = (over: Partial<ChatHistoryMessage> = {}): ChatHistoryMessage => ({
  id: 'm1',
  role: 'assistant',
  content: 'Hello',
  created_at: '2026-01-01T00:00:00Z',
  seq: 1,
  ...over,
})

describe('historyMessageFromApi', () => {
  /** Scenario: a user message keeps its attachment chips. */
  it('maps attachments and applies the local rating', () => {
    const m = historyMessageFromApi(
      stored({ id: 'u', role: 'user', attachments: [{ relative_path: 'inline/1/a.png', original_name: 'a.png' }] }),
      { u: 1 },
    )
    expect(m.role).toBe('user')
    expect(m.attachments).toEqual([{ relative_path: 'inline/1/a.png', original_name: 'a.png' }])
    expect(m.rating).toBe(1)
  })
})

describe('displaySegments', () => {
  /** Scenario: a stored timeline wins over the flat fields (it keeps the interleaved order). */
  it('uses the saved timeline when present', () => {
    const m = historyMessageFromApi(
      stored({ timeline: [{ kind: 'reasoning', id: 'r', content: 'think' }, { kind: 'text', id: 't', content: 'Hello' }] as never }),
    )
    expect(displaySegments(m).map((s) => s.kind)).toEqual(['reasoning', 'text'])
  })

  /** Scenario: an old message without timeline still renders its text. */
  it('rebuilds a text segment from the flat content', () => {
    const segs = displaySegments(historyMessageFromApi(stored()))
    expect(segs.some((s) => s.kind === 'text' && s.content.includes('Hello'))).toBe(true)
  })

  /**
   * Scenario: the Rust automation runner persists the assistant reply as a single text segment
   * (`timeline:[{kind:'text',id:'text_0',content}]`, no tool cards); it must render as plain text.
   */
  it('renders a message persisted by the automation runner', () => {
    const m = historyMessageFromApi(
      stored({ content: 'Daily report', timeline: [{ kind: 'text', id: 'text_0', content: 'Daily report' }] as never }),
    )
    const segs = displaySegments(m)
    expect(segs).toHaveLength(1)
    expect(segs[0]).toMatchObject({ kind: 'text', content: 'Daily report' })
  })
})
