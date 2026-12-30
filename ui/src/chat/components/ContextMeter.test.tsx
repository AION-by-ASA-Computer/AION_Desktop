// @vitest-environment happy-dom
/** Tests of `ContextMeter`: the button, the popover, the groups that open and the keyboard. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ContextMeter } from '@/chat/components/ContextMeter'
import type { ContextBudgetState } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BUDGET: ContextBudgetState = {
  total: 40_000,
  maxPrompt: 200_000,
  trigger: 184_000,
  messageCount: 4,
  parts: [
    { key: 'plugins', tokens: 10_000, items: [{ key: 'mcp:plugin_acme_db', tokens: 9_000 }, { key: 'skill:xlsx', tokens: 1_000 }] },
    { key: 'tools', tokens: 30_000, items: [{ key: 'mcp__browser__navigate', tokens: 30_000 }] },
  ],
}

let root: Root
let host: HTMLElement
const render = (modelWindow?: number) => act(async () => root.render(<ContextMeter budget={BUDGET} modelWindow={modelWindow} />))
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!
const dialog = () => host.querySelector('[role="dialog"]')

beforeEach(async () => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await render()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('ContextMeter', () => {
  it('shows the share of the window, and follows the model selected', async () => {
    expect(button('20%').getAttribute('aria-label')).toBe(t('chat.context_budget.button', { pct: '20' }))
    await render(400_000)
    expect(button('10%')).toBeTruthy()
  })

  it('opens on the groups; a group opens on readable names', async () => {
    expect(dialog()).toBeNull()
    await act(async () => button('20%').click())
    expect(dialog()?.textContent).toContain(t('chat.context_budget.parts.tools'))
    expect(dialog()?.textContent).not.toContain('acme db')
    await act(async () => button(t('chat.context_budget.parts.plugins')).click())
    expect(dialog()?.textContent).toContain('acme db')
    expect(dialog()?.textContent).toContain(t('chat.context_budget.items.skill', { name: 'xlsx' }))
    // One group at a time.
    await act(async () => button(t('chat.context_budget.parts.tools')).click())
    expect(dialog()?.textContent).toContain(t('browser.tools.navigate'))
    expect(dialog()?.textContent).not.toContain('acme db')
  })

  it('closes with Escape, giving the focus back, and with a click elsewhere', async () => {
    await act(async () => button('20%').click())
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(button('20%'))
    await act(async () => button('20%').click())
    await act(async () => void document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(dialog()).toBeNull()
  })
})
