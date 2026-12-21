/**
 * Tests of the pure helpers behind the automations screens (`schedules-logic.ts`): list splitting,
 * search, tab counts and translation-key selection.
 */
import { describe, expect, it } from 'vitest'
import { AutomationError, type Automation } from '@/data/schedules'
import {
  automationErrorKey,
  describeCronHuman,
  formatInZone,
  pauseReasonKey,
  splitAutomations,
  visibleCount,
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
    ...over,
  }
}

describe('schedules-logic', () => {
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
    expect(visibleCount(s, 'all')).toBe(4)
    expect(visibleCount(s, 'active')).toBe(2)
    expect(visibleCount(s, 'paused')).toBe(2)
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
    expect(formatInZone('garbage', 'UTC')).toBe('garbage')
    expect(formatInZone('2026-02-01T10:00:00Z', 'Not/AZone')).not.toBe('')
  })
})
