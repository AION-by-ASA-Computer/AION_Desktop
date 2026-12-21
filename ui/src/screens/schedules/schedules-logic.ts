/**
 * Pure helpers of the automations screens (filtering, counting, translation keys).
 *
 * Role: keeps the decisions that do not need React out of `SchedulesPanel`, `AutomationsSection` and the
 * cards, so they can be unit-tested (`schedules-logic.test.ts`). No I/O.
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

/** Number of automations shown by a tab, given the split. */
export function visibleCount(split: SplitAutomations, tab: FilterTab): number {
  return (tab !== 'paused' ? split.active.length : 0) + (tab !== 'active' ? split.paused.length : 0)
}

/** Formats an ISO UTC instant in the automation's own zone, so it matches the cron the user wrote. */
export function formatInZone(isoUtc: string, tz?: string | null): string {
  const d = new Date(isoUtc)
  if (isNaN(d.getTime())) return isoUtc
  try {
    return d.toLocaleString(undefined, {
      timeZone: tz || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  } catch {
    // Unknown zone name (older data): the local zone is better than nothing.
    return d.toLocaleString()
  }
}
/**
 * One-line human text of a cron expression ("Every day at 09:00"), shown on cards and in the delete
 * dialog; expressions the simple builder cannot express are shown as they are.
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
  });
}
