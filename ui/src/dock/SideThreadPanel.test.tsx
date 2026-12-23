// @vitest-environment happy-dom
/**
 * Tests of a side thread from the user's side: the state hook (`useSideThreads`) with the panel on top
 * of the real turn store and the in-memory data, and a chat port the test drives by hand.
 */
import { act, useCallback, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetPanelStates } from '@/chat/side-thread/panel-state'
import { useSideThreads, type SideThreadsApi } from '@/chat/side-thread/useSideThreads'
import { getTurn, resetTurnStore } from '@/chat/turn-store'
import { createAppData, type AppData } from '@/data'
import type { RunTurnInput } from '@/data/chat'
import { DataProvider } from '@/data/DataProvider'
import type { ChatChunk } from '@/domain/sse/types'
import { ShellProvider } from '@/shell/ShellProvider'
import { useShellActions } from '@/shell/shell-context'
import { navigate } from '@/router'

import { SideThreadPanel } from './SideThreadPanel'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SETTINGS = { model: 'p/m', thinking: 'off' as const, profileSlug: undefined }
const PASSAGE = { messageId: 'a1', anchor: { quote: 'sales fell' }, truncated: false }

let root: Root
let host: HTMLElement
let data: AppData
let api: SideThreadsApi
let refreshSidebar: () => Promise<void>
/** Turns started so far, each fed and closed by the test. */
let turns: { input: RunTurnInput; push: (c: ChatChunk) => void; end: () => void }[]

/** Chat port whose turns wait for the test, and store nothing by themselves. */
function manualTurn(input: RunTurnInput): AsyncIterable<ChatChunk> {
  const queue: ChatChunk[] = []
  let ended = false
  let wake: () => void = () => {}
  turns.push({
    input,
    push: (c) => (queue.push(c), wake()),
    end: () => ((ended = true), wake()),
  })
  return (async function* () {
    for (;;) {
      while (queue.length) yield queue.shift()!
      if (ended) return
      await new Promise<void>((r) => (wake = r))
    }
  })()
}

/** What `ChatView` does with the hook and the panel, without the transcript. Two copies, like the shell. */
function Probe({ open, copies }: { open: boolean; copies: number }) {
  const threads = useSideThreads('c1', useCallback(() => {}, []))
  const { refreshThreads } = useShellActions()
  useEffect(() => {
    api = threads
    refreshSidebar = refreshThreads
  })
  const { target } = threads
  if (!open || !target) return null
  const panel = (
    <SideThreadPanel
      key={target.kind === 'thread' ? target.thread.id : `draft:${threads.focusKey}`}
      target={target}
      threads={threads.threads}
      settings={SETTINGS}
      ensureThread={threads.ensureThread}
      passageMissing={false}
      onRevealPassage={() => {}}
      onSelectThread={threads.openThread}
      focusKey={threads.focusKey}
      toolsView="full"
      onOpenFile={() => {}}
    />
  )
  return copies === 1 ? panel : Array.from({ length: copies }, (_, i) => <div key={i}>{panel}</div>)
}

async function render(open = true, copies = 1) {
  await act(async () => {
    root.render(
      <DataProvider value={data}>
        <ShellProvider>
          <Probe open={open} copies={copies} />
        </ShellProvider>
      </DataProvider>,
    )
  })
}

/** Let promises, effects and the short refresh timers run. */
const settle = (ms = 0) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))
const text = () => host.textContent ?? ''

beforeEach(async () => {
  resetTurnStore()
  resetPanelStates()
  turns = []
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
  navigate('/c/c1')
  data = createAppData()
  data = { ...data, chat: { ...data.chat, runTurn: manualTurn, stop: async () => {} } }
  await data.conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'How did it go?' })
  await data.conversations.upsertMessage('c1', { id: 'a1', role: 'assistant', content: 'In May sales fell.' })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('side thread panel', () => {
  /**
   * Scenario: a passage opens a draft that stores nothing; the first question creates the thread and
   * the answer, already streaming, is still there once the panel shows the new thread.
   */
  it('creates the thread on the first question without losing the stream', async () => {
    await render()
    await act(async () => api.openSelection(PASSAGE))
    expect(text()).toContain('sales fell')
    expect(await data.sideThreads.list('c1')).toHaveLength(0)

    const starter = [...host.querySelectorAll('button')].find((b) => b.className.includes('rounded-full border'))!
    const question = starter.textContent!
    await act(async () => starter.click())
    await settle()
    const [thread] = await data.sideThreads.list('c1')
    expect(api.target).toMatchObject({ kind: 'thread', thread: { id: thread!.id } })
    expect(turns).toHaveLength(1)
    expect(turns[0]!.input).toMatchObject({ conversationId: thread!.id, prompt: question, agentMode: 'normal', model: 'p/m' })

    await act(async () => turns[0]!.push({ type: 'token', content: 'Because of the weather' } as ChatChunk))
    await settle()
    expect(text()).toContain(question)
    expect(text()).toContain('Because of the weather')
  })

  /** Scenario: the thread cannot be created; the reason is shown and the question can be sent again. */
  it('keeps the question when the creation fails', async () => {
    const create = vi.spyOn(data.sideThreads, 'create').mockRejectedValueOnce(new Error('disk full'))
    await render()
    await act(async () => api.openSelection(PASSAGE))
    await act(async () => host.querySelector<HTMLButtonElement>('button.rounded-full')!.click())
    await settle()
    expect(host.querySelector('[role=alert]')?.textContent).toContain('disk full')
    expect(turns).toHaveLength(0)

    const retry = host.querySelector<HTMLButtonElement>('[role=alert] button')!
    await act(async () => retry.click())
    await settle()
    expect(create).toHaveBeenCalledTimes(2)
    expect(turns).toHaveLength(1)
    expect(host.querySelector('[role=alert]')).toBeNull()
  })

  /** Scenario: every side process is busy, so nothing is stored; the question is given back. */
  it('gives the question back when the turn is refused', async () => {
    const thread = await data.sideThreads.create({ conversationId: 'c1', parentMessageId: 'a1', anchor: PASSAGE.anchor })
    await render()
    await act(async () => api.openThread(thread.id))
    await settle()
    await act(async () => host.querySelector<HTMLButtonElement>('button.rounded-full')!.click())
    await settle()
    await act(async () => {
      turns[0]!.push({ type: 'error', content: 'all busy' } as ChatChunk)
      turns[0]!.end()
    })
    // The transcript is re-read a few times first, in case the answer is only late.
    await act(async () => vi.waitFor(() => expect(getTurn(thread.id)).toBeUndefined(), 5000))
    expect(host.querySelector('[role=alert]')?.textContent).toContain('all busy')
    // Dismissing puts the text back in the composer.
    await act(async () => host.querySelectorAll<HTMLButtonElement>('[role=alert] button')[1]!.click())
    expect(host.querySelector('textarea')!.value).toBe(turns[0]!.input.prompt)
  })

  /** Scenario: the panel is closed while the thread answers; reopened, the answer went on. */
  it('keeps answering with the panel closed', async () => {
    const thread = await data.sideThreads.create({ conversationId: 'c1', parentMessageId: 'a1', anchor: PASSAGE.anchor })
    await render()
    await act(async () => api.openThread(thread.id))
    await settle()
    await act(async () => host.querySelector<HTMLButtonElement>('button.rounded-full')!.click())
    await settle()
    await render(false)
    await act(async () => turns[0]!.push({ type: 'token', content: 'still here' } as ChatChunk))
    await render(true)
    await settle()
    expect(text()).toContain('still here')
  })

  /**
   * Scenario: the shell mounts the dock twice, for wide and narrow windows. Text typed in one copy and
   * an error dismissed there must read the same in the other, which shows up when the window is resized.
   */
  it('keeps its two copies on the same text and error', async () => {
    vi.spyOn(data.sideThreads, 'create').mockRejectedValueOnce(new Error('disk full'))
    await render(true, 2)
    await act(async () => api.openSelection(PASSAGE))
    await act(async () => host.querySelector<HTMLButtonElement>('button.rounded-full')!.click())
    await settle()
    expect(host.querySelectorAll('[role=alert]')).toHaveLength(2)

    await act(async () => host.querySelectorAll<HTMLButtonElement>('[role=alert] button')[1]!.click())
    expect(host.querySelectorAll('[role=alert]')).toHaveLength(0)
    const [first, second] = [...host.querySelectorAll('textarea')].map((area) => area.value)
    expect(first).not.toBe('')
    expect(second).toBe(first)
  })

  /** Scenario: a question half written, then the panel is closed and opened again: the text is still there. */
  it('keeps the unsent text when the panel closes', async () => {
    await render()
    await act(async () => api.openSelection(PASSAGE))
    const area = host.querySelector('textarea')!
    await act(async () => {
      // The native setter: React ignores a value assigned through its own tracked property.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'And in')
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await render(false)
    await render(true)
    expect(host.querySelector('textarea')!.value).toBe('And in')
  })
})

describe('useSideThreads', () => {
  /** Scenario: the same passage is selected again: its thread is reopened instead of a second draft. */
  it('reopens the thread of a passage', async () => {
    const thread = await data.sideThreads.create({ conversationId: 'c1', parentMessageId: 'a1', anchor: PASSAGE.anchor })
    await render()
    await act(async () => api.openSelection(PASSAGE))
    expect(api.target).toMatchObject({ kind: 'thread', thread: { id: thread.id } })
    expect(api.byMessage.get('a1')).toHaveLength(1)
  })

  /** Scenario: `?thread=` opens that thread once; a deleted thread leaves the panel. */
  it('follows the deep link and drops a deleted thread', async () => {
    const thread = await data.sideThreads.create({ conversationId: 'c1', parentMessageId: 'a1', anchor: PASSAGE.anchor })
    navigate(`/c/c1?thread=${thread.id}`)
    await render()
    await settle()
    expect(api.target).toMatchObject({ kind: 'thread', thread: { id: thread.id } })

    await data.conversations.delete(thread.id)
    // The sidebar re-reads its list after every deletion: that is the signal.
    await act(async () => refreshSidebar())
    await settle()
    expect(api.target).toBeNull()
    expect(api.threads).toEqual([])
  })
})
