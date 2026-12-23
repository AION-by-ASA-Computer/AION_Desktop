/** Tests of `dockArtifactItems`: the list only changes identity when a row of the dock changes. */
import { describe, expect, it } from 'vitest'

import type { ChatMessage } from '@/chat/lib/chat-message'
import type { TurnRecord } from '@/chat/turn-store'
import { newTurn } from '@/domain/sse/reducer'
import type { TurnSegment } from '@/domain/sse/types'
import { dockArtifactItems } from './dock-artifacts'

const artifact = (id: string, buffer: string): TurnSegment => ({ kind: 'artifact', id, title: id, artType: 'text', buffer })
const turnWith = (...segments: TurnSegment[]): TurnRecord => ({
  conversationId: 'c',
  status: 'running',
  userMessageId: 'U',
  assistantMessageId: 'A',
  prompt: 'q',
  attachments: [],
  state: { ...newTurn(), segments },
  thinkingRequested: false,
  startedAt: 1,
  epoch: 1,
})

describe('dockArtifactItems', () => {
  /** Scenario: text streams after a file was written → same array, so the dock is not refilled. */
  it('keeps the same list while only text streams', () => {
    const messages: ChatMessage[] = [{ id: 'm', role: 'assistant', content: '', segments: [artifact('old', 'a')] }]
    const file = artifact('new', 'b')
    const first = dockArtifactItems(messages, turnWith(file, { kind: 'text', id: 't', content: 'x' }))
    expect(first.map((i) => i.id)).toEqual(['old', 'new'])
    expect(dockArtifactItems(messages, turnWith(file, { kind: 'text', id: 't', content: 'xy' }))).toBe(first)
  })

  /** Scenario: the file being written grows, then the turn ends → the dock must see both changes. */
  it('returns a new list when a row changes or goes away', () => {
    const messages: ChatMessage[] = []
    const first = dockArtifactItems(messages, turnWith(artifact('f', 'a')))
    const grown = dockArtifactItems(messages, turnWith(artifact('f', 'ab')))
    expect(grown).not.toBe(first)
    expect(grown[0]!.buffer).toBe('ab')
    expect(dockArtifactItems(messages, undefined)).toEqual([])
  })
})
