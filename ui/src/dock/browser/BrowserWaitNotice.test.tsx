// @vitest-environment happy-dom
/**
 * Tests of the notice above the composer (BrowserWaitNotice.tsx) with several chats waiting: each request
 * is answered in its own chat, and the others are told where to go.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { ShellProvider } from '@/shell/ShellProvider'
import { BrowserWaitNotice } from './BrowserWaitNotice'

/** The shell: what each command answers, the calls it got, and the listeners by event. */
const shell = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  calls: [] as [string, unknown][],
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string, args?: unknown) => {
    shell.calls.push([command, args])
    if (command === 'browser_tabs_get') return { session: 'mine', rev: 0, tabs: [], limit: 5 }
    return shell.answers[command]
  },
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    shell.listeners.set(name, handler)
    return () => {}
  },
}))

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let data: AppData
const emit = (name: string, payload: unknown) => act(async () => shell.listeners.get(name)!({ payload }))
const mount = () =>
  act(async () =>
    root.render(
      <DataProvider value={data}>
        <ShellProvider>
          <BrowserWaitNotice conversationId="mine" />
        </ShellProvider>
      </DataProvider>,
    ),
  )

beforeEach(async () => {
  data = createAppData()
  shell.answers = { browser_control_get: [], browser_confirm_get: [] }
  shell.calls = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

/** Scenario: this chat and another ask for approval together: one card, one line, and the answer goes to the right one. */
it('answers its own request and points to the other chat', async () => {
  shell.answers.browser_confirm_get = [
    { id: 1, session: 'other', summary: 'Pagare altrove' },
    { id: 2, session: 'mine', summary: 'Inviare qui' },
  ]
  await mount()
  const card = host.querySelector('[role="alertdialog"]')!
  expect(card.textContent).toContain('Inviare qui')
  expect(host.textContent).not.toContain('Pagare altrove')
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/c/other')
  const buttons = [...card.querySelectorAll('button')]
  await act(async () => buttons.at(-1)!.click())
  expect(shell.calls).toContainEqual(['browser_confirm_answer', { id: 2, allow: true }])
  await emit('browser://confirm', { session: 'mine', card: null })
  expect(host.querySelector('[role="alertdialog"]')).toBeNull()
  expect(host.querySelector('a')).not.toBeNull()
})

/** Scenario: a sign-in in another chat is announced here until it is done; a chat the user took over by choice is not. */
it('announces only the chats that ask for the user', async () => {
  await mount()
  await emit('browser://control', { session: 'other', control: { mode: 'user' } })
  expect(host.textContent).toBe('')
  await emit('browser://control', { session: 'other', control: { mode: 'handoff', reason: 'Accedi', kind: 'login' } })
  expect(host.querySelectorAll('a')).toHaveLength(1)
  await emit('browser://control', { session: 'other', control: { mode: 'agent' } })
  expect(host.textContent).toBe('')
})
