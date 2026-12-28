// @vitest-environment happy-dom
/**
 * Render tests of the automations page against the in-memory `schedules` port: first run with its examples, a poster
 * and its actions (menu, delete), the "only while AION is open" note with the autostart switch, the search box and the
 * steps of the editor. Rendered with react-dom + `act` (no testing-library in the project).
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
    // The first run offers examples, and no automation poster exists.
    expect(host.textContent).toContain('Inbox digest')
    expect(host.querySelector('h2')).toBeNull()
  })

  // Scenario: an existing automation is listed, and pausing it marks its poster and offers to resume it.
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
    expect(host.querySelector('.po-off .po-st')?.textContent).toBe(t('schedulesPage.section_paused'))
    expect(host.querySelector('.po-off .go')?.textContent).toBe(t('schedulesPage.resume'))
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

  // Scenario: deleting from the poster menu asks first; only the confirmation deletes.
  it('deletes an automation after a confirmation', async () => {
    await data.schedules.create({ name: 'Old report', cron_expression: '0 9 * * *', timezone: 'UTC', profile_slug: 'generic_assistant', prompt: 'x', session_mode: 'new', permission_mode: 'auto' })
    await mount()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="menuitem"].del')!.click())
    expect(await data.schedules.list()).toHaveLength(1)
    await act(async () => document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click())
    expect(await data.schedules.list()).toHaveLength(0)
    expect(host.textContent).toContain(t('desktop.schedules.deleted', { name: 'Old report' }))
  })

  // Scenario: an example opens the editor filled with its schedule; three steps later the automation exists.
  it('creates an automation from an example', async () => {
    await mount()
    const example = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(t('schedulesPage.templates.weekly.name')))!
    await act(async () => example.click())
    const next = () => act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click())
    await next()
    await next()
    await next()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect((await data.schedules.list()).map((j) => [j.name, j.cron_expression])).toEqual([[t('schedulesPage.templates.weekly.name'), '0 17 * * 5']])
  })

  // Scenario: the colour picked in the editor is saved and stays when the automation is renamed; only the one with a single day has a calendar.
  it('saves the colour and shows the calendar', async () => {
    const base = { timezone: 'UTC', profile_slug: 'aion_std', prompt: 'p', session_mode: 'new', permission_mode: 'auto' } as const
    const monthly = await data.schedules.create({ ...base, name: 'Monthly', cron_expression: '0 9 15 * *' })
    await data.schedules.create({ ...base, name: 'Daily', cron_expression: '0 9 * * *' })
    await mount()
    expect([...host.querySelectorAll('.po-cal')].map((c) => c.closest('li')!.querySelector('h2')!.textContent)).toEqual(['Monthly'])
    expect(host.querySelector('.po-cal i')!.textContent).toBe('15')
    await act(async () => host.querySelector('.po-cal')!.closest('li')!.querySelector<HTMLButtonElement>('.hit')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${t('desktop.agents.colors.plum')}"]`)!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click())
    const stored = async () => (await data.schedules.list()).find((j) => j.id === monthly.id)!
    expect((await stored()).color).toBe('plum')
    await data.schedules.update(monthly.id, { name: 'Renamed' })
    expect((await stored()).color).toBe('plum')
  })

  // Scenario: the first step without a name does not go on and says what is missing.
  it('does not leave the first step without a name', async () => {
    await mount()
    await act(async () => host.querySelector<HTMLButtonElement>('button.ag-nw')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click())
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(t('schedulesPage.form_required'))
    expect(document.querySelector('[aria-current="step"]')?.textContent).toBe(t('desktop.schedules.step_task'))
  })
})
