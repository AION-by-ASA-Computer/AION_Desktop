// @vitest-environment happy-dom
/**
 * Tests of `useChatPermissions` over the in-memory port: where a chat starts, attaching and detaching folders,
 * what happens when a change cannot be saved, and changes made elsewhere (a card answered in the chat).
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useChatPermissions, type ChatPermissionsState } from '@/chat/useChatPermissions'
import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { createMemoryPermissions } from '@/data/adapters/store/permissions'
import { PermissionError } from '@/data/permissions'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let data: AppData
/** Latest value returned by the hook (an object, so the probe mutates it instead of reassigning). */
const captured: { state: ChatPermissionsState | null } = { state: null }
const state = (): ChatPermissionsState => captured.state!

/** Runs the hook and exposes its result to the test. */
function Probe({ id }: { id: string }) {
  const value = useChatPermissions(id)
  useEffect(() => {
    captured.state = value
  })
  return null
}

const open = (id: string) =>
  act(async () =>
    root.render(
      <DataProvider value={data}>
        <Probe key={id} id={id} />
      </DataProvider>,
    ),
  )

beforeEach(() => {
  data = { ...createAppData(), permissions: createMemoryPermissions({ pick: async () => '/tmp/work' }) }
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(async () => root.unmount()))

describe('useChatPermissions', () => {
  /** Scenario: full access in one chat says nothing about the next one. */
  it('starts every chat from "ask", with nothing enabled', async () => {
    await open('c1')
    await act(async () => state().setMode('full'))
    await act(async () => state().attachFolder())
    expect(state().permissions).toMatchObject({ mode: 'full', grants: [{ kind: 'folder', path: '/tmp/work' }] })
    expect(state().folders).toMatchObject([{ path: '/tmp/work' }])

    await open('c2')
    expect(state().permissions).toMatchObject({ mode: 'ask', grants: [] })
    expect(state().folders).toEqual([])

    await open('c1')
    expect(state().permissions?.mode).toBe('full')
  })

  /** Scenario: the mode is not saved, and cannot be read back either: the menu must not claim the new one. */
  it('goes back to the mode in force when saving fails', async () => {
    await open('c1')
    vi.spyOn(data.permissions, 'setMode').mockRejectedValue(new Error('disk full'))
    vi.spyOn(data.permissions, 'get').mockRejectedValue(new Error('disk full'))
    await act(async () => state().setMode('auto'))
    expect(state().permissions?.mode).toBe('ask')
    expect(state().error).toContain('disk full')
  })

  /** Scenario: the shell refuses a protected or too wide folder; the reason is shown in words, nothing is attached. */
  it.each(['protected_path', 'folder_too_wide'] as const)('explains why a folder cannot be attached (%s)', async (code) => {
    await open('c1')
    vi.spyOn(data.permissions, 'attachFolder').mockRejectedValue(new PermissionError(code))
    await act(async () => state().attachFolder())
    expect(state().error).toBe(t(`desktop.permissions.errors.${code}`))
    expect(state().folders).toEqual([])
  })

  /** Scenario: the system dialog is closed without choosing: nothing changes and no error is shown. */
  it('ignores a closed dialog', async () => {
    data = { ...data, permissions: createMemoryPermissions({ pick: async () => null }) }
    await open('c1')
    await act(async () => state().attachFolder())
    expect(state().folders).toEqual([])
    expect(state().error).toBeNull()
  })

  /** Scenario: detaching a folder removes its chip in this chat only. */
  it('detaches a folder from its own chat only', async () => {
    await open('c1')
    await act(async () => state().attachFolder())
    await act(async () => void (await data.permissions.attachFolder('c2')))
    await act(async () => state().detachFolder(state().folders[0]!.id))
    expect(state().folders).toEqual([])
    // The other chat keeps its own folder.
    expect((await data.permissions.get('c2')).grants).toMatchObject([{ kind: 'folder' }])
  })

  /** Scenario: a folder attached from elsewhere appears in the open chat; other chats' changes do not matter. */
  it('follows the changes made outside the menu', async () => {
    await open('c1')
    await act(async () => void (await data.permissions.attachFolder('c2')))
    expect(state().folders).toEqual([])
    await act(async () => void (await data.permissions.attachFolder('c1')))
    expect(state().folders).toMatchObject([{ path: '/tmp/work' }])
  })
})
