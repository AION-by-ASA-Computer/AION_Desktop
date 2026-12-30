/**
 * Tests of the exporter over the in-memory store: what it reads from the app and hands to the layout. The
 * layout itself is replaced (see `render.test.ts`): there are no workers in the tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData, type AppData } from '@/data'
import { ChatExportEmptyError } from '@/shell/chat-export'
import { createChatExporter } from './exporter'
import type { RenderInput } from './render'

const options = { includeReasoning: true, includeTools: false, lang: 'it', timeZone: 'Europe/Rome' }
const render = vi.fn(async (_input: RenderInput) => new Uint8Array([37, 80, 68, 70]))
let data: AppData

beforeEach(() => {
  data = createAppData()
  // Fonts are files of the app, served by the page.
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1])))
})
afterEach(() => {
  vi.unstubAllGlobals()
  render.mockClear()
})

describe('chat exporter', () => {
  /** Scenario: title, agent, messages, options and language of the chat reach the layout. */
  it('collects the chat and returns a PDF', async () => {
    await data.conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'Ciao' })
    await data.conversations.upsertMessage('c1', { id: 'a1', role: 'assistant', content: 'Eccomi' })
    await data.conversations.rename('c1', 'Saluti')
    const blob = await createChatExporter(data, render)('c1', options, new AbortController().signal)
    expect(blob.type).toBe('application/pdf')
    const input = render.mock.calls[0][0]
    expect(input).toMatchObject({ lang: 'it', timeZone: 'Europe/Rome', doc: { title: 'Saluti', options: { includeReasoning: true, includeTools: false } } })
    expect(input.doc.agentName).toBeTruthy()
    expect(input.doc.turns.map((t) => t.role)).toEqual(['user', 'assistant'])
  })

  /** Scenario: the list of files cannot be read (folder gone): the conversation is exported anyway. */
  it('exports the text when the files cannot be listed', async () => {
    await data.conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'Ciao' })
    const files = { ...data.files, listFiles: async () => Promise.reject(new Error('gone')) }
    await createChatExporter({ ...data, files }, render)('c1', options, new AbortController().signal)
    expect(render).toHaveBeenCalledOnce()
  })

  /** Scenario: a chat without messages has its own message in the dialog; a closed dialog stops the work. */
  it('rejects empty and cancelled exports', async () => {
    const exporter = createChatExporter(data, render)
    await expect(exporter('new', options, new AbortController().signal)).rejects.toBeInstanceOf(ChatExportEmptyError)
    await data.conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'Ciao' })
    await expect(exporter('c1', options, AbortSignal.abort())).rejects.toThrow()
    expect(render).not.toHaveBeenCalled()
  })
})
