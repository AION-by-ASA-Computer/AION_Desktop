// @vitest-environment happy-dom
/**
 * Test of a sidebar row (`ConversationRow`): the side threads nested in it (`SideThreadRows`) and its menu,
 * opened by the "..." button or by a right-click (`RowMenu`), over the in-memory store. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { markConversationStreaming, resetStreamActivity } from '@/lib/stream-activity'
import type { ChatExporter } from '@/shell/chat-export'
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
async function render(props: { currentId?: string; autoExpand?: boolean; branchCount?: number; exporter?: ChatExporter } = {}) {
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

describe('menu of a sidebar row', () => {
  const exporter: ChatExporter = async () => new Blob()
  /** Label of every entry of the open menu, wherever it is drawn; empty when closed. */
  const entries = () => [...document.querySelectorAll('.bg-popover button')].map((b) => b.textContent)
  const row = () => host.querySelector<HTMLElement>('a[href="/c/c1"]')!
  /** Right-click on `el` at a window position; returns the event, to see whether it was handled. */
  const rightClick = async (el: Element, clientX: number, clientY: number) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY })
    await act(async () => void el.dispatchEvent(event))
    return event
  }

  /** Scenario: the two ways to open the menu offer exactly the same entries, export included. */
  it('opens the same menu with a right-click and with the button', async () => {
    await render({ exporter })
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label]')!.click())
    const fromButton = entries()
    expect(fromButton).toHaveLength(4)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(entries()).toEqual([])

    const event = await rightClick(row(), 40, 50)
    expect(event.defaultPrevented).toBe(true)
    expect(entries()).toEqual(fromButton)
  })

  /** Scenario: the menu opens at the pointer, moved back inside the window near its edges. */
  it('stays inside the window', async () => {
    await render()
    await rightClick(row(), 40, 50)
    const panel = () => document.querySelector<HTMLElement>('.bg-popover')!
    expect([panel().style.left, panel().style.top]).toEqual(['40px', '50px'])
    await rightClick(row(), window.innerWidth, window.innerHeight)
    expect(parseInt(panel().style.left)).toBeLessThan(window.innerWidth)
    expect(parseInt(panel().style.top)).toBeLessThan(window.innerHeight)
  })

  /** Scenario: the entry opens the export dialog; without an exporter there is no entry. */
  it('offers the export only when there is an exporter', async () => {
    await render()
    await rightClick(row(), 40, 50)
    expect(entries()).toHaveLength(3)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))

    await render({ exporter })
    await rightClick(row(), 40, 50)
    const entry = [...document.querySelectorAll<HTMLButtonElement>('.bg-popover button')][2]!
    await act(async () => entry.click())
    expect(entries()).toEqual([])
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(2)
  })
})
