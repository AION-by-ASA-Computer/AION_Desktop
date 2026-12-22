// @vitest-environment happy-dom
/**
 * Tests of `PermissionModeChoices`: the second click of full access, and what the menu no longer offers (folders
 * and files are attached from the composer, not enabled here).
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PermissionModeChoices } from '@/chat/components/PermissionModeMenu'
import type { ChatPermissionsState } from '@/chat/useChatPermissions'
import type { ChatPermissions } from '@/domain/permissions'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const onDone = vi.fn()
const actions = { refresh: vi.fn(), setMode: vi.fn(), attachFolder: vi.fn(), detachFolder: vi.fn() }

/** Renders the choices for `permissions` (they live inside the composer's "+" menu, so they start visible). */
async function open(permissions: ChatPermissions | undefined) {
  const state: ChatPermissionsState = { permissions, folders: [], error: null, ...actions }
  await act(async () => root.render(<PermissionModeChoices state={state} onDone={onDone} />))
}

/** Clicks the button whose text or accessible name contains `name`. */
async function click(name: string) {
  const button = [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(name))
  if (!button) throw new Error(`no button "${name}"`)
  await act(async () => button.click())
}

beforeEach(() => {
  vi.clearAllMocks()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('PermissionModeChoices', () => {
  /** Scenario: full access is picked by mistake, then on purpose: only the second click turns it on. */
  it('asks to confirm full access', async () => {
    await open({ mode: 'ask', grants: [] })
    await click(t('desktop.permissions.modes.full.name'))
    expect(actions.setMode).not.toHaveBeenCalled()
    await click(t('desktop.permissions.cancel'))
    expect(actions.setMode).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')).toBeNull()

    await click(t('desktop.permissions.modes.full.name'))
    await click(t('desktop.permissions.enableFull'))
    expect(actions.setMode).toHaveBeenCalledExactlyOnceWith('full')
    expect(onDone).toHaveBeenCalledOnce()
  })

  /** Scenario: the less dangerous modes apply at once, also when leaving full access. */
  it('changes to the other modes with one click', async () => {
    await open({ mode: 'full', grants: [] })
    await click(t('desktop.permissions.modes.auto.name'))
    expect(actions.setMode).toHaveBeenCalledExactlyOnceWith('auto')
    // The parent closes the "+" menu after a mode is applied.
    expect(onDone).toHaveBeenCalledOnce()
  })

  /**
   * Scenario: the menu is only about the mode. Whatever the chat has enabled (an attached folder, answers
   * given on cards) is not listed nor editable here, and MCP servers are not offered (their rule is on the plugin's page).
   */
  it('offers only the modes, whatever is enabled in the chat', async () => {
    await open({
      mode: 'ask',
      grants: [
        { id: 'g1', kind: 'command', command: 'npm test' },
        { id: 'g2', kind: 'folder', path: '/work/site' },
      ],
    })
    expect(host.textContent).not.toContain('MCP')
    expect(host.textContent).not.toContain('npm test')
    expect(host.textContent).not.toContain('/work/site')
    // Three modes and nothing else to click (the "+" menu owns the refresh on open).
    const labels = [...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)
    expect(labels).toHaveLength(3)
    expect(actions.attachFolder).not.toHaveBeenCalled()
    expect(actions.detachFolder).not.toHaveBeenCalled()
  })

  /** Scenario: the permissions are not read yet: no mode is claimed. */
  it('shows nothing until the permissions are known', async () => {
    await open(undefined)
    expect(host.textContent).toBe('')
  })
})
