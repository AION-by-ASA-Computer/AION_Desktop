// @vitest-environment happy-dom
/**
 * Tests of the agent's question card and of the plan questions dialog, which share `QuestionForm`.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { QuestionCard } from '@/chat/components/QuestionCard'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { PlanQuestionsDialog } from '@/dock/PlanQuestionsDialog'
import type { UserQuestion } from '@/domain/questions'
import type { ElicitationSegment } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const answer = vi.fn(async () => {})

const questions: UserQuestion[] = [
  { question: 'Format?', options: [{ label: 'PDF' }, { label: 'Word' }], multiSelect: false },
  { question: 'Sections?', options: [{ label: 'Intro' }, { label: 'Prices' }], multiSelect: true },
]
const seg = (over: Partial<ElicitationSegment> = {}) => ({
  kind: 'elicitation' as const,
  id: 'q1',
  server: 'pi',
  toolName: 'ask_user',
  options: [],
  status: 'pending' as const,
  ...over,
  questions,
})

const render = (node: ReactNode) => act(async () => root.render(node))
const card = (over?: Partial<ElicitationSegment>) => {
  const data = createAppData()
  return render(
    <DataProvider value={{ ...data, chat: { ...data.chat, answerElicitation: answer } }}>
      <QuestionCard seg={seg(over)} conversationId="c" />
    </DataProvider>,
  )
}
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label)!
const option = (label: string) => Array.from(host.querySelectorAll('label')).find((l) => l.textContent === label)!.querySelector('input')!
const click = (el: HTMLElement) => act(async () => el.click())
const type = (i: number, value: string) =>
  act(async () => {
    const el = host.querySelectorAll('textarea')[i]!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  answer.mockClear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('QuestionCard', () => {
  /** Scenario: questions come one at a time; choices and free text are sent together; a radio keeps only the last pick. */
  it('shows one question at a time and sends all the answers', async () => {
    await card()
    expect(host.querySelectorAll('fieldset')).toHaveLength(1)
    expect(host.textContent).toContain(t('desktop.questions.progress', { current: 1, total: 2 }))
    await click(option('PDF'))
    await click(option('Word'))
    await click(button(t('desktop.questions.next')))
    expect(host.textContent).not.toContain('Format?')
    await click(option('Intro'))
    await click(option('Prices'))
    await type(0, 'and terms')
    // Going back finds the earlier answer still there.
    await click(button(t('desktop.questions.back')))
    expect(option('Word').checked).toBe(true)
    await click(button(t('desktop.questions.next')))
    await click(button(t('desktop.questions.send')))
    expect(answer).toHaveBeenCalledWith('c', 'q1', {
      action: 'respond',
      answers: [
        { selected: ['Word'], text: '' },
        { selected: ['Intro', 'Prices'], text: 'and terms' },
      ],
    })
  })

  /** Scenario: a question may be left to the agent, but with no answer at all only "Skip" makes sense. */
  it('lets a question be left blank, not all of them', async () => {
    await card()
    await click(button(t('desktop.questions.next')))
    expect(button(t('desktop.questions.send')).disabled).toBe(true)
    await click(option('Intro'))
    await click(button(t('desktop.questions.send')))
    expect(answer).toHaveBeenCalledWith('c', 'q1', {
      action: 'respond',
      answers: [
        { selected: [], text: '' },
        { selected: ['Intro'], text: '' },
      ],
    })
  })

  /** Scenario: a double click on "Next" before the last question must not also press "Send". */
  it('ignores the second click of a double click on the last step', async () => {
    await card()
    await click(option('PDF'))
    await click(button(t('desktop.questions.next')))
    await act(async () => {
      button(t('desktop.questions.send')).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    })
    expect(answer).not.toHaveBeenCalled()
  })

  /** Scenario: clicking the chosen radio again clears it, so only free text can be sent. */
  it('clears a choice clicked twice', async () => {
    await card()
    await click(option('PDF'))
    expect(option('PDF').checked).toBe(true)
    await click(option('PDF'))
    expect(option('PDF').checked).toBe(false)
  })

  it('lets the user skip', async () => {
    await card()
    await click(button(t('desktop.questions.skip')))
    expect(answer).toHaveBeenCalledWith('c', 'q1', { action: 'skip' })
  })

  /** Scenario: a closed card (also reloaded from history) shows the answers and no controls. */
  it('becomes a record once answered or expired', async () => {
    await card({ status: 'answered', answers: [{ selected: ['Word'], text: 'A4' }, { selected: [], text: '' }] })
    expect(host.textContent).toContain(t('desktop.questions.answers'))
    expect(Array.from(host.querySelectorAll('dd > span')).map((e) => e.textContent)).toEqual(['Word', 'A4', t('desktop.questions.blank')])
    expect(host.textContent).toContain(t('desktop.questions.blank'))
    expect(host.querySelector('button')).toBeNull()
    await card({ status: 'expired' })
    expect(host.textContent).toContain(t('desktop.questions.expired'))
  })
})

describe('PlanQuestionsDialog', () => {
  /** Scenario: every question needs an answer, and closing the dialog to read the plan keeps the draft. */
  it('requires all answers and keeps them while closed', async () => {
    const onSubmit = vi.fn()
    const dialog = (open: boolean) => render(<PlanQuestionsDialog open={open} questions={questions} onClose={() => {}} onSubmit={onSubmit} />)
    await dialog(true)
    expect(button(t('desktop.questions.next')).disabled).toBe(true)
    await click(option('PDF'))
    await click(button(t('desktop.questions.next')))
    expect(button(t('desktop.questions.plan_send')).disabled).toBe(true)
    await dialog(false)
    expect(host.textContent).toBe('')
    await dialog(true)
    await click(button(t('desktop.questions.back')))
    expect(option('PDF').checked).toBe(true)
    await click(button(t('desktop.questions.next')))
    await type(0, 'all')
    await click(button(t('desktop.questions.plan_send')))
    expect(onSubmit).toHaveBeenCalledWith([
      { selected: ['PDF'], text: '' },
      { selected: [], text: 'all' },
    ])
  })
})
