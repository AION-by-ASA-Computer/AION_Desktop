/**
 * Tests of the lane router: which pi serves which conversation, turns in parallel, stop and approval
 * answers reaching the right process, and the rule that a conversation is open in one lane only.
 * Every lane is a fake `ChatPort` that keeps its turns open until the test ends them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatPort, RunTurnInput } from '@/data/chat'
import type { ConversationSummary } from '@/domain/entities'
import type { ChatChunk } from '@/domain/sse/types'
import { resetStreamActivity, streamingLanes } from '@/lib/stream-activity'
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
    busyReason: async () => (running ? 'busy' : null),
    isStreaming: (id: string) => running?.id === id,
    activeConversationIds: () => (running ? [running.id] : []),
  } satisfies ChatPort
  return { chat, ran, settle }
}

let main: ReturnType<typeof fakeLane>
let sides: Map<SideLane, ReturnType<typeof fakeLane>>
let chat: ChatPort

beforeEach(() => {
  resetStreamActivity()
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

/** Run a whole turn: start it, let it answer, end it. */
async function run(conversationId: string) {
  const turn = start(conversationId)
  await tick()
  await chat.stop(conversationId)
  await turn.done
}

/** Let the asynchronous lane lookup and the pending chunks run. */
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('createLaneChat', () => {
  /** Scenario: a chat and two of its threads answer together, each on its own pi. */
  it('runs a chat on main and its threads next to it', async () => {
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
    for (const id of ['t1', 't2', 't1', 't3', 't2', 't1']) await run(id)
    // t3 takes side-2 (t2 was idle the longest), then t2 takes side-1 from t1, then t1 takes side-2.
    expect(sides.get('side-1')!.ran).toEqual(['t1', 't1', 't2'])
    expect(sides.get('side-2')!.ran).toEqual(['t2', 't3', 't1'])
  })

  /** Scenario: two chats answer together; the one started second gets a process of its own. */
  it('runs several normal chats together', async () => {
    const turns = [start('c1'), start('c2')]
    await tick()
    expect(main.ran).toEqual(['c1'])
    expect(sides.get('side-1')!.ran).toEqual(['c2'])
    expect(chat.activeConversationIds()).toEqual(['c1', 'c2'])
    await chat.stop('c1')
    await turns[0].done
    expect(chat.isStreaming('c2')).toBe(true)
    await chat.stop()
    await turns[1].done
  })

  /**
   * Scenario: the Browser panel follows each lane: one counts as working for its own turn only, also
   * when a second turn of the same chat ends before the first. A plan command is not a turn.
   */
  it('marks the lanes that are running a turn', async () => {
    const turns = [start('c1'), start('c2')]
    await tick()
    expect([...streamingLanes()]).toEqual(['main', 'side-1'])
    await chat.stop('c1')
    await turns[0].done
    expect([...streamingLanes()]).toEqual(['side-1'])
    await chat.stop('c2')
    await turns[1].done
    expect(streamingLanes().size).toBe(0)

    main.chat.planCommand.mockImplementationOnce(async () => {
      expect(streamingLanes().size).toBe(0)
      return []
    })
    await chat.planCommand('c1', { type: 'discard' })

    const first = start('c1')
    await tick()
    vi.spyOn(main.chat, 'runTurn').mockImplementationOnce(() => {
      const refused = createChannel<ChatChunk>()
      refused.push({ type: 'final' })
      refused.close()
      return refused.iterable()
    })
    await start('c1').done
    expect([...streamingLanes()]).toEqual(['main'])
    await chat.stop()
    await first.done
  })

  /** Scenario: a user who works on one chat at a time never starts a second process. */
  it('keeps chats used one after the other on main', async () => {
    for (const id of ['c1', 'c2', 'c1', 'c3']) await run(id)
    expect(main.ran).toEqual(['c1', 'c2', 'c1', 'c3'])
    expect(sides.size).toBe(0)
  })

  /**
   * Scenario: a chat that went to a side lane answers there again although `main` is free, because that
   * pi holds its session; once the lane is given away the chat goes back to `main`.
   */
  it('keeps a chat on its side lane until the lane is given away', async () => {
    const first = start('c1')
    await tick()
    await run('c2')
    await chat.stop('c1')
    await first.done
    await run('c2')
    expect(sides.get('side-1')!.ran).toEqual(['c2', 'c2'])
    for (const id of ['t1', 't2']) await run(id)
    expect(sides.get('side-1')!.ran).toEqual(['c2', 'c2', 't2'])
    await run('c2')
    expect(main.ran).toEqual(['c1', 'c2'])
  })

  /** Scenario: `main` is free but both side lanes work: a thread waits, a chat can still start. */
  it('never runs a thread on main', async () => {
    const threads = [start('t1'), start('t2')]
    await tick()
    expect(await chat.busyReason('t3')).toBe('desktop.chat.allBusy:3')
    expect(await chat.busyReason('c1')).toBeNull()
    expect(main.ran).toEqual([])
    await chat.stop()
    await Promise.all(threads.map((t) => t.done))
  })

  /** Scenario: chats and threads fill every lane together; one more of either kind is refused. */
  it('shares the limit between chats and threads', async () => {
    const turns = [start('c1'), start('c2'), start('t1')]
    await tick()
    for (const id of ['c3', 't2']) {
      const refused = start(id)
      await refused.done
      expect(refused.chunks).toEqual([{ type: 'error', content: 'desktop.chat.allBusy:3' }, { type: 'final' }])
    }
    // Same answer for a branch not created yet, and the plan panel gets the code it can explain.
    expect(await chat.busyReason()).toBe('desktop.chat.allBusy:3')
    await expect(chat.planCommand('c3', { type: 'discard' })).rejects.toThrow('plan_busy')
    await chat.stop('c2')
    await turns[1].done
    expect(await chat.busyReason()).toBeNull()
    expect(await chat.busyReason('c3')).toBeNull()
    await chat.stop()
    await Promise.all(turns.map((t) => t.done))
  })

  /** Scenario: the conversation is already answering: its own process gives the reason, though others are free. */
  it('reports a conversation that is already answering', async () => {
    const turn = start('c1')
    await tick()
    expect(await chat.busyReason('c1')).toBe('busy')
    await chat.stop()
    await turn.done
  })

  /** Scenario: one thread too many gets a readable error, and works once a lane is free. */
  it('reports when every side lane is busy', async () => {
    const first = [start('t1'), start('t2')]
    await tick()
    const refused = start('t3')
    await refused.done
    expect(refused.chunks).toEqual([{ type: 'error', content: 'desktop.chat.allBusy:3' }, { type: 'final' }])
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
