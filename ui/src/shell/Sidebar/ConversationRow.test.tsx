// @vitest-environment happy-dom
/**
 * Test of the side threads nested in a sidebar row (`ConversationRow` + `SideThreadRows`), over the
 * in-memory store. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { markConversationStreaming, resetStreamActivity } from '@/lib/stream-activity'
import { ConversationRow } from './ConversationRow'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let data: AppData
const onSelect = vi.fn()

/** The dropdown toggle, present only when the row holds something. */
const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')
/** Links of the nested threads. */
const threadLinks = () => [...host.querySelectorAll<HTMLAnchorElement>('ul a')]

/** Create a thread of `c1` on `quote`. */
const addThread = (quote: string) =>
  data.sideThreads.create({ conversationId: 'c1', parentMessageId: 'a1', anchor: { quote, prefix: '', suffix: '' } })

/** Render the row of `c1` as the list currently describes it. */
async function render(props: { currentId?: string; autoExpand?: boolean; branchCount?: number } = {}) {
  const conv = (await data.conversations.list()).find((c) => c.id === 'c1')!
  await act(async () =>
    root.render(
      <DataProvider value={data}>
        <ConversationRow
          conv={conv}
          currentId=""
          isFavorite={false}
          onSelectConversation={onSelect}
          onRefresh={() => {}}
          branches={props.branchCount ? <p id="branches">branches</p> : undefined}
          {...props}
        />
      </DataProvider>,
    ),
  )
}

beforeEach(async () => {
  data = createAppData()
  await data.conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'Q' })
  await data.conversations.upsertMessage('c1', { id: 'a1', role: 'assistant', content: 'one two three' })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  onSelect.mockReset()
  resetStreamActivity()
})

describe('side threads in a sidebar row', () => {
  /** Scenario: a chat without threads or branches has nothing to open. */
  it('has no toggle when the row holds nothing', async () => {
    await render()
    expect(toggle()).toBeNull()
  })

  /** Scenario: threads are read only when the row is opened; a click on one opens it. */
  it('lists the threads on opening and opens the clicked one', async () => {
    const thread = await addThread('one')
    const list = vi.spyOn(data.sideThreads, 'list')
    await render()
    expect(toggle()!.textContent).toBe('1')
    expect(list).not.toHaveBeenCalled()

    await act(async () => toggle()!.click())
    expect(threadLinks().map((a) => a.textContent)).toEqual([thread.title || 'one'])
    await act(async () => threadLinks()[0]!.click())
    expect(onSelect).toHaveBeenCalledWith(thread.id)
  })

  /** Scenario: the toggle counts threads and branches together, threads are drawn first. */
  it('counts threads and branches and draws threads first', async () => {
    await addThread('one')
    await render({ branchCount: 2, autoExpand: true })
    expect(toggle()!.textContent).toBe('3')
    const position = host.querySelector('ul')!.compareDocumentPosition(host.querySelector('#branches')!)
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  /** Scenario: the open chat is a thread of this row: the row opens by itself and marks it. */
  it('marks the open thread and the one that is answering', async () => {
    const open = await addThread('one')
    const busy = await addThread('two')
    await render({ currentId: open.id, autoExpand: true })
    await act(async () => markConversationStreaming(busy.id, true))
    const [first, second] = threadLinks()
    expect(first!.getAttribute('aria-current')).toBe('page')
    expect(first!.getAttribute('aria-busy')).toBeNull()
    expect(second!.getAttribute('aria-busy')).toBe('true')
  })

  /** Scenario: a thread is created while the row is open: it appears with the refreshed list. */
  it('shows a new thread after the list is refreshed', async () => {
    await addThread('one')
    await render({ autoExpand: true })
    await addThread('two')
    await render({ autoExpand: true })
    expect(threadLinks()).toHaveLength(2)
  })
})
