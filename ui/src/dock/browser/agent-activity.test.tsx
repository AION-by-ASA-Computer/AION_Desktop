// @vitest-environment happy-dom
/**
 * Tests of agent-activity.ts: the banner text of each browser tool action, and when the panel shows the
 * agent as driving: across the calls of a turn, after a Stop, with a side thread answering together, and
 * with other chats at work on their own tabs.
 * The hook is rendered with react-dom + `act`; the shell's events are sent by hand.
 */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { markLaneStreaming, resetStreamActivity } from '@/lib/stream-activity'
import { activityLabelKey, useAgentBrowserActivity, type AgentActivity } from './agent-activity'

/** Listener the hook registered on the shell's event. */
const shell: { emit: (event: { payload: AgentActivity }) => void } = { emit: () => {} }
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_name: string, handler: typeof shell.emit) => {
    shell.emit = handler
    return () => {}
  },
}))

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('activityLabelKey', () => {
  /** Opening a page names the address; reading and each page action have their own text; looking (snapshot, tabs) and unknown actions are generic. */
  it('maps each tool action to its banner text', () => {
    expect(activityLabelKey('navigate')).toBe('browser.agent_navigate')
    expect(activityLabelKey('read')).toBe('browser.agent_read')
    expect(activityLabelKey('snapshot')).toBe('browser.agent_looking')
    expect(activityLabelKey('tabs')).toBe('browser.agent_looking')
    expect(activityLabelKey('click')).toBe('browser.agent_click')
    expect(activityLabelKey('press')).toBe('browser.agent_press')
    expect(activityLabelKey('wait')).toBe('browser.agent_wait')
    expect(activityLabelKey('something-new')).toBe('browser.agent_looking')
  })
})

describe('useAgentBrowserActivity', () => {
  let root: Root
  const onStart = vi.fn()
  /** Latest value returned by the hook. */
  const captured: { value: ReturnType<typeof useAgentBrowserActivity> } = { value: { activity: null, driving: false, busyElsewhere: false } }
  /** What the panel would show: the action in the banner (null = none) and whether the frame is on. */
  const shown = () => ({ action: captured.value.activity?.action ?? null, driving: captured.value.driving })

  function Probe() {
    const value = useAgentBrowserActivity('chat', onStart)
    useEffect(() => {
      captured.value = value
    })
    return null
  }

  /** A call of `caller` starts. */
  const begin = (caller: string, action: string, session = 'chat') => send({ session, caller, active: true, stopped: false, action, detail: '' })
  /** The call ends by itself. */
  const end = (caller: string, action: string, session = 'chat') => send({ session, caller, active: false, stopped: false, action, detail: '' })
  /** The chat of `caller` is stopped. */
  const stop = (caller: string, session = 'chat') => send({ session, caller, active: false, stopped: true, action: '', detail: '' })
  const send = (payload: AgentActivity) => act(async () => shell.emit({ payload }))
  const turn = (lane: string, running: boolean) => act(async () => markLaneStreaming(lane, running))
  const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms))

  beforeEach(async () => {
    vi.useFakeTimers()
    resetStreamActivity()
    onStart.mockClear()
    root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe />))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
  })

  /** Scenario: an ordinary turn: the banner lingers after a call, the frame stays until the turn ends. */
  it('drives for the whole turn', async () => {
    await turn('main', true)
    expect(shown()).toEqual({ action: null, driving: false })
    await begin('main', 'navigate')
    expect(onStart).toHaveBeenCalledTimes(1)
    await end('main', 'navigate')
    expect(shown()).toEqual({ action: 'navigate', driving: true })
    await pass(1500)
    expect(shown()).toEqual({ action: null, driving: true })
    await turn('main', false)
    expect(shown().driving).toBe(false)
    // The next turn counts only once it uses the browser.
    await turn('main', true)
    expect(shown().driving).toBe(false)
  })

  /** Scenario: a call that starts while the previous one lingers is not cleared by the old timer. */
  it('keeps a new call past the lingering of the previous one', async () => {
    await turn('main', true)
    await begin('main', 'read')
    await end('main', 'read')
    await pass(1000)
    await begin('main', 'wait')
    await pass(5000)
    expect(shown()).toEqual({ action: 'wait', driving: true })
  })

  /**
   * Scenario (the reported bug): Stop during a long wait. Banner and frame go at once, while the turn
   * is still closing, and the late end of the interrupted call does not bring them back.
   */
  it('lets go at once on Stop', async () => {
    await turn('main', true)
    await begin('main', 'wait')
    await stop('main')
    expect(shown()).toEqual({ action: null, driving: false })
    await send({ session: 'chat', caller: 'main', active: false, stopped: true, action: 'wait', detail: '' })
    expect(shown()).toEqual({ action: null, driving: false })
  })

  /** Scenario: the stopped chat used the browser; another chat that never did goes on answering. */
  it('is not held by another chat that is answering', async () => {
    await turn('main', true)
    await turn('side-1', true)
    await begin('main', 'read')
    await end('main', 'read')
    await pass(1500)
    await turn('main', false)
    expect(shown().driving).toBe(false)
  })

  /** Scenario: the chat is stopped while its side thread is using the browser: the panel still shows it. */
  it('does not hide what a side thread is doing', async () => {
    await turn('main', true)
    await turn('side-1', true)
    await begin('main', 'read')
    await end('main', 'read')
    await begin('side-1', 'click')
    await stop('main')
    await end('main', 'read')
    await pass(1500)
    expect(shown()).toEqual({ action: 'click', driving: true })
    await stop('side-1')
    expect(shown()).toEqual({ action: null, driving: false })
  })

  /**
   * Scenario: another chat browses on its own tabs: this panel shows nothing of it and does not open, but
   * knows that the browser is in use until that turn ends.
   */
  it('ignores the other chats, except that the browser is busy', async () => {
    await turn('side-1', true)
    await begin('side-1', 'navigate', 'other')
    expect(shown()).toEqual({ action: null, driving: false })
    expect(onStart).not.toHaveBeenCalled()
    await end('side-1', 'navigate', 'other')
    expect(captured.value.busyElsewhere).toBe(true)
    await turn('side-1', false)
    expect(captured.value.busyElsewhere).toBe(false)
    // The same pi then answers this chat.
    await turn('side-1', true)
    await begin('side-1', 'read')
    expect(captured.value).toMatchObject({ driving: true, busyElsewhere: false })
  })

  /** Scenario: an automation has no chat turn to follow: it drives during its calls only. */
  it('shows an automation call by call', async () => {
    await begin('automation', 'read')
    expect(shown()).toEqual({ action: 'read', driving: true })
    await end('automation', 'read')
    await pass(1500)
    expect(shown()).toEqual({ action: null, driving: false })
  })
})
