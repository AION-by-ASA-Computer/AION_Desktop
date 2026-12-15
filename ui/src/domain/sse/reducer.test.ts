/**
 * Tests of the chat-ui turn reducer (`reduceChunk` and friends), copied unchanged from the AION
 * chat-ui. These pin the behaviours the desktop data layer relies on: fixtures are the chunks the
 * pi translator emits for real pi record shapes (see data/adapters/pi/translate.test.ts) plus a few
 * server-style chunks the reducer must keep supporting for the dock tabs.
 */
import { describe, expect, it } from 'vitest'
import { createTranslator } from '@/data/adapters/pi/translate'
import type { PiRecord } from '@/data/adapters/pi/client'
import {
  newTurn,
  reduceChunk,
  segmentsForMessage,
  segmentsForPersist,
  turnStateFromHistoryMessage,
} from './reducer'
import type { ChatChunk, TurnState } from './types'

/** Fold chunks into a turn state the way the chat view does while streaming. */
const fold = (chunks: ChatChunk[]): TurnState => chunks.reduce(reduceChunk, newTurn())

/** Translate pi records into chunks with the real translator (the adapter's input to the reducer). */
function fromPi(records: PiRecord[]): ChatChunk[] {
  const t = createTranslator()
  return records.flatMap((r) => t.push(r).chunks)
}

describe('reduceChunk: streamed text', () => {
  /** Scenario: tokens accumulate into one text segment and `final` marks the turn complete. */
  it('accumulates tokens into the assistant content', () => {
    const s = fold([
      { type: 'turn_started', user_message_id: 'u', assistant_message_id: 'a' },
      { type: 'token', content: 'Hel' },
      { type: 'token', content: 'lo' },
      { type: 'final' },
    ])
    expect(s.assistantContent).toBe('Hello')
    expect(s.finalReceived).toBe(true)
    expect(s.segments.filter((x) => x.kind === 'text')).toHaveLength(1)
  })

  /** Scenario: reasoning comes first and text after; they stay separate segments in order. */
  it('keeps reasoning and text as ordered segments', () => {
    const s = fold([
      { type: 'reasoning', reasoning: 'thinking' },
      { type: 'token', content: 'answer' },
    ])
    expect(s.segments.map((x) => x.kind)).toEqual(['reasoning', 'text'])
  })
})

describe('reduceChunk: pi-translated turns', () => {
  /** Scenario: a tool call between two text parts yields text, tool, text in timeline order. */
  it('orders text, tool card and text as they happened', () => {
    const s = fold(
      fromPi([
        { type: 'message_start', message: { role: 'assistant', content: [] } },
        { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Let me look.' } },
        { type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [] } },
        { type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'a.txt' } },
        { type: 'tool_execution_end', toolCallId: 't1', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: 'body' }] } },
        { type: 'message_start', message: { role: 'assistant', content: [] } },
        { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Done.' } },
        { type: 'agent_settled', aborted: false },
      ]),
    )
    expect(s.segments.map((x) => x.kind)).toEqual(['text', 'tool', 'text'])
    expect(s.segments[1]).toMatchObject({ status: 'done', output: 'body' })
    expect(s.finalReceived).toBe(true)
  })

  /** Scenario: a provider error surfaces on the turn state so the view can show it. */
  it('records a provider error', () => {
    const s = fold(
      fromPi([
        { type: 'message_start', message: { role: 'assistant', content: [] } },
        { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'boom', content: [] } },
      ]),
    )
    expect(s.error).toBe('boom')
  })
})

describe('persistence helpers', () => {
  /** Scenario: a turn is cut while a tool still runs; the stored card must not spin forever. */
  it('segmentsForPersist closes running tools and drops the transient generating marker', () => {
    const s = fold(fromPi([{ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: {} }]))
    const stored = segmentsForPersist(s.segments)
    expect(stored.find((x) => x.kind === 'tool')).toMatchObject({ status: 'done' })
    expect(stored.some((x) => x.kind === 'generating')).toBe(false)
  })

  /** Scenario: a stored timeline wins over the flat content when a chat is reloaded. */
  it('segmentsForMessage prefers the stored timeline', () => {
    const timeline = [{ kind: 'text', id: 'x', content: 'from timeline' }] as never
    expect(segmentsForMessage({ timeline, content: 'flat' })).toEqual(timeline)
  })

  /** Scenario: a message stored without a timeline still renders from its plain content. */
  it('segmentsForMessage falls back to content', () => {
    const segs = segmentsForMessage({ content: 'plain', reasoning: 'why' })
    expect(segs.map((x) => x.kind)).toEqual(['reasoning', 'text'])
  })

  /** Scenario: stream recovery rebuilds the live state from a partially persisted message. */
  it('turnStateFromHistoryMessage restores content and segments', () => {
    const s = turnStateFromHistoryMessage({ content: 'half an answer' })
    expect(s.assistantContent).toBe('half an answer')
    expect(s.segments).toHaveLength(1)
  })
})
