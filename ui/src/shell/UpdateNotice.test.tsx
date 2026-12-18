// @vitest-environment happy-dom
/**
 * Tests of the update banner and of the "About and updates" section of Settings against a mocked Tauri
 * IPC (`update_check`, `update_install`, `plugin:app|version`): nothing shows when there is no update
 * (or no updater), the silent start-up check, install with progress, the refusal during a turn with a
 * retry, "Later", the `.deb` case that cannot be installed in place, and the manual check in Settings.
 * Rendered with react-dom + `act` (no testing-library in the project); the store is reset between tests.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Channel } from '@tauri-apps/api/core'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UpdateCheck, UpdateEvent, UpdateInfo } from '@/data/updater'
import { t } from '@/i18n/i18n-store'
import { UpdateNotice } from './UpdateNotice'
import { AboutUpdates } from './updater/AboutUpdates'
import { resetUpdateStore, STARTUP_CHECK_DELAY_MS } from './updater/use-update'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  version: '0.1.1',
  current: '0.1.0',
  notes: 'Fixes and polish',
  pub_date: 1_700_000_000,
  installable: true,
  ...over,
})
const available = (over: Partial<UpdateInfo> = {}): UpdateCheck => ({ state: 'available', info: info(over) })

let root: Root
let host: HTMLElement
/** Commands the mocked shell received, in order. */
let calls: string[]
/** What `update_install` does; set per test. */
let install: (events: Channel<UpdateEvent>) => unknown | Promise<unknown>

/** Mocks the shell: `check` answers `update_check`, `install` plays `update_install`. */
function shell(check: () => UpdateCheck | Promise<UpdateCheck>) {
  mockIPC((cmd, args) => {
    calls.push(cmd)
    if (cmd === 'update_check') return check()
    if (cmd === 'update_install') return install((args as { onEvent: Channel<UpdateEvent> }).onEvent)
    if (cmd === 'plugin:app|version') return '0.1.0'
    return null
  })
}

const mount = (ui: React.ReactElement) =>
  act(async () => {
    root.render(ui)
  })
/** Lets the start-up timer fire and the mocked IPC answer. */
const startupCheck = () => act(async () => void (await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS + 10)))
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)

beforeEach(() => {
  vi.useFakeTimers()
  resetUpdateStore()
  calls = []
  install = () => null
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  clearMocks()
  vi.useRealTimers()
})

describe('UpdateNotice', () => {
  /** Scenario: no banner before the delay (the shell is not contacted at launch), none when up to date or disabled. */
  it('shows nothing when there is no update', async () => {
    shell(() => ({ state: 'up_to_date', current: '0.1.0' }))
    await mount(<UpdateNotice />)
    expect(calls).toEqual([])
    await startupCheck()
    expect(calls).toEqual(['update_check'])
    expect(host.textContent).toBe('')

    resetUpdateStore()
    calls = []
    shell(() => ({ state: 'disabled' }))
    await startupCheck()
    expect(host.textContent).toBe('')
  })

  /** Scenario: a failed start-up check (offline) is silent: no banner, no error. */
  it('ignores a failed start-up check', async () => {
    mockIPC((cmd) => {
      if (cmd === 'update_check') throw { code: 'update_check_failed', message: 'offline' }
      return null
    })
    await mount(<UpdateNotice />)
    await startupCheck()
    expect(host.textContent).toBe('')
  })

  /** Scenario: a new version shows the banner with the install and "Later" buttons; nothing is installed yet. */
  it('offers the update and installs only on click', async () => {
    shell(() => available())
    await mount(<UpdateNotice />)
    await startupCheck()
    expect(host.textContent).toContain(t('desktop.update.available', { version: '0.1.1' }))
    expect(calls).not.toContain('update_install')

    install = (events) => {
      events.onmessage({ type: 'started', total: 1000 })
      events.onmessage({ type: 'progress', downloaded: 250, total: 1000 })
      // The app would restart here; the promise stays pending like it does in the real shell.
      return new Promise(() => {})
    }
    await act(async () => button(t('desktop.update.install'))!.click())
    expect(calls).toContain('update_install')
    expect(host.textContent).toContain('25%')
    expect(button(t('desktop.update.install'))).toBeUndefined()
  })

  /** Scenario: the shell refuses during a turn; the banner explains and the button works again. */
  it('shows the turn-running refusal and allows a retry', async () => {
    shell(() => available())
    await mount(<UpdateNotice />)
    await startupCheck()
    install = () => {
      throw { code: 'update_turn_running', message: 'busy' }
    }
    await act(async () => button(t('desktop.update.install'))!.click())
    expect(host.textContent).toContain(t('desktop.update.error.update_turn_running'))
    let installs = 0
    install = () => {
      installs++
      return new Promise(() => {})
    }
    await act(async () => button(t('desktop.update.install'))!.click())
    expect(installs).toBe(1)
    expect(host.textContent).not.toContain(t('desktop.update.error.update_turn_running'))
  })

  /** Scenario: "Later" hides the banner and nothing is installed. */
  it('hides the banner on "Later"', async () => {
    shell(() => available())
    await mount(<UpdateNotice />)
    await startupCheck()
    await act(async () => button(t('desktop.update.later'))!.click())
    expect(host.textContent).toBe('')
    expect(calls).not.toContain('update_install')
  })

  /** Scenario: a Linux .deb cannot be updated in place: the banner only says to reinstall, no install button. */
  it('offers no install button when the update is not installable', async () => {
    shell(() => available({ installable: false }))
    await mount(<UpdateNotice />)
    await startupCheck()
    expect(host.textContent).toContain(t('desktop.update.reinstall'))
    expect(button(t('desktop.update.install'))).toBeUndefined()
  })
})

describe('AboutUpdates (Settings)', () => {
  /** Scenario: the section shows the running version and, on demand, "you have the latest version". */
  it('shows the version and the result of a manual check', async () => {
    shell(() => ({ state: 'up_to_date', current: '0.1.0' }))
    await mount(<AboutUpdates />)
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(host.textContent).toContain(t('desktop.update.currentVersion', { version: '0.1.0' }))
    expect(calls).toEqual(['plugin:app|version'])
    await act(async () => button(t('desktop.update.check'))!.click())
    expect(host.textContent).toContain(t('desktop.update.upToDate'))
  })

  /** Scenario: a manual check that finds an update shows its notes and an install button. */
  it('shows the notes of an available update', async () => {
    shell(() => available())
    await mount(<AboutUpdates />)
    await act(async () => button(t('desktop.update.check'))!.click())
    expect(host.textContent).toContain('Fixes and polish')
    expect(button(t('desktop.update.install'))).toBeDefined()
  })

  /** Scenario: unlike the start-up check, a failed manual check tells the user why. */
  it('reports a failed manual check', async () => {
    mockIPC((cmd) => {
      if (cmd === 'update_check') throw { code: 'update_check_failed', message: 'offline' }
      return cmd === 'plugin:app|version' ? '0.1.0' : null
    })
    await mount(<AboutUpdates />)
    await act(async () => button(t('desktop.update.check'))!.click())
    expect(host.textContent).toContain(t('desktop.update.error.update_check_failed'))
  })

  /** Scenario: a build without updater says so instead of failing. */
  it('says updates are unavailable in a build without updater', async () => {
    shell(() => ({ state: 'disabled' }))
    await mount(<AboutUpdates />)
    await act(async () => button(t('desktop.update.check'))!.click())
    expect(host.textContent).toContain(t('desktop.update.disabled'))
  })

  /** Scenario: outside the desktop shell nothing is rendered. */
  it('renders nothing outside the desktop app', async () => {
    const internals = (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    try {
      await mount(<AboutUpdates />)
      expect(host.textContent).toBe('')
    } finally {
      ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = internals
    }
  })
})
