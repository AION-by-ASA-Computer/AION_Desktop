// @vitest-environment happy-dom
/**
 * Tests of the tabs in the browser bar (BrowserTabs.tsx) and of the hook that feeds it (session.ts): what the user sees
 * and can do with the tabs of a chat, and that events of other chats or out of order change nothing.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TabChips, TabsMenu } from './BrowserTabs'
import { newerTabs, tabLabel, useBrowserTabs, type BrowserTab, type BrowserTabs as TabsView } from './session'

/** The shell: answer of `browser_tabs_get` and the listener of `browser://tabs`. */
const shell: { answer: TabsView | null; emit: (event: { payload: TabsView }) => void } = { answer: null, emit: () => {} }
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => shell.answer }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_name: string, handler: typeof shell.emit) => {
    shell.emit = handler
    return () => {}
  },
}))
vi.mock('@/i18n/use-t', () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${Object.values(vars).join(' ')}` : key),
}))

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const tab = (id: string, over: Partial<BrowserTab> = {}): BrowserTab => ({
  id,
  title: `Page ${id}`,
  url: `https://${id}.example/`,
  loading: false,
  shown: false,
  agent: false,
  ...over,
})
const view = (tabs: BrowserTab[], over: Partial<TabsView> = {}): TabsView => ({ session: 'chat', rev: 1, tabs, limit: 5, ...over })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

/** The buttons and the menus of the bar, found by their accessible name. */
const named = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)
const press = (el: Element, key: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
const click = (el: Element | null) => act(async () => (el as HTMLElement).click())

describe('BrowserTabs', () => {
  const on = { onSelect: vi.fn(), onClose: vi.fn(), onOpen: vi.fn(), onWindow: vi.fn() }
  const render = (tabs: BrowserTab[], { agentDrives = false, windowBusy = null as string | null } = {}) =>
    act(async () =>
      root.render(
        <>
          <TabChips view={view(tabs)} agentDrives={agentDrives} {...on} />
          <TabsMenu view={view(tabs)} agentDrives={agentDrives} windowBusy={windowBusy} {...on} />
        </>,
      ),
    )
  const counter = () => host.querySelector<HTMLElement>('[aria-haspopup="menu"]')!
  const entries = () => [...host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  const entry = (label: string) => [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent === label)!

  beforeEach(() => vi.clearAllMocks())

  /** Scenario: the other tabs have a mark each, the shown one does not: it is the address field. */
  it('shows the other tabs next to the field', async () => {
    await render([tab('t1', { shown: true }), tab('t2')])
    expect(named('Page t1')).toBeNull()
    await click(named('Page t2'))
    expect(on.onSelect).toHaveBeenCalledWith('t2')
    await press(named('Page t2')!, 'Delete')
    expect(on.onClose).toHaveBeenCalledWith('t2')
  })

  /** Scenario: the list has every tab; choosing one closes it, closing a tab does not. */
  it('changes, closes and opens tabs from the list', async () => {
    const tabs = [tab('t1', { shown: true }), tab('t2')]
    await render(tabs)
    await click(counter())
    expect(entries().map((e) => e.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    await click(named('browser.tab_close Page t2'))
    expect(on.onClose).toHaveBeenCalledWith('t2')
    expect(entries()).toHaveLength(2)
    await click(entries()[1]!)
    expect(on.onSelect).toHaveBeenCalledWith('t2')
    expect(entries()).toHaveLength(0)
    await click(counter())
    await click(entry('browser.tab_new'))
    expect(on.onOpen).toHaveBeenCalledTimes(1)
  })

  /** Scenario: at the limit "new tab" does nothing and says why; so does the window another chat needs. */
  it('explains what cannot be done', async () => {
    await render(['t1', 't2', 't3', 't4', 't5'].map((id) => tab(id)), { windowBusy: 'busy' })
    await click(counter())
    await click(entry('browser.tab_limit 5'))
    await click(entry('busy'))
    expect(on.onOpen).not.toHaveBeenCalled()
    expect(on.onWindow).not.toHaveBeenCalled()
  })

  /** Scenario: the list from the keyboard: it opens on the shown tab, Delete closes one and the focus stays in it. */
  it('works from the keyboard', async () => {
    await render([tab('t1'), tab('t2', { shown: true }), tab('t3')])
    counter().focus()
    await press(counter(), 'ArrowDown')
    expect(document.activeElement).toBe(entries()[1])
    await press(document.activeElement!, 'ArrowDown')
    await press(document.activeElement!, 'Delete')
    expect(on.onClose).toHaveBeenCalledWith('t3')
    await render([tab('t1'), tab('t2', { shown: true })])
    expect(document.activeElement).toBe(entries()[1])
    await press(document.activeElement!, 'Escape')
    expect(entries()).toHaveLength(0)
    expect(document.activeElement).toBe(counter())
  })

  /** Scenario: the agent's tab is marked while it works, not when its turn is over. */
  it('marks the tab of a working agent', async () => {
    const tabs = [tab('t1', { shown: true }), tab('t2', { agent: true })]
    await render(tabs, { agentDrives: true })
    expect(named('Page t2 · browser.tab_agent')).not.toBeNull()
    await render(tabs)
    expect(named('Page t2 · browser.tab_agent')).toBeNull()
  })

  /** A tab without a title is called by its site, a blank one "new tab". */
  it('names every tab', () => {
    expect(tabLabel({ title: 'A', url: 'https://a.it/' }, 'new')).toBe('A')
    expect(tabLabel({ title: ' ', url: 'https://a.it/x' }, 'new')).toBe('a.it')
    expect(tabLabel({ title: '', url: 'about:blank' }, 'new')).toBe('new')
    expect(tabLabel({ title: '', url: '' }, 'new')).toBe('new')
  })
})

describe('useBrowserTabs', () => {
  const seen: { value: TabsView | null } = { value: null }
  function Probe() {
    const value = useBrowserTabs('chat')
    // Read by the test after `act`: a plain mirror of the hook.
    return <i ref={() => void (seen.value = value)} />
  }
  const ids = () => seen.value?.tabs.map((t) => t.id)
  const emit = (payload: TabsView) => act(async () => shell.emit({ payload }))

  /** Scenario: two chats browse together: the strip follows only its own, and drops a late event. */
  it('follows its own chat, in order', async () => {
    shell.answer = view([tab('t1')], { rev: 3 })
    await act(async () => root.render(<Probe />))
    expect(ids()).toEqual(['t1'])
    await emit(view([tab('t9')], { session: 'other', rev: 9 }))
    expect(ids()).toEqual(['t1'])
    await emit(view([tab('t1'), tab('t2')], { rev: 5 }))
    await emit(view([], { rev: 4 }))
    expect(ids()).toEqual(['t1', 't2'])
  })

  /** Another session always replaces, whatever its number: the counters are not comparable. */
  it('compares only strips of the same chat', () => {
    const [a, b] = [view([], { rev: 7 }), view([], { session: 'other', rev: 1 })]
    expect(newerTabs(a, b)).toBe(b)
    expect(newerTabs(null, a)).toBe(a)
  })
})
