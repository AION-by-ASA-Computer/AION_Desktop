// @vitest-environment happy-dom
/** Tests of the remote connection form: where the context window of the saved model comes from. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteConnection, RemoteModel } from '../../backend/models/api'

const { remoteTest, remoteSave } = vi.hoisted(() => ({ remoteTest: vi.fn(), remoteSave: vi.fn() }))
vi.mock('../../backend/models/api', async (original) => ({
  ...(await original<typeof import('../../backend/models/api')>()),
  modelsApi: { remoteTest, remoteSave },
}))
import { RemoteConnectionDialog } from './RemoteConnectionDialog'

// The key stands in for the text, so the tests do not depend on the language.
const t = ((key: string) => key.split('.').pop()) as never
const model: RemoteModel = { id: 'qwen', display_name: null, context_window: 262_144, max_output_tokens: 32_768, reasoning: true, vision: true }
const URL = 'http://h/v1'
/** A connection saved by the old form, with the 128K it filled in without asking the server. */
const saved: RemoteConnection = {
  id: 'a1b2c3d4', kind: 'openai_compatible', display_name: 'Qwen', model_id: 'qwen', base_url: URL, context_window: 128_000,
  model_context: null, max_output_tokens: 16_384, reasoning: false, vision: false, enabled: true, key_configured: true,
}

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const open = (editing: RemoteConnection) =>
  act(async () => root.render(<RemoteConnectionDialog editing={editing} onClose={() => {}} onSaved={() => {}} t={t} />))
const contextField = () => [...document.querySelectorAll('label')].find((l) => l.textContent?.startsWith('context'))!.querySelector('input')!
const click = (name: string) => act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!.click())
/** Types in the context field and leaves it. The native setter is what makes React see the change. */
const type = async (value: string) => {
  const field = contextField()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
}

beforeEach(() => {
  remoteTest.mockReset().mockResolvedValue({ base_url: URL, latency_ms: 1, models: [model] })
  remoteSave.mockReset().mockResolvedValue({ connections: [], legacy_keys: [] })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('RemoteConnectionDialog context window', () => {
  it('replaces the old 128K and 16K defaults with the limits of the model after a test', async () => {
    await open(saved)
    await click('test')
    expect(contextField().value).toBe('262144')
    await click('save')
    expect(remoteSave.mock.calls[0][0]).toMatchObject({ context_window: 262_144, max_output_tokens: 32_768 })
  })

  it('brings a larger value back to the maximum of the model, and an empty one to its own', async () => {
    await open({ ...saved, context_window: 262_144, model_context: 262_144 })
    await type('900000')
    expect(contextField().value).toBe('262144')
    await type('')
    expect(contextField().value).toBe('262144')
  })

  it('keeps a smaller context chosen by the user when testing again', async () => {
    await open({ ...saved, context_window: 100_000, model_context: 262_144 })
    await click('test')
    expect(remoteTest).toHaveBeenCalled()
    expect(contextField().value).toBe('100000')
  })

  it('asks the server on save when the connection was never tested', async () => {
    await open(saved)
    await click('save')
    expect(remoteSave).toHaveBeenCalled()
    expect(remoteSave.mock.calls[0][0]).toMatchObject({ context_window: 262_144, model_context: 262_144, max_output_tokens: 32_768 })
  })

  it('still saves what was typed when the server cannot be reached', async () => {
    remoteTest.mockRejectedValue(new Error('unreachable: off'))
    await open(saved)
    await click('save')
    expect(remoteSave).toHaveBeenCalled()
    expect(remoteSave.mock.calls[0][0]).toMatchObject({ context_window: 128_000, model_context: null })
  })
})
