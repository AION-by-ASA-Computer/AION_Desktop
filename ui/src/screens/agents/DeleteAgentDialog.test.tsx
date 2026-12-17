// @vitest-environment happy-dom
/**
 * Tests of the delete confirmation of an agent: the deletion starts only after the name was typed by hand.
 * The comparison rule itself is covered in `agent-form.test.ts`.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentProfile } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { DeleteAgentDialog } from './DeleteAgentDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const agent: AgentProfile = { slug: 'a-1', name: 'Le mie email', description: '', instructions: '', builtin: false, updated_at: '', plugins: {} }

let root: Root
let host: HTMLElement
const onConfirm = vi.fn()

const input = () => host.querySelector<HTMLInputElement>('#ag-del-name')!
const submitButton = () => host.querySelector<HTMLButtonElement>('button[type=submit]')!

async function render(deleting = false) {
  await act(async () => root.render(<DeleteAgentDialog agent={agent} deleting={deleting} error={null} onConfirm={onConfirm} onClose={() => {}} />))
}

/** Set the field as typing would: through the native setter, so React sees the change. */
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** Submit the form directly, as Enter would if the browser did not check the disabled button. */
const submit = () => act(async () => void host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

beforeEach(async () => {
  onConfirm.mockClear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await render()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('DeleteAgentDialog', () => {
  /** Scenario: with no name or a wrong one the button is off and submitting does nothing; the exact name unlocks it. */
  it('deletes only after the exact name was typed', async () => {
    expect(submitButton().disabled).toBe(true)
    await type('le mie email')
    expect(submitButton().disabled).toBe(true)
    await submit()
    expect(onConfirm).not.toHaveBeenCalled()
    await type('Le mie email')
    expect(submitButton().disabled).toBe(false)
    await submit()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  /** Scenario: pasting or dropping the name is cancelled and explained; typing again removes the explanation. */
  it.each(['paste', 'drop'])('refuses text coming from a %s', async (kind) => {
    const event = new Event(kind, { bubbles: true, cancelable: true })
    await act(async () => void input().dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(host.textContent).toContain(t('desktop.agents.deleteNoPaste'))
    await type('L')
    expect(host.textContent).not.toContain(t('desktop.agents.deleteNoPaste'))
  })

  /** Scenario: Enter pressed again while the deletion runs must not start a second one. */
  it('does not confirm twice while deleting', async () => {
    await type('Le mie email')
    await render(true)
    await submit()
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
