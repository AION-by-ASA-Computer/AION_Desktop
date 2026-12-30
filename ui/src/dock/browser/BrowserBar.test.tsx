// @vitest-environment happy-dom
/**
 * Tests of the browser bar (BrowserBar.tsx, AddressField.tsx): who drives is said in the address field, control
 * passes from there, an address is written and given up, and the other panels of the dock stay reachable.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Globe } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BrowserBar } from './BrowserBar'

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@/i18n/use-t', () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${Object.values(vars).join(' ')}` : key),
}))

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

describe('BrowserBar', () => {
  const on = { onHistory: vi.fn(), onEditing: vi.fn(), onNavigate: vi.fn(), onWindow: vi.fn(), onTake: vi.fn(), onRelease: vi.fn() }
  const dock = {
    panels: [
      { id: 'artifacts', label: 'Artifacts', icon: Globe },
      { id: 'browser', label: 'Browser', icon: Globe },
    ],
    current: 'browser',
    onOpen: vi.fn(),
    onClose: vi.fn(),
  }
  const render = (over: Partial<Parameters<typeof BrowserBar>[0]> = {}) =>
    act(async () =>
      root.render(
        <BrowserBar
          dock={dock}
          live
          page={{ url: 'https://www.a.it/x', title: 'A', loading: false }}
          tabs={null}
          control={{ mode: 'agent' }}
          agent={null}
          inWindow={false}
          busyElsewhere={false}
          {...on}
          {...over}
        />,
      ),
    )
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
  const byText = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!
  const input = () => host.querySelector('input')!
  const said = () => host.querySelector('.sr-only[role="status"]')!.textContent
  const click = (el: HTMLElement | null) => act(async () => el!.click())
  /** Types as a user does: through the native setter, or React does not see the change. */
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })

  beforeEach(() => vi.clearAllMocks())

  /** Scenario: nobody works, then the agent does, then the user takes over and gives back. */
  it('says who drives and passes control', async () => {
    await render()
    expect(said()).toBe('')
    expect(button('browser.take_control')).toBeNull()
    await render({ agent: { text: 'AION reads the page', short: 'AION reads' } })
    expect(said()).toBe('AION reads the page')
    await click(button('browser.take_control'))
    expect(on.onTake).toHaveBeenCalledTimes(1)
    await render({ control: { mode: 'user' } })
    expect(said()).toBe('browser.user_waits')
    await click(button('browser.give_back'))
    expect(on.onRelease).toHaveBeenCalledWith()
  })

  /** Scenario: the agent asks for a sign-in: "done" and "cancel" are told apart. */
  it('shows what the agent asks', async () => {
    await render({ control: { mode: 'handoff', reason: 'sign in', kind: 'login' } })
    expect(host.textContent).toContain('browser.handoff_title sign in')
    await click(byText('browser.handoff_done'))
    expect(on.onRelease).toHaveBeenLastCalledWith()
    await click(byText('browser.handoff_cancel'))
    expect(on.onRelease).toHaveBeenLastCalledWith(true)
  })

  /** Scenario: the page moves while the user writes: their text stays; Esc goes back to the page. */
  it('keeps what the user writes', async () => {
    await render()
    await act(async () => input().focus())
    expect(on.onEditing).toHaveBeenLastCalledWith(true)
    await type('b.it')
    await render({ page: { url: 'https://c.it/', title: 'C', loading: false } })
    expect(input().value).toBe('b.it')
    await act(async () => void input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(input().value).toBe('https://c.it/')
    expect(on.onNavigate).not.toHaveBeenCalled()
  })

  /** Scenario: Enter asks for the address while it is still known which tab it was written for. */
  it('navigates before it stops editing', async () => {
    await render()
    await act(async () => input().focus())
    await type(' b.it ')
    await act(async () => void host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(on.onNavigate).toHaveBeenCalledWith('b.it')
    expect(on.onEditing).toHaveBeenLastCalledWith(false)
    expect(on.onNavigate.mock.invocationCallOrder[0]!).toBeLessThan(on.onEditing.mock.invocationCallOrder.at(-1)!)
  })

  /** Scenario: the bar replaces the tab bar of the dock also when the browser does not work. */
  it('leads to the other panels in every state', async () => {
    await render({ live: false })
    await click(button('dock.switch'))
    await click([...host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')][0]!)
    expect(dock.onOpen).toHaveBeenCalledWith('artifacts')
    await click(button('dock.close'))
    expect(dock.onClose).toHaveBeenCalledTimes(1)
  })
})
