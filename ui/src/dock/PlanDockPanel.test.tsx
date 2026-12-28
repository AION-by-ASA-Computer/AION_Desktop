// @vitest-environment happy-dom
/**
 * Tests of `PlanDockPanel`, the Plan Mode dock tab: editing and saving the draft, running the plan with
 * unsaved edits, discarding, the revision-conflict banner, the disabled state while a turn runs and the
 * read-only executing / done views. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PlanDockPanel, type PlanPanelActions } from '@/dock/PlanDockPanel'
import type { PlanExecutionState } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

const review = (texts: string[], revision = 1): PlanExecutionState => ({
  mode: 'plan',
  status: 'review',
  revision,
  steps: texts.map((text, i) => ({ step: i + 1, text, completed: false })),
})

const actions = (): PlanPanelActions => ({
  onSave: vi.fn(async () => {}),
  onExecute: vi.fn(),
  onAnswer: vi.fn(),
  onDiscard: vi.fn(async () => {}),
  onContinue: vi.fn(),
  onClose: vi.fn(),
})

async function render(state: PlanExecutionState, a: PlanPanelActions, busy = false) {
  await act(async () => {
    root.render(<PlanDockPanel state={state} busy={busy} {...a} />)
  })
}

/** The button whose text contains `label`. */
const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes(label)) as HTMLButtonElement
const inputs = () => Array.from(host.querySelectorAll('input')) as HTMLInputElement[]

/** Type into a controlled input (React listens to the native value setter + an `input` event). */
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })))

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('PlanDockPanel (review)', () => {
  /** Scenario: the agent left a question: the plan cannot be run, the main button opens the questions. */
  it('asks for the answers before running the plan', async () => {
    const a = actions()
    await render({ ...review(['read']), questions: [{ question: 'Which?', options: [], multiSelect: false }] }, a)
    expect(button(t('plan.panel.execute'))).toBeUndefined()
    await click(button(t('desktop.questions.plan_answer', { count: 1 })))
    expect(a.onAnswer).toHaveBeenCalled()
    expect(a.onExecute).not.toHaveBeenCalled()
  })

  /** Scenario: the user edits a step and saves; the save button is only enabled once the draft differs. */
  it('saves the edited steps', async () => {
    const a = actions()
    await render(review(['read', 'write']), a)
    expect(button(t('plan.panel.save')).disabled).toBe(true)
    await type(inputs()[1]!, 'write tests')
    expect(button(t('plan.panel.save')).disabled).toBe(false)
    await click(button(t('plan.panel.save')))
    expect(a.onSave).toHaveBeenCalledWith([{ text: 'read' }, { text: 'write tests' }])
  })

  /** Scenario: reorder, delete and add produce the expected draft order. */
  it('reorders, deletes and adds steps', async () => {
    const a = actions()
    await render(review(['a', 'b', 'c']), a)
    await click(host.querySelectorAll(`button[aria-label="${t('plan.panel.move_up')}"]`)[1]!) // b above a
    await click(host.querySelectorAll(`button[aria-label="${t('plan.panel.delete_step')}"]`)[2]!) // drop c
    await click(button(t('plan.panel.add_step')))
    await type(inputs()[2]!, 'd')
    await click(button(t('plan.panel.execute')))
    expect(a.onExecute).toHaveBeenCalledWith([{ text: 'b' }, { text: 'a' }, { text: 'd' }])
  })

  /** Scenario: "Esegui piano" runs the CURRENT draft, even with unsaved edits. */
  it('executes with the unsaved draft', async () => {
    const a = actions()
    await render(review(['one']), a)
    await type(inputs()[0]!, 'one edited')
    await click(button(t('plan.panel.execute')))
    expect(a.onExecute).toHaveBeenCalledWith([{ text: 'one edited' }])
    expect(a.onSave).not.toHaveBeenCalled()
  })

  /** Scenario: discard and "continue planning" call their callbacks. */
  it('discards and continues planning', async () => {
    const a = actions()
    await render(review(['one']), a)
    await click(button(t('plan.panel.continue')))
    expect(a.onContinue).toHaveBeenCalled()
    await click(button(t('plan.panel.discard')))
    expect(a.onDiscard).toHaveBeenCalled()
  })

  /** Scenario: a failing command shows the busy message for `plan_busy` and keeps the draft. */
  it('shows an inline message when the save is refused as plan_busy', async () => {
    const a = actions()
    a.onSave = vi.fn(async () => {
      throw new Error('plan_busy')
    })
    await render(review(['one']), a)
    await type(inputs()[0]!, 'x')
    await click(button(t('plan.panel.save')))
    expect(host.textContent).toContain(t('plan.panel.busy_error'))
    expect(inputs()[0]!.value).toBe('x')
  })

  /** Scenario: a new agent revision with unsaved edits asks which to keep; "keep mine" preserves the draft. */
  it('asks on a revision conflict and keeps the user draft', async () => {
    const a = actions()
    await render(review(['one', 'two']), a)
    await type(inputs()[0]!, 'mine')
    await render(review(['agent one', 'agent two', 'agent three'], 2), a)
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(inputs()[0]!.value).toBe('mine')
    await click(button(t('plan.panel.keep_mine')))
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(inputs()).toHaveLength(2)
  })

  /** Scenario: on a conflict, "use the agent's" replaces the draft with the new revision. */
  it('takes the agent version on request', async () => {
    const a = actions()
    await render(review(['one']), a)
    await type(inputs()[0]!, 'mine')
    await render(review(['agent one', 'agent two'], 2), a)
    await click(button(t('plan.panel.take_agent')))
    expect(inputs().map((i) => i.value)).toEqual(['agent one', 'agent two'])
  })

  /** Scenario: no unsaved edits → a new agent revision replaces the draft silently. */
  it('adopts a new revision without asking when the draft is clean', async () => {
    const a = actions()
    await render(review(['one']), a)
    await render(review(['one', 'two'], 2), a)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(inputs().map((i) => i.value)).toEqual(['one', 'two'])
  })

  /** Scenario: while a turn runs every control is disabled. */
  it('disables everything while busy', async () => {
    await render(review(['one']), actions(), true)
    const all = [...Array.from(host.querySelectorAll('button')), ...inputs()] as (HTMLButtonElement | HTMLInputElement)[]
    expect(all.length).toBeGreaterThan(0)
    expect(all.every((el) => el.disabled)).toBe(true)
    expect(host.textContent).toContain(t('plan.panel.busy_hint'))
  })
})

describe('PlanDockPanel (executing / done)', () => {
  /** Scenario: executing shows ticks and a progress bar, with no editing controls. */
  it('renders a read-only checklist with progress', async () => {
    const state: PlanExecutionState = {
      mode: 'execute',
      status: 'executing',
      revision: 2,
      steps: [
        { step: 1, text: 'a', completed: true },
        { step: 2, text: 'b', completed: false },
      ],
    }
    await render(state, actions())
    expect(host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('50')
    expect(host.querySelectorAll('input')).toHaveLength(0)
    expect(host.querySelectorAll('li[data-completed="true"]')).toHaveLength(1)
  })

  const executing: PlanExecutionState = {
    mode: 'execute',
    status: 'executing',
    revision: 2,
    steps: [{ step: 1, text: 'a', completed: false }],
  }

  /** Scenario: a stuck execution can be aborted from the panel; Interrompi reuses onDiscard. */
  it('offers Interrompi while executing and calls onDiscard', async () => {
    const a = actions()
    await render(executing, a)
    await click(button(t('plan.panel.stop')))
    expect(a.onDiscard).toHaveBeenCalledTimes(1)
  })

  /** Scenario: while a turn runs the extension would refuse the command, so the button is disabled. */
  it('disables Interrompi while a turn is running', async () => {
    const a = actions()
    await render(executing, a, true)
    expect(button(t('plan.panel.stop')).disabled).toBe(true)
  })

  /** Scenario: a failing discard shows the inline error (busy has its own message). */
  it('shows the error when Interrompi fails', async () => {
    const a = actions()
    a.onDiscard = vi.fn(async () => {
      throw new Error('plan_busy')
    })
    await render(executing, a)
    await click(button(t('plan.panel.stop')))
    expect(host.textContent).toContain(t('plan.panel.busy_error'))
  })

  /** Scenario: done shows the summary and a close button. */
  it('shows the summary when done and closes', async () => {
    const a = actions()
    await render(
      { mode: 'normal', status: 'done', revision: 3, steps: [{ step: 1, text: 'a', completed: true }] },
      a,
    )
    expect(host.textContent).toContain(t('plan.panel.done_summary'))
    await click(button(t('plan.panel.close')))
    expect(a.onClose).toHaveBeenCalled()
  })
})

describe('PlanDockPanel (drag reorder)', () => {
  /** Scenario: pressing a step's grip and releasing over another row moves it there (pointer-based drag). */
  it('reorders steps by dragging the grip', async () => {
    const a = actions()
    await render(review(['a', 'b', 'c']), a)
    const grips = host.querySelectorAll('[data-testid="plan-step-grip"]')
    // happy-dom has no layout: give the rows stacked 40px boxes so `rowAt` can resolve the drop target.
    host.querySelectorAll('ol > li').forEach((li, i) => {
      li.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 39 }) as DOMRect
    })
    const fire = (el: Element, type: string, clientY: number) =>
      act(async () => {
        const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & { clientY: number; pointerId: number }
        ev.clientY = clientY
        ev.pointerId = 1
        el.dispatchEvent(ev)
      })
    await fire(grips[0]!, 'pointerdown', 10)
    await fire(grips[0]!, 'pointermove', 90)
    await fire(grips[0]!, 'pointerup', 90) // over the third row
    await click(button(t('plan.panel.execute')))
    expect(a.onExecute).toHaveBeenCalledWith([{ text: 'b' }, { text: 'c' }, { text: 'a' }])
  })
})
