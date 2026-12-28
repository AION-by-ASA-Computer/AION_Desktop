// @vitest-environment happy-dom
/**
 * Tests of `PlanStatusCard`: it shows only for a proposed or running plan, names the current step while
 * executing and opens the dock through `onOpen`.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

import { PlanStatusCard } from '@/chat/components/PlanStatusCard'
import type { PlanExecutionState } from '@/domain/sse/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const plan = (status: PlanExecutionState['status'], done: number): PlanExecutionState => ({
  mode: 'plan',
  status,
  revision: 1,
  steps: ['a', 'b', 'c'].map((text, i) => ({ step: i + 1, text, completed: i < done })),
})

async function mount(p: PlanExecutionState | null, onOpen = vi.fn()) {
  const host = document.createElement('div')
  await act(async () => createRoot(host).render(<PlanStatusCard plan={p} onOpen={onOpen} onAnswer={() => {}} busy={false} />))
  return { host, onOpen }
}

/** Scenario: a running plan shows the current (first uncompleted) step; the button opens the dock. */
it('shows the current step while executing and opens the dock', async () => {
  const { host, onOpen } = await mount(plan('executing', 1))
  expect(host.textContent).toContain('b')
  await act(async () => host.querySelector('button')!.click())
  expect(onOpen).toHaveBeenCalled()
})

/** Scenario: finished or missing plans render nothing. */
it('renders nothing for done or no plan', async () => {
  expect((await mount(plan('done', 3))).host.innerHTML).toBe('')
  expect((await mount(null)).host.innerHTML).toBe('')
})
