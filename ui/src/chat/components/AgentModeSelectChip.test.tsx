// @vitest-environment happy-dom
/**
 * Tests of the composer's Plan Mode chip: it offers only Normale / Piano on the desktop and reports the
 * choice. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentModeSelectChip } from '@/chat/components/AgentModeSelectChip'
import { t } from '@/i18n/i18n-store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const onChange = vi.fn()

function Harness({ initial = 'normal' as 'normal' | 'plan' }) {
  const [open, setOpen] = useState(false)
  return <AgentModeSelectChip mode={initial} onChange={onChange} open={open} onOpenChange={setOpen} />
}

beforeEach(() => {
  onChange.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('AgentModeSelectChip', () => {
  /** Scenario: the menu lists exactly the two desktop modes and picking Piano reports it. */
  it('offers only Normale and Piano', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => void host.querySelector('button')!.click())
    // The rows are `role="button"` divs (ComposerOptionRow).
    const rows = Array.from(host.querySelectorAll('[role="button"]')) as HTMLElement[]
    expect(rows).toHaveLength(2)
    expect(host.textContent).not.toContain(t('chat.agent_mode.deep_research'))
    await act(async () => void rows[1]!.click())
    expect(onChange).toHaveBeenCalledWith('plan')
  })

  /** Scenario: the chip label shows the active mode. */
  it('shows the active mode', async () => {
    await act(async () => root.render(<Harness initial="plan" />))
    expect(host.querySelector('button')!.textContent).toContain(t('chat.agent_mode.plan'))
  })
})
