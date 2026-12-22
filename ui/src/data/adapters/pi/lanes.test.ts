/**
 * Tests of the lane router: which pi serves which conversation, turns in parallel, stop and approval
 * answers reaching the right process, and the rule that a thread is open in one lane only.
 * Every lane is a fake `ChatPort` that keeps its turns open until the test ends them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatPort, RunTurnInput } from '@/data/chat'
import type { ConversationSummary } from '@/domain/entities'
import type { ChatChunk } from '@/domain/sse/types'
import { createChannel, type Channel } from './channel'
import type { SideLane } from './client'
import { createLaneChat } from './lanes'

/** One pi: records the conversations it ran and lets the test settle the running one. */
function fakeLane() {
  let running: { id: string; channel: Channel<ChatChunk> } | null = null
  const ran: string[] = []
  const settle = () => {
    running?.channel.push({ type: 'final' })
    running?.channel.close()
    running = null
  }
  const chat = {
    runTurn(input: RunTurnInput, signal?: AbortSignal) {
      const channel = createChannel<ChatChunk>()
      running = { id: input.conversationId, channel }
      ran.push(input.conversationId)
      channel.push({ type: 'token', content: input.prompt } as ChatChunk)
      signal?.addEventListener('abort', settle)
      return channel.iterable()
    },
    stop: vi.fn(async (id?: string) => {
      if (running && (id === undefined || running.id === id)) settle()
    }),
    answerElicitation: vi.fn(async () => {}),
    planCommand: vi.fn(async () => []),
    isStreaming: (id: string) => running?.id === id,
    activeConversationIds: () => (running ? [running.id] : []),
  } satisfies ChatPort
  return { chat, ran, settle }
}

let main: ReturnType<typeof fakeLane>
let sides: Map<SideLane, ReturnType<typeof fakeLane>>
let chat: ChatPort

beforeEach(() => {
  main = fakeLane()
  sides = new Map()
  chat = createLaneChat({
    main: main.chat,
    lanes: ['side-1', 'side-2'],
    createSide: (lane) => {
      const side = fakeLane()
      sides.set(lane, side)
      return side.chat
    },
    // Ids starting with "t" are side threads.
    conversations: {
      get: async (id) => ({ id, profile_slug: 'p', parent_conversation_id: id.startsWith('t') ? 'c1' : null }) as ConversationSummary,
    },
    translate: (key, vars) => `${key}:${vars?.n}`,
  })
})

/** Start a turn and collect its chunks in the background. */
function start(conversationId: string) {
  const chunks: ChatChunk[] = []
  const done = (async () => {
    for await (const chunk of chat.runTurn({ conversationId, prompt: 'hi' })) chunks.push(chunk)
  })()
  return { chunks, done }
}

/** Let the asynchronous lane lookup and the pending chunks run. */
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('createLaneChat', () => {
  /** Scenario: a chat and two of its threads answer together, each on its own pi. */
  it('runs normal chats on main and side threads next to them', async () => {
    const turns = [start('c1'), start('t1'), start('t2')]
    await tick()
    expect(main.ran).toEqual(['c1'])
    expect(sides.get('side-1')!.ran).toEqual(['t1'])
    expect(sides.get('side-2')!.ran).toEqual(['t2'])
    expect(chat.activeConversationIds()).toEqual(['c1', 't1', 't2'])
    await chat.stop()
    await Promise.all(turns.map((t) => t.done))
  })

  /** Scenario: Stop on a thread leaves the chat answering. */
  it('stops only the named conversation', async () => {
    const parent = start('c1')
    const thread = start('t1')
    await tick()
    await chat.stop('t1')
    await thread.done
    expect(chat.isStreaming('t1')).toBe(false)
    expect(chat.isStreaming('c1')).toBe(true)
    main.settle()
    await parent.done
  })

  /** Scenario: Stop pressed in the instant before the lane is known still ends the turn. */
  it('does not lose a stop issued while the lane is being looked up', async () => {
    const thread = start('t1')
    await chat.stop('t1')
    await thread.done
    expect(chat.isStreaming('t1')).toBe(false)
  })

  /**
   * Scenario: a thread keeps its lane between turns; when all lanes are taken the one idle the longest
   * is reassigned, and its previous thread moves to another lane instead of reusing a stale session.
   */
  it('keeps a thread on its lane until the lane is given away', async () => {
    const run = async (id: string) => {
      const turn = start(id)
      await tick()
      await chat.stop(id)
      await turn.done
    }
    for (const id of ['t1', 't2', 't1', 't3', 't2', 't1']) await run(id)
    // t3 takes side-2 (t2 was idle the longest), then t2 takes side-1 from t1, then t1 takes side-2.
    expect(sides.get('side-1')!.ran).toEqual(['t1', 't1', 't2'])
    expect(sides.get('side-2')!.ran).toEqual(['t2', 't3', 't1'])
  })

  /** Scenario: one thread too many gets a readable error, and works once a lane is free. */
  it('reports when every side lane is busy', async () => {
    const first = [start('t1'), start('t2')]
    await tick()
    const refused = start('t3')
    await refused.done
    expect(refused.chunks).toEqual([{ type: 'error', content: 'desktop.chat.threadsBusy:2' }, { type: 'final' }])
    await chat.stop('t1')
    await first[0].done
    const retried = start('t3')
    await tick()
    expect(sides.get('side-1')!.ran).toEqual(['t1', 't3'])
    await chat.stop()
    await Promise.all([first[1].done, retried.done])
  })

  /** Scenario: an approval is answered to the pi that asked, not to the main one. */
  it('sends an approval answer to the lane that is running the turn', async () => {
    const thread = start('t1')
    await tick()
    await chat.answerElicitation('t1', 'e1', { action: 'decline' })
    expect(sides.get('side-1')!.chat.answerElicitation).toHaveBeenCalledWith('t1', 'e1', { action: 'decline' })
    expect(main.chat.answerElicitation).not.toHaveBeenCalled()
    await chat.stop('t1')
    await thread.done
  })

  /** Scenario: a view that leaves the loop stops the turn, and the lane is released afterwards. */
  it('stops the turn when the consumer leaves', async () => {
    for await (const chunk of chat.runTurn({ conversationId: 't1', prompt: 'hi' })) {
      expect(chunk.type).toBe('token')
      break
    }
    await tick()
    expect(chat.isStreaming('t1')).toBe(false)
  })
})
