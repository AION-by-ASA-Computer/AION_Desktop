// @vitest-environment happy-dom
/**
 * Tests of the Models section over the mock backend used by the plain browser: the tab in the address, the room a
 * model would take on the memory bar, starting a model, and the dialogs. Rendered with react-dom + `act`.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setLocale, t } from '@/i18n/i18n-store'
import { navigate } from '@/router'
import { ModelsSection } from './ModelsSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const m = (key: string, vars?: Record<string, string>) => t(`desktop.models.${key}`, vars)

/** The mock answers after a short delay: retries until the check passes. */
const until = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 4000, interval: 30 })
const open = (tab: string) =>
  act(async () => {
    navigate(`/settings/models${tab}`)
    root.render(<ModelsSection />)
  })
const button = (text: string, within: ParentNode = host) => [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text)
const click = (el: Element | undefined | null) => act(async () => (el as HTMLElement).click())
const row = (name: string) => host.querySelector(`article[aria-label="${name}"]`)
const activeTab = () => host.querySelector('[role=tab][aria-selected=true]')?.textContent

beforeEach(() => {
  localStorage.clear()
  setLocale('en')
  host = document.body.appendChild(document.createElement('div'))
  host.id = 'root'
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('ModelsSection', () => {
  /** An address opens its tab, an unknown one the first; choosing a tab changes the address. */
  it('keeps the open tab in the address', async () => {
    await open('?tab=remote')
    expect(activeTab()).toBe(m('tab.remote'))
    await click(button(m('tab.engines')))
    expect(window.location.search).toBe('?tab=engines')
    expect(activeTab()).toBe(m('tab.engines'))
    await open('?tab=nope')
    expect(activeTab()).toContain(m('tab.ready'))
  })

  /** Pointing at a model shows on the memory bar the room it would take, in the colour of its verdict. */
  it('previews the memory of the model under the pointer', async () => {
    await open('')
    await until(() => expect(row('Qwen3 14B')).toBeTruthy())
    expect(host.querySelector('.md-need')).toBeNull()
    await act(async () => button(m('start'), row('Qwen3 14B')!)!.focus())
    await until(() => expect(host.querySelector('.md-need')?.classList.contains('tight')).toBe(true))
    expect(host.textContent).toContain(m('stage.needs', { name: 'Qwen3 14B', need: '14 GB' }))
  })

  /** The advanced settings open in a dialog: the app behind it is inert, Escape closes it. */
  it('traps the focus in the dialog and closes it with Escape', async () => {
    await open('')
    await until(() => expect(row('Qwen3 8B')).toBeTruthy())
    await click(button(m('adv.open'), row('Qwen3 8B')!))
    expect(document.querySelector('[role=dialog]')?.textContent).toContain(m('adv.title'))
    expect(host.inert).toBe(true)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(host.inert).toBe(false)
  })

  /** Deleting a downloaded version asks first: getting it back means downloading gigabytes again. */
  it('asks before deleting a downloaded model', async () => {
    await open('?tab=discover')
    await until(() => expect(row('Qwen3 14B')).toBeTruthy())
    await click(button(`${m('delete')} Qwen3 14B Q4_K_M`))
    expect(document.querySelector('[role=dialog]')?.textContent).toContain(m('deleteTitle'))
  })

  /** Start on a row brings the model to the top; the row says it is in use. */
  it('starts a model', async () => {
    await open('')
    await until(() => expect(row('Qwen3 8B')).toBeTruthy())
    await click(button(m('start'), row('Qwen3 8B')!))
    await until(() => expect(host.querySelector('section h2')?.textContent).toBe('Qwen3 8B'))
    await until(() => expect(row('Qwen3 8B')?.textContent).toContain(m('runtime.active')))
  })
})
