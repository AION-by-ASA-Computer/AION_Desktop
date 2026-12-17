// @vitest-environment happy-dom
/**
 * Tests of `PermissionModeMenu`: the second click of full access, and enabling and revoking from the menu.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PermissionModeMenu } from '@/chat/components/PermissionModeMenu'
import type { ChatPermissionsState } from '@/chat/useChatPermissions'
import type { ChatPermissions } from '@/domain/permissions'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const actions = { refresh: vi.fn(), setMode: vi.fn(), addPath: vi.fn(), revoke: vi.fn() }

/** Renders the menu for `permissions` and opens it when there is a pill to click. */
async function open(permissions: ChatPermissions | undefined) {
  const state: ChatPermissionsState = { permissions, error: null, ...actions }
  await act(async () => root.render(<PermissionModeMenu state={state} />))
  await act(async () => host.querySelector('button')?.click())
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

describe('PermissionModeMenu', () => {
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
  })

  /** Scenario: the less dangerous modes apply at once, also when leaving full access. */
  it('changes to the other modes with one click', async () => {
    await open({ mode: 'full', grants: [] })
    await click(t('desktop.permissions.modes.auto.name'))
    expect(actions.setMode).toHaveBeenCalledExactlyOnceWith('auto')
  })

  /** Scenario: a folder is enabled for writing and a command taken back; MCP servers are not offered (they always run). */
  it('enables and revokes', async () => {
    await open({
      mode: 'ask',
      grants: [{ id: 'g1', kind: 'command', command: 'npm test' }],
    })
    expect(actions.refresh).toHaveBeenCalledOnce()
    expect(host.textContent).not.toContain('MCP')

    await click(t('desktop.permissions.access.write'))
    await click(t('desktop.permissions.chooseFolder'))
    expect(actions.addPath).toHaveBeenCalledExactlyOnceWith(true, 'write')
    await click(t('desktop.permissions.revoke', { name: 'npm test' }))
    expect(actions.revoke).toHaveBeenCalledExactlyOnceWith('g1')
  })

  /** Scenario: the permissions are not read yet: no mode is claimed. */
  it('shows nothing until the permissions are known', async () => {
    await open(undefined)
    expect(host.textContent).toBe('')
  })
})
