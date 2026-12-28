/**
 * Pure helpers of the automations screens (filtering, counting, translation keys).
 *
 * Role: keeps the decisions that do not need React out of `SchedulesPanel`, `AutomationsSection` and the
 * posters, so they can be unit-tested (`schedules-logic.test.ts`). No I/O.
 */
import { formatTime24, parseCronExpression } from '@/lib/cron/schedule-builder'
import { AutomationError, type Automation, type AutomationRunStatus } from '@/data/schedules'

/** Filter tabs of the page. */
export type FilterTab = 'all' | 'active' | 'paused'

/** `pause_reason` codes the shell writes that have their own message (`schedulesPage.pause_reason.*`). */
const KNOWN_PAUSE_REASONS = new Set(['project_access_lost', 'profile_missing', 'schedules_not_allowed'])

/** Translation key explaining why the shell paused an automation; unknown codes fall back to "other". */
export function pauseReasonKey(reason: string): string {
  return KNOWN_PAUSE_REASONS.has(reason) ? `schedulesPage.pause_reason.${reason}` : 'schedulesPage.pause_reason.other'
}

/** Translation key of a run status badge. */
export function runStatusKey(status: AutomationRunStatus): string {
  return `schedulesPage.run_status.${status}`
}

/**
 * Translation key of an automation failure: each shell error code has its own sentence, anything else
 * (an unexpected error) shows the generic "could not save".
 */
export function automationErrorKey(err: unknown): string | null {
  return err instanceof AutomationError ? `schedulesPage.error.${err.code}` : null
}

/** Result of {@link splitAutomations}. */
export interface SplitAutomations {
  active: Automation[]
  paused: Automation[]
}

/**
 * Applies the search box and splits the list in active / paused, each sorted by name (active ones by
 * next run first, since "what runs next" is what matters there).
 *
 * @param query free text, matched against the name, the agent, the cron expression and the project name
 * @param projectNames project display names by project id, so a search can also hit the project
 */
export function splitAutomations(
  list: readonly Automation[],
  query: string,
  projectNames: ReadonlyMap<string, string> = new Map(),
): SplitAutomations {
  const q = query.trim().toLowerCase()
  const matches = (a: Automation) =>
    !q ||
    a.name.toLowerCase().includes(q) ||
    a.profile_slug.toLowerCase().includes(q) ||
    a.cron_expression.toLowerCase().includes(q) ||
    (a.project_id !== null && (projectNames.get(a.project_id) ?? '').toLowerCase().includes(q))
  const visible = list.filter(matches)
  const byName = (a: Automation, b: Automation) => a.name.localeCompare(b.name)
  const byNextRun = (a: Automation, b: Automation) =>
    (a.next_run_at ?? '9999').localeCompare(b.next_run_at ?? '9999') || byName(a, b)
  return {
    active: visible.filter((a) => a.enabled).sort(byNextRun),
    paused: visible.filter((a) => !a.enabled).sort(byName),
  }
}

/** What a new automation starts with when it comes from an example; an empty one starts blank. */
export interface AutomationSeed {
  name?: string
  prompt?: string
  cron?: string
}

/**
 * What the clock of an automation shows: the time of day of a schedule with one, or `every`, the minutes between two runs
 * of a schedule that repeats within the hour. All null for a hand-written cron with no single time.
 */
export function clockOf(cronExpression: string): { hour: number | null; minute: number | null; every: number | null } {
  const st = parseCronExpression(cronExpression)
  if (st.frequency === 'custom') return { hour: null, minute: null, every: null }
  if (st.frequency === 'every_n_minutes') return { hour: null, minute: st.everyNMinutes % 60, every: st.everyNMinutes }
  if (st.frequency === 'hourly') return { hour: null, minute: st.minute, every: 60 }
  return { hour: st.hour, minute: st.minute, every: null }
}

/**
 * The one day an automation runs on, for its calendar: a weekday (0 = Sunday) or a day of the month. Null when no single
 * day was chosen (every day, Monday to Friday, within the hour, a hand-written cron with several days).
 */
export function dayOf(cronExpression: string): { weekday: number } | { monthDay: number } | null {
  const st = parseCronExpression(cronExpression)
  // Cron also accepts 7 for Sunday.
  if (st.frequency === 'weekly') return { weekday: st.dayOfWeek % 7 }
  if (st.frequency === 'monthly') return { monthDay: st.dayOfMonth }
  return null
}

/**
 * Next run as people say it: "oggi, 09:00", "domani, 09:00", "venerdì, 17:00", then the date from a week on. In the zone
 * of the automation, so the hour matches the schedule the user wrote.
 */
export function formatNextRun(isoUtc: string, tz: string | null | undefined, locale: string, now: Date = new Date()): string {
  const at = new Date(isoUtc)
  if (isNaN(at.getTime())) return isoUtc
  try {
    const timeZone = tz || undefined
    /** Calendar day in that zone, as a day number, so midnight and daylight saving do not count as distance. */
    const dayOf = (d: Date) => Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)}T00:00:00Z`) / 86_400_000
    const days = dayOf(at) - dayOf(now)
    const time = at.toLocaleTimeString(locale, { timeZone, hour: '2-digit', minute: '2-digit', hour12: false })
    const day =
      days === 0 || days === 1
        ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day')
        : days > 1 && days < 7
          ? at.toLocaleDateString(locale, { timeZone, weekday: 'long' })
          : at.toLocaleDateString(locale, { timeZone, day: 'numeric', month: 'short' })
    return `${day}, ${time}`
  } catch {
    // Unknown zone name (older data): the local zone is better than nothing.
    return at.toLocaleString(locale)
  }
}

/**
 * One-line human text of a cron expression ("Every day at 09:00"), shown on posters and in the
 * dialogs; expressions the simple builder cannot express are shown as they are.
 *
 * @param tr translator (`useT()`)
 */
export function describeCronHuman(
  cronExpression: string,
  tr: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const st = parseCronExpression(cronExpression);
  if (st.frequency === "custom") {
    return cronExpression;
  }
  const key = `schedulesPage.cron.summary.${st.frequency}`;
  return tr(key, {
    time: formatTime24(st.hour, st.minute),
    day: tr(`schedulesPage.cron.weekday.${st.dayOfWeek}`),
    dom: st.dayOfMonth,
    n: st.everyNMinutes,
    // Used by the hourly summary; without it the placeholder showed up raw.
    minute: st.minute,
  });
}
