// @vitest-environment happy-dom
/**
 * Tests of the chat screen when every pi process is busy: the notice, "try again" with everything the
 * turn had, and the transcript left as it was by regenerate and edit. Real view, turn store and
 * in-memory data; the chat port is driven by the test.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setPendingFirstAttachments, setPendingFirstMessage } from '@/chat/pending-first-message'
import { resetPanelStates } from '@/chat/side-thread/panel-state'
import { resetTurnStore, runStoredTurn } from '@/chat/turn-store'
import { createAppData, type AppData } from '@/data'
import type { RunTurnInput } from '@/data/chat'
import { DataProvider } from '@/data/DataProvider'
import type { ChatChunk } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'
import { navigate } from '@/router'
import { ShellProvider } from '@/shell/ShellProvider'

import { ChatView } from './ChatView'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// There is no shell here: the confirmation cards of the browser would fail to subscribe to its events.
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))

const IMAGE = { name: 'a.png', relative_path: 'uploads/a.png', mime: 'image/png' }

let root: Root
let host: HTMLElement
let data: AppData
/** Every process is working for another conversation. */
let full: boolean
/** Turns asked for, refused ones included. */
let turns: RunTurnInput[]

/** A turn like the lane router's: refused with an error when full, else stored and answered at once. */
async function* runTurn(input: RunTurnInput): AsyncIterable<ChatChunk> {
  turns.push(input)
  if (full) {
    yield { type: 'error', content: 'ALL BUSY' }
  } else {
    const { conversationId, prompt, attachments, userMessageId, assistantMessageId } = input
    await data.conversations.upsertMessage(conversationId, { id: userMessageId!, role: 'user', content: prompt, attachments })
    await data.conversations.upsertMessage(conversationId, { id: assistantMessageId!, role: 'assistant', content: 'fresh answer' })
  }
  yield { type: 'final' }
}

/** Let promises, effects and the retries of the transcript reload run. */
const settle = (ms = 0) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))
/** Wait until `check` passes (the reload after a refused turn retries for a while). */
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i += 1) await settle(20)
  expect(check()).toBe(true)
}
const text = () => host.textContent ?? ''
/** The notice above the composer. */
const notice = () => [...host.querySelectorAll('[role="alert"]')].find((el) => el.textContent?.includes('ALL BUSY'))
const retry = () => act(async () => notice()!.querySelector('button')!.click())
/** Click the button with this label or text. */
const click = (label: string) =>
  act(async () => [...host.querySelectorAll('button')].find((b) => b.title === label || b.textContent === label)!.click())
const history = async (id = 'c1') => (await data.conversations.history(id)).map((m) => m.content)

async function render(id = 'c1') {
  await act(async () => {
    root.render(
      <DataProvider value={data}>
        <ShellProvider>
          <ChatView key={id} conversationId={id} />
        </ShellProvider>
      </DataProvider>,
    )
  })
  await settle(20)
}

beforeEach(async () => {
  resetTurnStore()
  resetPanelStates()
  sessionStorage.clear()
  full = true
  turns = []
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
  navigate('/c/c1')
  data = createAppData()
  data = {
    ...data,
    chat: { ...data.chat, runTurn, stop: async () => {}, busyReason: async () => (full ? 'ALL BUSY' : null) },
    files: { ...data.files, readBytes: async () => new Uint8Array([1, 2, 3]) },
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('ChatView with every process busy', () => {
  /**
   * Scenario: the first question of a new chat, with an image, is refused. It is stored so the chat is
   * listed; after a look at another chat the notice is still there and "try again" sends text and image.
   */
  it('keeps the first question of a new chat and sends it again with its image', async () => {
    setPendingFirstMessage('c1', 'look at this')
    setPendingFirstAttachments('c1', { attachments: [IMAGE], images: [{ data: 'AQID', mimeType: 'image/png' }] })
    await render()
    await until(() => notice() !== undefined)
    expect(await history()).toEqual(['look at this'])

    await render('other')
    expect(notice()).toBeUndefined()
    await render()
    expect(notice()).toBeDefined()

    full = false
    await retry()
    await until(() => text().includes('fresh answer'))
    expect(turns.at(-1)).toMatchObject({ prompt: 'look at this', attachments: [IMAGE], images: [{ data: 'AQID', mimeType: 'image/png' }] })
    expect(await history()).toEqual(['look at this', 'fresh answer'])
    expect(notice()).toBeUndefined()
  })

  describe('in a chat with messages', () => {
    beforeEach(async () => {
      await data.conversations.upsertMessage('c1', { id: 'u1', role: 'user', content: 'old question' })
      await data.conversations.upsertMessage('c1', { id: 'a1', role: 'assistant', content: 'old answer' })
    })

    /** Scenario: regenerate is refused: the answer stays; "try again" replaces it once a process is free. */
    it('does not delete the answer when it cannot regenerate', async () => {
      await render()
      await click(t('chat.actions.regenerate'))
      await until(() => notice() !== undefined)
      expect(turns).toEqual([])
      expect(await history()).toEqual(['old question', 'old answer'])

      full = false
      await retry()
      await until(() => text().includes('fresh answer'))
      expect(await history()).toEqual(['old question', 'fresh answer'])
    })

    /** Scenario: saving an edited message is refused: no branch is made until "try again" can answer it. */
    it('does not branch when the edited message cannot be answered', async () => {
      await render()
      await click(t('chat.edit.tooltip'))
      await click(t('chat.edit.save_send'))
      await until(() => notice() !== undefined)
      expect(turns).toEqual([])
      expect(await data.conversations.list()).toHaveLength(1)
      expect(text()).toContain('old answer')

      full = false
      await retry()
      await until(() => turns.length === 1)
      const branch = turns[0]!.conversationId
      expect(branch).not.toBe('c1')
      expect(location.pathname).toBe(`/c/${branch}`)
      expect(await history()).toEqual(['old question', 'old answer'])
    })

    /** Scenario: "run the plan" is refused: "try again" runs the plan, not a chat message with its text. */
    it('runs the refused plan again with its steps', async () => {
      const planExecute = [{ text: 'step one' }]
      void runStoredTurn(data.chat, { conversationId: 'c1', prompt: 'run the plan', planExecute, userMessageId: 'u2', assistantMessageId: 'a2' })
      await render()
      await until(() => notice() !== undefined)
      expect(await history()).toEqual(['old question', 'old answer'])

      full = false
      await retry()
      await until(() => text().includes('fresh answer'))
      expect(turns.at(-1)).toMatchObject({ prompt: 'run the plan', planExecute })
    })
  })
})
