/**
 * Tests of a turn refused before it started: when it is recognised, what is kept to send it again, and
 * how the first question of a new chat is saved. Conversations are the in-memory store.
 */
import { beforeEach, describe, expect, it } from 'vitest'

import type { TurnRecord } from '@/chat/turn-store'
import { createMemoryStore } from '@/data/adapters/store/memory'
import type { ConversationsPort } from '@/data/conversations'
import { newTurn } from '@/domain/sse/reducer'

import { keepFirstQuestion, settleTurn } from './refused-turn'

const IMAGE = { name: 'a.png', relative_path: 'uploads/a.png', mime: 'image/png' } as TurnRecord['attachments'][number]

/** A finished turn that got nothing but an error, as `turn-store.ts` leaves it. */
const refusedTurn = (change: Partial<TurnRecord> = {}): TurnRecord => ({
  conversationId: 'c1',
  status: 'done',
  userMessageId: 'u9',
  assistantMessageId: 'a9',
  prompt: 'question',
  attachments: [],
  state: { ...newTurn(), error: 'all busy' },
  thinkingRequested: false,
  startedAt: 0,
  epoch: 1,
  ...change,
})

/** The answer is not in the transcript. */
const notStored = async () => false

let conversations: ConversationsPort
beforeEach(() => {
  conversations = createMemoryStore().conversations
})

describe('settleTurn', () => {
  /** Scenario: nothing was stored: attachments and plan steps are kept with the text, for "try again". */
  it('keeps everything the refused turn needs', async () => {
    const turn = refusedTurn({ attachments: [IMAGE], planExecute: [{ text: 'step' }] })
    expect(await settleTurn(turn, notStored, conversations)).toEqual({
      error: 'all busy',
      input: 'question',
      action: { kind: 'send', attachments: [IMAGE], planExecute: [{ text: 'step' }] },
    })
  })

  /** Scenario: the turn started (its question is stored), or its answer is there, or it was only stopped. */
  it('reports nothing for a turn that was not refused', async () => {
    expect(await settleTurn(refusedTurn(), async () => true, conversations)).toBeNull()
    expect(await settleTurn(refusedTurn({ state: newTurn() }), notStored, conversations)).toBeNull()
    await conversations.upsertMessage('c1', { id: 'u9', role: 'user', content: 'question' })
    expect(await settleTurn(refusedTurn(), notStored, conversations)).toBeNull()
  })
})

describe('keepFirstQuestion', () => {
  const refused = { error: 'all busy', input: 'question' }

  /** Scenario: the first question of a new chat is stored with its files, so the sidebar lists the chat. */
  it('stores the question of an empty chat', async () => {
    const kept = await keepFirstQuestion(refusedTurn({ attachments: [IMAGE] }), refused, conversations)
    expect(kept.action).toEqual({ kind: 'regenerate' })
    expect(await conversations.history('c1')).toMatchObject([{ id: 'u9', role: 'user', content: 'question', attachments: [IMAGE] }])
    expect((await conversations.list()).map((c) => c.id)).toEqual(['c1'])
  })

  /** Scenario: a chat with messages is reachable anyway: its transcript must not get an unanswered question. */
  it('leaves a chat with messages alone', async () => {
    await conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'before' })
    expect(await keepFirstQuestion(refusedTurn(), refused, conversations)).toBe(refused)
    expect(await conversations.history('c1')).toHaveLength(1)
  })
})
