/**
 * Tests of the pure helpers behind the automations screens (`schedules-logic.ts`): list splitting,
 * search, tab counts and translation-key selection.
 */
import { describe, expect, it } from 'vitest'
import { AutomationError, type Automation } from '@/data/schedules'
import {
  automationErrorKey,
  describeCronHuman,
  clockOf,
  dayOf,
  formatNextRun,
  pauseReasonKey,
  splitAutomations,
} from './schedules-logic'

function make(over: Partial<Automation>): Automation {
  return {
    id: over.name ?? 'x',
    name: 'a',
    description: '',
    cron_expression: '0 9 * * *',
    timezone: 'UTC',
    profile_slug: 'default',
    prompt: 'p',
    session_mode: 'new',
    session_id: null,
    project_id: null,
    permission_mode: 'auto',
    enabled: true,
    pause_reason: null,
    next_run_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    color: null,
    ...over,
  }
}

describe('schedules-logic', () => {
  // Scenario: the calendar shows only for one weekday or one day of the month; daily, Monday to Friday, hourly and lists have none.
  it('finds the single day of a schedule', () => {
    expect(dayOf('0 17 * * 5')).toEqual({ weekday: 5 })
    expect(dayOf('0 17 * * 7')).toEqual({ weekday: 0 })
    expect(dayOf('0 9 15 * *')).toEqual({ monthDay: 15 })
    for (const cron of ['0 9 * * *', '0 9 * * 1-5', '5 * * * *', '*/15 * * * *', '0 9 1,15 * *', 'x']) expect(dayOf(cron)).toBeNull()
  })

  const list = [
    make({ name: 'late', next_run_at: '2026-02-02T00:00:00Z' }),
    make({ name: 'soon', next_run_at: '2026-02-01T00:00:00Z' }),
    make({ name: 'zeta', enabled: false }),
    make({ name: 'alpha', enabled: false, project_id: 'p1' }),
  ]

  // Scenario: active sorted by next run, paused by name.
  it('splits and sorts', () => {
    const s = splitAutomations(list, '')
    expect(s.active.map((a) => a.name)).toEqual(['soon', 'late'])
    expect(s.paused.map((a) => a.name)).toEqual(['alpha', 'zeta'])
  })

  // Scenario: search hits name and the joined project name.
  it('searches by name and project', () => {
    expect(splitAutomations(list, 'SOO').active.map((a) => a.name)).toEqual(['soon'])
    const byProject = splitAutomations(list, 'acme', new Map([['p1', 'Acme']]))
    expect(byProject.paused.map((a) => a.name)).toEqual(['alpha'])
    expect(byProject.active).toHaveLength(0)
  })

  it('maps keys', () => {
    expect(pauseReasonKey('profile_missing')).toBe('schedulesPage.pause_reason.profile_missing')
    expect(pauseReasonKey('weird')).toBe('schedulesPage.pause_reason.other')
    expect(automationErrorKey(new AutomationError('invalid_cron'))).toBe('schedulesPage.error.invalid_cron')
    expect(automationErrorKey(new Error('x'))).toBeNull()
  })

  it('describes cron and formats dates', () => {
    const tr = (k: string) => k
    expect(describeCronHuman('0 9 * * *', tr)).toBe('schedulesPage.cron.summary.daily')
    expect(describeCronHuman('0 9 1,15 * *', tr)).toBe('0 9 1,15 * *')
    // An hourly schedule passes its minute, or the text would show the raw placeholder.
    expect(describeCronHuman('20 * * * *', (k, v) => `${k} ${v?.minute}`)).toBe('schedulesPage.cron.summary.hourly 20')
  })

  // Scenario: the next run reads as a day near now, in the zone of the automation; bad data never throws.
  it('says when the next run is', () => {
    const now = new Date('2026-02-01T21:30:00Z') // Sunday evening in UTC, already 22:30 in Rome
    expect(formatNextRun('2026-02-01T22:15:00Z', 'Europe/Rome', 'en', now)).toBe('today, 23:15')
    expect(formatNextRun('2026-02-01T23:15:00Z', 'Europe/Rome', 'en', now)).toBe('tomorrow, 00:15')
    expect(formatNextRun('2026-02-06T16:00:00Z', 'Europe/Rome', 'it', now)).toBe('venerdì, 17:00')
    expect(formatNextRun('2026-02-20T16:00:00Z', 'UTC', 'en', now)).toContain('20')
    expect(formatNextRun('garbage', 'UTC', 'en')).toBe('garbage')
    expect(formatNextRun('2026-02-01T10:00:00Z', 'Not/AZone', 'en')).not.toBe('')
  })

  // Scenario: the clock shows the time, the interval of a repeating schedule, or nothing for a cron with several times.
  it('reads the clock of a schedule', () => {
    expect(clockOf('30 17 * * 5')).toEqual({ hour: 17, minute: 30, every: null })
    expect(clockOf('*/15 * * * *')).toEqual({ hour: null, minute: 15, every: 15 })
    expect(clockOf('0 9,18 * * *')).toEqual({ hour: null, minute: null, every: null })
  })
})
