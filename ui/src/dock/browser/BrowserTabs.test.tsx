// @vitest-environment happy-dom
/**
 * Tests of the tab strip (BrowserTabs.tsx) and of the hook that feeds it (session.ts): what the user sees
 * and can do with the tabs of a chat, and that events of other chats or out of order change nothing.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BrowserTabs } from './BrowserTabs'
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

describe('BrowserTabs', () => {
  const on = { select: vi.fn(), close: vi.fn(), open: vi.fn() }
  const render = (tabs: BrowserTab[], agentDrives = false) =>
    act(async () =>
      root.render(<BrowserTabs view={view(tabs)} agentDrives={agentDrives} panelId="p" onSelect={on.select} onClose={on.close} onOpen={on.open} />),
    )
  const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
  const add = () => host.querySelector<HTMLElement>('button[aria-disabled]')!
  const press = (el: HTMLElement, key: string) => act(async () => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))

  beforeEach(() => vi.clearAllMocks())

  /** Scenario: pick, close and add a tab with the mouse; only the shown one is a tab stop. */
  it('selects, closes and opens', async () => {
    await render([tab('t1', { shown: true }), tab('t2')])
    expect(tabs().map((t) => [t.getAttribute('aria-selected'), t.tabIndex])).toEqual([['true', 0], ['false', -1]])
    await act(async () => tabs()[1]!.click())
    expect(on.select).toHaveBeenCalledWith('t2')
    await act(async () => host.querySelector<HTMLElement>('[aria-label="browser.tab_close Page t2"]')!.click())
    expect(on.close).toHaveBeenCalledWith('t2')
    await act(async () => add().click())
    expect(on.open).toHaveBeenCalledTimes(1)
  })

  /** Scenario: at the limit "+" does nothing and says why. */
  it('explains the limit', async () => {
    await render(['t1', 't2', 't3', 't4', 't5'].map((id) => tab(id)))
    await act(async () => add().click())
    expect(on.open).not.toHaveBeenCalled()
    expect(add().title).toBe('browser.tab_limit 5')
  })

  /** Scenario: arrows go round the strip, Home and End jump, Delete closes. */
  it('works from the keyboard', async () => {
    await render([tab('t1', { shown: true }), tab('t2'), tab('t3')])
    for (const [key, id] of [['ArrowRight', 't2'], ['ArrowLeft', 't3'], ['End', 't3'], ['Home', 't1']] as const) {
      await press(tabs()[0]!, key)
      expect(on.select).toHaveBeenLastCalledWith(id)
    }
    await press(tabs()[1]!, 'Delete')
    expect(on.close).toHaveBeenCalledWith('t2')
  })

  /** Scenario: the agent's tab is marked while it works, not when its turn is over. */
  it('marks the tab of a working agent', async () => {
    const mark = () => host.querySelectorAll('[role="img"][aria-label="browser.tab_agent"]').length
    await render([tab('t1', { shown: true }), tab('t2', { agent: true })], true)
    expect(mark()).toBe(1)
    await render([tab('t1', { shown: true }), tab('t2', { agent: true })], false)
    expect(mark()).toBe(0)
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
