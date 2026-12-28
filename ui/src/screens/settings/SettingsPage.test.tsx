// @vitest-environment happy-dom
/**
 * Tests of the Settings screen: which section an address opens, the menu, the preferences (applied to the
 * page and remembered), the notification switches over a mocked shell, and the note shown in place of the
 * sections that need the desktop app. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setLocale, t } from '@/i18n/i18n-store'
import { applyChatTheme, CHAT_THEME_STORAGE_KEY, watchSystemTheme } from '@/lib/theme/chat-theme'
import { UI_FONT_STORAGE_KEY } from '@/lib/theme/ui-font'
import { navigate } from '@/router'
import { getNotificationSettings, resetNotificationSettings } from '@/shell/notifications/settings'
import SettingsPage from './SettingsPage'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const html = document.documentElement

/** Opens an address of the screen. */
const open = (path: string) =>
  act(async () => {
    navigate(path)
    root.render(<SettingsPage />)
  })
const heading = () => host.querySelector('h1')?.textContent
const title = (id: string) => t(`desktop.settings.sections.${id}.title`)
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
const radio = (value: string) => host.querySelector(`input[type=radio][value="${value}"]`)
const pref = (key: string) => t(`desktop.settings.preferences.${key}`)
const byLabel = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

beforeEach(() => {
  localStorage.clear()
  resetNotificationSettings()
  setLocale('en')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  clearMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { isTauri?: boolean }).isTauri
  delete html.dataset.theme
  delete html.dataset.uiFont
})

describe('sections', () => {
  /** `/settings` and unknown sections open the first one; the menu marks the section on screen. */
  it('opens the section of the address', async () => {
    for (const [path, id] of [
      ['/settings', 'models'],
      ['/settings/unknown', 'models'],
      ['/settings/notifications', 'notifications'],
      ['/settings/preferences', 'preferences'],
      ['/settings/ocr', 'ocr'],
      ['/settings/about', 'about'],
    ] as const) {
      await open(path)
      expect(heading()).toBe(title(id))
      expect(host.querySelector('nav [aria-current="page"]')?.textContent).toBe(title(id))
    }
  })

  /** Choosing an entry of the menu changes both the address and the section. */
  it('moves between sections from the menu', async () => {
    await open('/settings')
    const scroller = host.firstElementChild!
    scroller.scrollTop = 200
    await click(host.querySelector('nav a[href="/settings/ocr"]'))
    // A new section starts from the top.
    expect(scroller.scrollTop).toBe(0)
    expect(window.location.pathname).toBe('/settings/ocr')
    expect(host.textContent).toContain(t('desktop.settings.ocr.status'))
  })

  /** In a plain browser there is no shell: a note instead of an empty section. */
  it('explains the sections that need the desktop app', async () => {
    await open('/settings/notifications')
    expect(host.textContent).toContain(t('desktop.settings.desktop_only'))
  })
})

describe('preferences', () => {
  /** Theme and font reach `<html>`, which the styles read, and the storage. */
  it('applies and remembers theme and font', async () => {
    await open('/settings/preferences')
    await click(radio('light'))
    expect(html.dataset.theme).toBe('light')
    expect(localStorage.getItem(CHAT_THEME_STORAGE_KEY)).toBe('light')
    await click(radio('serif'))
    expect(html.dataset.uiFont).toBe('serif')
    expect(localStorage.getItem(UI_FONT_STORAGE_KEY)).toBe('serif')
  })

  /** "Same as system" follows the system's changes; a fixed theme ignores them. */
  it('follows the system theme only when asked to', async () => {
    const system = Object.assign(new EventTarget(), { matches: true })
    vi.stubGlobal('matchMedia', () => system)
    const change = (light: boolean) => {
      system.matches = light
      system.dispatchEvent(new Event('change'))
    }
    const stop = watchSystemTheme()
    await open('/settings/preferences')
    // Two groups have a "system" choice: the theme is the first.
    await click(radio('system'))
    expect(html.dataset.theme).toBe('light')
    await act(async () => change(false))
    expect(html.dataset.theme).toBe('dark')
    expect(localStorage.getItem(CHAT_THEME_STORAGE_KEY)).toBe('system')
    await act(async () => applyChatTheme('dark'))
    change(true)
    expect(html.dataset.theme).toBe('dark')
    stop()
  })

  /** The text size moves one step at a time, stops at the limit and can be reset. */
  it('changes the text size within its limits', async () => {
    await open('/settings/preferences')
    const larger = byLabel(pref('size_larger'))
    for (let i = 0; i < 6; i++) await click(larger)
    expect(html.style.getPropertyValue('--aion-chat-font-size')).toBe('20px')
    expect(larger?.disabled).toBe(true)
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === pref('size_reset')))
    expect(html.style.getPropertyValue('--aion-chat-font-size')).toBe('14px')
  })

  /** A typed size applies as soon as it is a valid one; a number beyond the limits is corrected on leaving the field. */
  it('accepts the text size as a number of pixels', async () => {
    await open('/settings/preferences')
    const field = host.querySelector<HTMLInputElement>('input[type=number]')!
    const type = (value: string) =>
      act(async () => {
        // React listens to the native setter, so a plain assignment would go unnoticed.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const size = () => html.style.getPropertyValue('--aion-chat-font-size')
    await type('9')
    expect(size()).toBe('9px')
    await type('2')
    expect(size()).toBe('9px')
    await act(async () => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(size()).toBe('8px')
    expect(field.value).toBe('8')
  })

  /** The language changes the page itself at once. */
  it('changes the language', async () => {
    await open('/settings/preferences')
    await click(radio('it'))
    expect(heading()).toBe('Preferenze')
  })
})

describe('notifications', () => {
  /** Chat choices stay in the UI; the one on automations is read from and saved in the shell. */
  it('edits the three choices', async () => {
    const saved: unknown[] = []
    ;(globalThis as { isTauri?: boolean }).isTauri = true
    mockIPC((cmd, args) => {
      if (cmd === 'automation_start_notice_get') return true
      if (cmd === 'automation_start_notice_set') saved.push(args)
      return null
    })
    await open('/settings/notifications')
    const switches = [...host.querySelectorAll('[role=switch]')]
    expect(switches.map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true'])
    // The example follows the row the user is on.
    expect(host.textContent).toContain(t('desktop.notifications.reason.question'))
    await act(async () => (switches[1] as HTMLElement).focus())
    expect(host.textContent).toContain(t('desktop.notifications.reason.done'))
    await click(switches[1])
    expect(getNotificationSettings()).toEqual({ attention: true, done: false })
    await click(switches[2])
    expect(saved).toEqual([{ enabled: false }])
  })
})
