// @vitest-environment happy-dom
/**
 * Tests of "Improve with AI" in the agent editor, with a fake `agentWriter` the test drives by hand: when the
 * draft changes, what stops the writing and what is blocked meanwhile. The process behind it is covered in Rust.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentWriterError, type AgentWriterInput } from '@/data/agent-writer'
import { DataProvider } from '@/data/DataProvider'
import { createAppData, type AppData } from '@/data/index'
import type { AgentProfile, ModelOption } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { AgentEditorDialog } from './AgentEditorDialog'
import { pickModel } from '@/chat/lib/composer-settings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const model = (slug: string, is_default = false): ModelOption => ({ slug, display_name: slug.toUpperCase(), description: '', is_default, enabled: true })
const agent: AgentProfile = { slug: 'a-1', name: 'Mail', description: 'Writes mail', instructions: 'help me', builtin: false, updated_at: '', plugins: {} }

/** The request the editor started last, with the handles that play the model's part. */
let request: { input: AgentWriterInput; signal: AbortSignal; onText: (text: string) => void; finish: (text: string) => void; fail: (err: unknown) => void } | null
let data: AppData
let root: Root
let host: HTMLElement
const onClose = vi.fn()

const L = (key: string, vars?: Record<string, string>) => t(`desktop.agents.${key}`, vars)
const buttons = () => Array.from(host.querySelectorAll('button'))
const button = (label: string) => buttons().find((b) => b.textContent === label)
const field = () => host.querySelector<HTMLTextAreaElement>('textarea.tall')!
const status = () => host.querySelector('[role=status]')!.textContent
const click = (label: string) => act(async () => button(label)!.click())

/** Type in the instructions as a user would: through the native setter, so React sees the change. */
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** Open the editor on the Comportamento tab of `agent`, with these models ready. */
async function open(models: ModelOption[] = [model('p/m', true)]) {
  data.models.list = async () => models
  await act(async () =>
    root.render(
      <DataProvider value={data}>
        <AgentEditorDialog agent={agent} onClose={onClose} onSaved={() => {}} />
      </DataProvider>,
    ),
  )
  await click(L('stepBehavior'))
}

beforeEach(() => {
  localStorage.clear()
  onClose.mockClear()
  request = null
  data = createAppData()
  data.agentWriter = {
    improve: (input, { signal, onText }) =>
      new Promise((finish, fail) => {
        request = { input, signal, onText, finish, fail }
        signal.addEventListener('abort', () => fail(new AgentWriterError('writer_cancelled')))
      }),
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('improve with AI', () => {
  /** Scenario: the text shows up while written, replaces the draft at the end, and "Undo" brings the old one back. */
  it('writes into the field and can be undone', async () => {
    await open()
    await click(L('improve'))
    expect(request!.input).toEqual({ kind: 'agent', model: 'p/m', name: 'Mail', description: 'Writes mail', instructions: 'help me' })
    // Nothing written yet: the draft stays in sight, read-only.
    expect(field().value).toBe('help me')
    expect(field().readOnly).toBe(true)
    await act(async () => request!.onText('You are'))
    expect(field().value).toBe('You are')
    await act(async () => request!.finish('You are a mail expert.'))
    expect(field().value).toBe('You are a mail expert.')
    expect(field().readOnly).toBe(false)
    expect(status()).toContain(L('improved'))
    await click(L('improveUndo'))
    expect(field().value).toBe('help me')
    expect(status()).toBe('')
  })

  /** Scenario: after "Stop" the draft is the one from before, with no error shown. */
  it('keeps the draft when stopped', async () => {
    await open()
    await click(L('improve'))
    await act(async () => request!.onText('You are'))
    await click(L('improveStop'))
    expect(request!.signal.aborted).toBe(true)
    expect(field().value).toBe('help me')
    expect(status()).toBe('')
    expect(button(L('improve'))!.disabled).toBe(false)
  })

  /** Scenario: the model fails halfway; the draft is untouched and the provider's reason is readable. */
  it('keeps the draft and shows the reason after a failure', async () => {
    await open()
    await click(L('improve'))
    await act(async () => request!.onText('You are'))
    await act(async () => request!.fail(new AgentWriterError('writer_failed', '401 bad key')))
    expect(field().value).toBe('help me')
    expect(status()).toContain('401 bad key')
  })

  /** Scenario: editing the improved text by hand removes the undo, which would throw those edits away. */
  it('drops the undo once the user types', async () => {
    await open()
    await click(L('improve'))
    await act(async () => request!.finish('Better.'))
    await type('Better, and mine.')
    expect(button(L('improveUndo'))).toBeUndefined()
    expect(field().value).toBe('Better, and mine.')
  })

  /** Scenario: nothing to improve (blank) or no model ready: the button is off; the second case says what to do. */
  it('is off without a draft or without a model', async () => {
    await open()
    await type('  ')
    expect(button(L('improve'))!.disabled).toBe(true)
    expect(status()).toBe('')
    await act(async () => root.render(null))
    await open([])
    expect(button(L('improve'))!.disabled).toBe(true)
    expect(status()).toBe(L('improveNoModel'))
  })

  /** Scenario: saving waits for the text, also from another tab, where the writing goes on and its result is kept. */
  it('blocks saving while writing and survives a change of tab', async () => {
    await open()
    await click(L('improve'))
    expect(button(L('save'))!.disabled).toBe(true)
    await click(L('stepAbilities'))
    expect(button(L('save'))!.disabled).toBe(true)
    expect(request!.signal.aborted).toBe(false)
    await act(async () => request!.finish('Better.'))
    expect(button(L('save'))!.disabled).toBe(false)
    await click(L('stepBehavior'))
    expect(field().value).toBe('Better.')
    expect(button(L('improveUndo'))).toBeDefined()
  })

  /** Scenario: closing while writing asks first, even with nothing else changed; closing for real stops the model. */
  it('asks before closing and stops the model when closed', async () => {
    await open()
    await click(L('improve'))
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${L('close')}"]`)!.click())
    expect(onClose).not.toHaveBeenCalled()
    expect(host.textContent).toContain(L('unsaved'))
    await act(async () => root.render(null))
    expect(request!.signal.aborted).toBe(true)
  })
})

describe('pickModel', () => {
  /** Scenario: the model last used in the chats wins when ready, then the current one of pi, then the first. */
  it('prefers the last chosen model, then the default, then the first', () => {
    const models = [model('a/1'), model('b/2', true), model('c/3')]
    expect(pickModel(models, 'c/3')?.slug).toBe('c/3')
    expect(pickModel(models, 'gone/x')?.slug).toBe('b/2')
    expect(pickModel([model('a/1')], null)?.slug).toBe('a/1')
    expect(pickModel([], 'a/1')).toBeNull()
  })
})
