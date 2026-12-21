// @vitest-environment happy-dom
/**
 * Render tests of the automations page against the in-memory `schedules` port: empty state, a listed
 * automation with its pause/resume action, the "only while AION is open" notice with the autostart
 * switch, and the search box. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import type { AppData } from '@/data'
import { t } from '@/i18n/i18n-store'
import { SchedulesPanel } from './SchedulesPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let data: AppData

/** Mounts the page on a fresh memory store and lets the initial loads settle. */
const mount = () =>
  act(async () => {
    root.render(
      <DataProvider value={data}>
        <SchedulesPanel />
      </DataProvider>,
    )
  })

beforeEach(() => {
  data = createAppData()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('SchedulesPanel', () => {
  // Scenario: no automations yet → the page shows the empty state, and the notice about the app having to run.
  it('shows the empty state and the lifecycle notice', async () => {
    await mount()
    expect(host.textContent).toContain(t('desktop.schedules.notice_title'))
    expect(host.querySelector('[role="switch"]')).not.toBeNull()
    // The empty state offers templates, and no automation card exists.
    expect(host.textContent).toContain('Inbox digest')
    expect(host.textContent).not.toContain(t('schedulesPage.section_paused_title'))
  })

  // Scenario: an existing automation is listed, and pausing it moves it to the paused section.
  it('lists an automation and pauses it', async () => {
    const job = await data.schedules.create({
      name: 'Nightly sync',
      cron_expression: '0 9 * * *',
      timezone: 'UTC',
      profile_slug: 'generic_assistant',
      prompt: 'Summarize my day.',
      session_mode: 'new',
      permission_mode: 'auto',
    })
    await mount()
    expect(host.textContent).toContain('Nightly sync')

    await act(async () => {
      await data.schedules.pause(job.id)
    })
    expect((await data.schedules.list()).find((j) => j.id === job.id)?.enabled).toBe(false)
    expect(host.textContent).toContain('Nightly sync')
    expect(host.textContent).toContain(t('schedulesPage.section_paused_title'))
  })

  // Scenario: the search box filters the list by name.
  it('filters by the search text', async () => {
    for (const name of ['Alpha report', 'Beta report']) {
      await data.schedules.create({
        name,
        cron_expression: '0 9 * * *',
        timezone: 'UTC',
        profile_slug: 'generic_assistant',
        prompt: 'x',
        session_mode: 'new',
        permission_mode: 'auto',
      })
    }
    await mount()
    const input = host.querySelector('input[type="search"], input[type="text"]') as HTMLInputElement
    expect(input).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'alpha')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.textContent).toContain('Alpha report')
    expect(host.textContent).not.toContain('Beta report')
  })
})
