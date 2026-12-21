/**
 * Tests of the cron preset builder/parser (`schedule-builder.ts`): every preset must survive a
 * build → parse round trip, otherwise editing an existing automation would silently change its schedule.
 */
import { describe, expect, it } from 'vitest'
import {
  buildCronExpression,
  formatTime24,
  isValidCronShape,
  parseCronExpression,
  type ScheduleBuilderState,
} from './schedule-builder'

const base: ScheduleBuilderState = {
  frequency: 'daily',
  minute: 30,
  hour: 8,
  dayOfWeek: 3,
  dayOfMonth: 15,
  everyNMinutes: 30,
  customExpression: '',
}

describe('schedule-builder', () => {
  // Scenario: each preset produces the expected 5-field expression.
  it('builds the presets', () => {
    expect(buildCronExpression(base)).toBe('30 8 * * *')
    expect(buildCronExpression({ ...base, frequency: 'weekdays' })).toBe('30 8 * * 1-5')
    expect(buildCronExpression({ ...base, frequency: 'weekly' })).toBe('30 8 * * 3')
    expect(buildCronExpression({ ...base, frequency: 'monthly' })).toBe('30 8 15 * *')
    expect(buildCronExpression({ ...base, frequency: 'hourly' })).toBe('30 * * * *')
    expect(buildCronExpression({ ...base, frequency: 'every_n_minutes' })).toBe('*/30 * * * *')
    expect(buildCronExpression({ ...base, frequency: 'custom', customExpression: ' 1 2 3 4 5 ' })).toBe('1 2 3 4 5')
  })

  // Scenario: out-of-range values are clamped instead of producing an invalid cron.
  it('clamps out-of-range values', () => {
    expect(buildCronExpression({ ...base, minute: 99, hour: -4 })).toBe('59 0 * * *')
    expect(buildCronExpression({ ...base, frequency: 'monthly', dayOfMonth: 31 })).toBe('30 8 28 * *')
    expect(buildCronExpression({ ...base, frequency: 'every_n_minutes', everyNMinutes: 7 })).toBe('*/15 * * * *')
  })

  // Scenario: build → parse keeps the frequency for every preset.
  it('round-trips the presets', () => {
    for (const frequency of ['daily', 'weekdays', 'weekly', 'monthly', 'hourly', 'every_n_minutes'] as const) {
      const expr = buildCronExpression({ ...base, frequency })
      expect(parseCronExpression(expr).frequency).toBe(frequency)
    }
  })

  // Scenario: expressions the builder cannot express are kept verbatim as "custom".
  it('falls back to custom', () => {
    const st = parseCronExpression('0 9 1,15 * *')
    expect(st.frequency).toBe('custom')
    expect(st.customExpression).toBe('0 9 1,15 * *')
    expect(parseCronExpression('bad').frequency).toBe('custom')
  })

  it('validates the 5-field shape and formats times', () => {
    expect(isValidCronShape('0 9 * * *')).toBe(true)
    expect(isValidCronShape('0 9 * *')).toBe(false)
    expect(isValidCronShape('')).toBe(false)
    expect(formatTime24(7, 5)).toBe('07:05')
  })
})
