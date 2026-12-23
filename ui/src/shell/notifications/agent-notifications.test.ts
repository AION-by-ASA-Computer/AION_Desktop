// @vitest-environment happy-dom
/**
 * Tests of the system notifications of the chats: what a turn announces and when, the rules on the
 * chat in view, the user's choices, the app-wide requests and the click. The shell is a mocked Tauri
 * IPC that records the `notify_show` calls; turns run through the real `turn-store`.
 */
import { emit } from '@tauri-apps/api/event'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetTurnStore, runStoredTurn, stopStoredTurn } from '@/chat/turn-store'
import type { ChatPort } from '@/data/chat'
import type { ConversationSummary } from '@/domain/entities'
import type { ChatChunk } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'
import { navigate } from '@/router/history'
import { OPEN_EVENT, resetAgentNotifications, sendTestNotification, startAgentNotifications } from './agent-notifications'
import { resetNotificationSettings, setNotificationSettings } from './settings'

type Shown = { kind: string; title: string; body: string; action: string; conversationId: string | null; evenIfFocused: boolean }
let shown: Shown[]
let stop: () => void

/** Chats known to the index: `c1`, and `th`, a side thread of `c1`. */
const chats: Record<string, Partial<ConversationSummary>> = { c1: { title: 'Quote' }, th: { title: 'Passage', parent_conversation_id: 'c1' } }
const conversations = { get: async (id: string) => (chats[id] ? ({ id, ...chats[id] } as ConversationSummary) : null) }

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const reason = (key: string) => t(`desktop.notifications.reason.${key}`)
const button = (key: string) => t(`desktop.notifications.action.${key}`)

/** Runs a turn that emits `chunks` and then waits for `gate`; ids are unique per call. */
let n = 0
function turn(conversationId: string, chunks: ChatChunk[], gate?: Promise<void>) {
  const chat = {
    async *runTurn() {
      yield* chunks
      await gate
    },
    stop: async () => {},
  } as unknown as ChatPort
  n += 1
  return { chat, ended: runStoredTurn(chat, { conversationId, prompt: 'p', userMessageId: `u${n}`, assistantMessageId: `a${n}` }) }
}
/** Longer than the store waits before telling its watchers about streamed chunks (one frame, 100 ms at most). */
const nextUpdate = () => new Promise((resolve) => setTimeout(resolve, 120))
/** A turn that waits on a card for a while, as with a real user, and then ends. */
async function askAndEnd(conversationId: string, asked: ChatChunk) {
  let open = () => {}
  const { ended } = turn(conversationId, [asked], new Promise((r) => (open = r)))
  await nextUpdate()
  open()
  await ended
  await flush()
}
const card = (over: object): ChatChunk =>
  ({ type: 'tool_event', event: { type: 'mcp_elicitation', id: 'q1', server: 'pi', tool_name: 'x', options: [], ...over } }) as ChatChunk
const question = card({ questions: [{ question: 'Format?', options: [], multiSelect: false }] })

beforeEach(async () => {
  shown = []
  localStorage.clear()
  resetNotificationSettings()
  resetAgentNotifications()
  resetTurnStore()
  mockIPC(
    (cmd, args) => {
      if (cmd === 'notify_show') shown.push(args as Shown)
      return true
    },
    { shouldMockEvents: true },
  )
  // `isTauri()` reads this flag, which `mockIPC` does not set.
  vi.stubGlobal('isTauri', true)
  navigate('/c/c1')
  stop = startAgentNotifications(conversations)
  await flush()
})
afterEach(() => {
  stop()
  vi.unstubAllGlobals()
  clearMocks()
})

describe('turns', () => {
  /** Scenario: the end of an answer is announced once, and left to the shell to drop if the window has the focus. */
  it('announces the end of a turn with the title of its chat', async () => {
    await turn('c1', [{ type: 'token', content: 'secret text' }, { type: 'final' }]).ended
    await flush()
    expect(shown).toEqual([{ kind: 'done', title: 'Quote', body: reason('done'), action: button('open_chat'), conversationId: 'c1', evenIfFocused: false }])
  })

  /** Scenario: an error is told apart from an answer; an unknown chat gets the name of the app. */
  it('announces a failure', async () => {
    await turn('new', [{ type: 'error', content: 'boom' } as ChatChunk, { type: 'final' }]).ended
    await flush()
    expect(shown).toMatchObject([{ title: t('desktop.notifications.app'), body: reason('failed') }])
  })

  /** Scenario: the user pressed Stop, so they need no notification. */
  it('says nothing about a turn the user stopped', async () => {
    let open = () => {}
    const { chat, ended } = turn('c1', [], new Promise((r) => (open = r)))
    await flush()
    await stopStoredTurn(chat, 'c1')
    open()
    await ended
    await flush()
    expect(shown).toEqual([])
  })

  /** Scenario: a pending question is announced once, however many chunks follow, then the end is. */
  it('announces a question while the turn waits', async () => {
    let open = () => {}
    const { ended } = turn('c1', [question, { type: 'token', content: 'a' }, { type: 'token', content: 'b' }], new Promise((r) => (open = r)))
    await nextUpdate()
    expect(shown).toMatchObject([{ kind: 'attention', body: reason('question'), action: button('reply'), evenIfFocused: false }])
    open()
    await ended
    await flush()
    expect(shown.map((s) => s.kind)).toEqual(['attention', 'done'])
  })

  /** Scenario: the same question of a chat that is not on screen is sent even while the app has the focus. */
  it('insists when another page is open, not for a side thread of the open chat', async () => {
    await askAndEnd('th', question)
    expect(shown[0]).toMatchObject({ conversationId: 'th', evenIfFocused: false })
    // The finished turn is still in the store: forget it too, or it would be announced again.
    resetTurnStore()
    resetAgentNotifications()
    shown = []
    navigate('/settings')
    await askAndEnd('c1', question)
    expect(shown[0]).toMatchObject({ kind: 'attention', evenIfFocused: true })
    expect(shown[1]).toMatchObject({ kind: 'done', evenIfFocused: false })
  })

  /** Scenario: a planning turn ends with something to do; the questions come before the approval. */
  it('announces a plan to approve and its questions', async () => {
    const plan = { type: 'plan_execution', mode: 'plan', status: 'review', steps: [], revision: 1 }
    await turn('c1', [plan as unknown as ChatChunk]).ended
    await turn('c1', [{ ...plan, questions: [{ question: 'Q', options: [], multiSelect: false }] } as unknown as ChatChunk]).ended
    await flush()
    expect(shown.map((s) => [s.kind, s.body])).toEqual([
      ['attention', reason('plan_ready')],
      ['attention', reason('plan_questions')],
    ])
  })

  /** Scenario: each switch in Settings silences its own kind. */
  it('respects the choices of the user', async () => {
    setNotificationSettings({ done: false })
    await askAndEnd('c1', question)
    expect(shown.map((s) => s.kind)).toEqual(['attention'])
    setNotificationSettings({ done: true, attention: false })
    await askAndEnd('c1', card({ id: 'q2' }))
    expect(shown.map((s) => s.kind)).toEqual(['attention', 'done'])
  })
})

describe('app-wide requests and clicks', () => {
  /** Scenario: the browser and a connected service ask; the chat is named when only one is working. */
  it('announces the browser and the services', async () => {
    let open = () => {}
    const { ended } = turn('c1', [], new Promise((r) => (open = r)))
    await emit('browser://control', { mode: 'handoff', reason: 'x', kind: 'login' })
    await emit('browser://control', { mode: 'handoff', reason: 'x', kind: 'login' })
    await emit('connector://approval', { id: 1 })
    await emit('connector://approval', null)
    await flush()
    expect(shown.map((s) => [s.body, s.conversationId])).toEqual([
      [reason('browser'), 'c1'],
      [reason('service'), 'c1'],
    ])
    open()
    await ended
  })

  /** Scenario: the user clicks a notification and lands on its chat. */
  it('opens the chat of a clicked notification', async () => {
    navigate('/settings')
    await emit(OPEN_EVENT, 'th')
    expect(window.location.pathname).toBe('/c/th')
  })

  /** Scenario: the test of Settings ignores focus and choices. */
  it('sends a test whatever the choices', async () => {
    setNotificationSettings({ done: false, attention: false })
    await sendTestNotification()
    expect(shown).toMatchObject([{ kind: 'test', action: button('open_app'), evenIfFocused: true }])
  })
})
