// @vitest-environment happy-dom
/**
 * Test of `ShellProvider` + `useConversationThreads` over the in-memory store: the sidebar list
 * loads from the `conversations` port and the actions (favorite, rename, delete) mutate it.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act, useEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { ShellProvider } from './ShellProvider'
import { useShellActions, type ShellActions } from './shell-context'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
/** Holder of the latest shell actions (an object, so the probe mutates it instead of reassigning). */
const captured: { actions: ShellActions | null } = { actions: null }
/** The latest actions; only valid after `mount`. */
const latest = (): ShellActions => captured.actions!

/** Captures the shell actions of the latest render so the test can call them. */
function Probe() {
  const actions = useShellActions()
  useEffect(() => {
    captured.actions = actions
  })
  return null
}

/** Mount `Probe` inside the real providers over a fresh store. */
async function mount(data = createAppData(), wrap: (n: ReactNode) => ReactNode = (n) => n) {
  await act(async () => {
    root.render(
      <DataProvider value={data}>
        <ShellProvider>{wrap(<Probe />)}</ShellProvider>
      </DataProvider>,
    )
  })
  return data
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }))
  history.replaceState(null, '', '/c/c1')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('useConversationThreads (through ShellProvider)', () => {
  /** Scenario: the sidebar list is loaded from the port on mount and reflects the open chat id. */
  it('loads the list and derives the open conversation from the URL', async () => {
    const data = createAppData()
    await data.conversations.upsertMessage('c1', { id: 'm1', role: 'user', content: 'Hello' })
    await mount(data)
    expect(latest().threads.map((c) => c.id)).toEqual(['c1'])
    expect(latest().currentId).toBe('c1')
    expect(latest().activeSection).toBe('chat')
  })

  /** Scenario: favorite toggle and rename go through the port and refresh the list. */
  it('toggles favorite and renames', async () => {
    const data = createAppData()
    await data.conversations.upsertMessage('c1', { id: 'm1', role: 'user', content: 'Hello' })
    await mount(data)
    await act(async () => latest().handleToggleFavorite('c1', false))
    expect(latest().threads[0].metadata?.favorite).toBe(true)
    await act(async () => latest().handleRenameConversation('c1', 'Renamed'))
    expect(latest().threads[0].title).toBe('Renamed')
  })

  /** Scenario: deleting the open chat empties the list and moves to a fresh /c/<uuid>. */
  it('deletes the open chat and navigates to a new one', async () => {
    const data = createAppData()
    await data.conversations.upsertMessage('c1', { id: 'm1', role: 'user', content: 'Hello' })
    await mount(data)
    await act(async () => latest().handleDeleteConversation('c1'))
    expect(latest().threads).toEqual([])
    expect(window.location.pathname).toMatch(/^\/c\/(?!c1$)[^/]+$/)
  })

  /** Scenario: closing/opening the sidebar is remembered in localStorage. */
  it('persists the sidebar open flag', async () => {
    await mount()
    await act(async () => latest().setSidebarOpen(false))
    expect(localStorage.getItem('aion-chat-sidebar-open')).toBe('0')
  })
})
