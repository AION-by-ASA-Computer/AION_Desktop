/**
 * In-memory implementation of the `schedules` port, for the browser preview (`vite`) and the tests.
 *
 * Role: outside the Tauri shell there is no scheduler, so nothing fires by itself: only "Run now"
 * does, and it fakes a run (a `running` row that becomes `success` shortly after, with a chat created
 * through the conversations port and tagged `metadata.source = "scheduled_job"` like the Rust runner
 * does). Validation mirrors `src-tauri/src/automations/` (name, prompt and description limits,
 * cron shape, timezone, enums, the project must exist, a chat is reused only by a `fixed`
 * automation, the cap of 50 automations, the 50 runs kept per automation). Everything is lost on
 * reload. Limitation: the cron expression is only checked for its 5-field shape (the real parser is
 * `automations/cron.rs`) and `next_run_at` is a coarse estimate.
 */
import type { ConversationsPort } from '@/data/conversations'
import type { ProjectsPort } from '@/data/projects'
import { parseCronExpression, isValidCronShape } from '@/lib/cron/schedule-builder'
import {
  AutomationError,
  notifyAutomationsChanged,
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationRunTrigger,
  type SchedulesPort,
} from '@/data/schedules'

/** Limits of `src-tauri/src/automations/store.rs`. */
const NAME_MAX = 120
const DESCRIPTION_MAX = 2000
const PROMPT_MAX = 20_000
const MAX_AUTOMATIONS = 50
const RUNS_KEPT = 50
const PREVIEW_MAX = 4000

/** Dependencies of the memory adapter. All optional: without them the matching feature degrades. */
export interface MemorySchedulesDeps {
  /** Resolves `project_slug` to a project id; without it a project slug is rejected. */
  projects?: Pick<ProjectsPort, 'get'>
  /** Receives the chats of fake runs; without it a run records only an id. */
  conversations?: Pick<ConversationsPort, 'upsertMessage' | 'updateMetadata' | 'setProfile'>
  newId?: () => string
  /** Clock, injectable so tests get stable timestamps. */
  now?: () => Date
  /** How long a fake run stays `running` (ms). */
  runDelayMs?: number
}

/**
 * Coarse next fire time (ISO UTC) of `cron` after `from`, in the browser's own zone: exact for the
 * simple presets of the builder (daily, weekdays, weekly, monthly, hourly, every N minutes), one hour
 * ahead for anything custom. Only used to fill the preview; Rust computes the real value.
 */
export function estimateNextRun(cron: string, from: Date): string {
  const st = parseCronExpression(cron)
  const next = new Date(from)
  next.setSeconds(0, 0)
  const matches = (d: Date): boolean => {
    switch (st.frequency) {
      case 'daily':
        return d.getHours() === st.hour && d.getMinutes() === st.minute
      case 'weekdays':
        return d.getDay() >= 1 && d.getDay() <= 5 && d.getHours() === st.hour && d.getMinutes() === st.minute
      case 'weekly':
        return d.getDay() === st.dayOfWeek && d.getHours() === st.hour && d.getMinutes() === st.minute
      case 'monthly':
        return d.getDate() === st.dayOfMonth && d.getHours() === st.hour && d.getMinutes() === st.minute
      case 'hourly':
        return d.getMinutes() === st.minute
      case 'every_n_minutes':
        return d.getMinutes() % st.everyNMinutes === 0
      default:
        return false
    }
  }
  if (st.frequency === 'custom') return new Date(from.getTime() + 3_600_000).toISOString()
  // Walk minute by minute (at most 32 days): cheap enough for a preview.
  for (let i = 0; i < 32 * 24 * 60; i++) {
    next.setMinutes(next.getMinutes() + 1)
    if (matches(next)) return next.toISOString()
  }
  return new Date(from.getTime() + 3_600_000).toISOString()
}

/** Create a memory-backed schedules port (see module header). */
export function createMemorySchedules(deps: MemorySchedulesDeps = {}): SchedulesPort {
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const clock = deps.now ?? (() => new Date())
  const runDelay = deps.runDelayMs ?? 400
  const automations = new Map<string, Automation>()
  const runs = new Map<string, AutomationRun[]>()
  const listeners = new Set<() => void>()
  let autostart = { enabled: false, user_override: false }

  /** Tells open pages (window event for hooks, listeners for `subscribe`) that something changed. */
  function changed(): void {
    notifyAutomationsChanged()
    listeners.forEach((cb) => cb())
  }

  /** The automation `id`. @throws AutomationError `not_found` */
  function require(id: string): Automation {
    const a = automations.get(id)
    if (!a) throw new AutomationError('not_found')
    return a
  }

  /** Field checks shared by create and update (same codes as `automations/store.rs`). */
  function validate(f: Partial<AutomationInput>): void {
    if (f.name !== undefined && !f.name.trim()) throw new AutomationError('automation_name_required')
    if (f.name !== undefined && f.name.trim().length > NAME_MAX) throw new AutomationError('invalid_input')
    if (f.description !== undefined && f.description.length > DESCRIPTION_MAX) throw new AutomationError('invalid_input')
    if (f.prompt !== undefined && !f.prompt.trim()) throw new AutomationError('invalid_input')
    if (f.prompt !== undefined && f.prompt.length > PROMPT_MAX) throw new AutomationError('automation_prompt_too_long')
    if (f.cron_expression !== undefined && !isValidCronShape(f.cron_expression)) throw new AutomationError('invalid_cron')
    if (f.timezone !== undefined) {
      try {
        new Intl.DateTimeFormat(undefined, { timeZone: f.timezone })
      } catch {
        throw new AutomationError('invalid_timezone')
      }
    }
    if (f.session_mode !== undefined && f.session_mode !== 'fixed' && f.session_mode !== 'new') throw new AutomationError('invalid_input')
    if (f.permission_mode !== undefined && !['ask', 'auto', 'full'].includes(f.permission_mode)) throw new AutomationError('invalid_input')
  }

  /** Appends a run row and drops the oldest beyond the retention limit. */
  function pushRun(run: AutomationRun): void {
    const list = [run, ...(runs.get(run.automation_id) ?? [])].slice(0, RUNS_KEPT)
    runs.set(run.automation_id, list)
  }

  /** Replaces the stored copy of an automation. */
  function save(a: Automation): Automation {
    automations.set(a.id, a)
    return structuredClone(a)
  }

  /** Fake run: `running` now, `success` after `runDelay`, with a chat tagged as scheduled. */
  function simulateRun(a: Automation, trigger: AutomationRunTrigger, runId: string): void {
    const run: AutomationRun = {
      id: runId,
      automation_id: a.id,
      trigger,
      started_at: clock().toISOString(),
      finished_at: null,
      status: 'running',
      conversation_id: null,
      error_message: null,
      assistant_preview: null,
    }
    pushRun(run)
    changed()
    setTimeout(async () => {
      const answer = `(browser preview) Simulated answer for “${a.name}”.`
      const chat = a.session_mode === 'fixed' && a.session_id ? a.session_id : newId()
      if (deps.conversations) {
        const { conversations } = deps
        await conversations.upsertMessage(chat, { id: newId(), role: 'user', content: a.prompt })
        await conversations.upsertMessage(chat, {
          id: newId(),
          role: 'assistant',
          content: answer,
          timeline: [{ kind: 'text', id: 'text_0', content: answer }],
        } as Parameters<typeof conversations.upsertMessage>[1])
        await conversations.setProfile(chat, a.profile_slug)
        await conversations.updateMetadata(chat, { source: 'scheduled_job', cron_job_id: a.id, cron_job_name: a.name })
      }
      if (a.session_mode === 'fixed' && !a.session_id) save({ ...a, session_id: chat })
      run.status = 'success'
      run.finished_at = clock().toISOString()
      run.conversation_id = chat
      run.assistant_preview = answer.slice(0, PREVIEW_MAX)
      changed()
    }, runDelay)
  }

  return {
    async list(projectSlug) {
      let projectId: string | null = null
      if (projectSlug) projectId = await resolveProject(projectSlug)
      return [...automations.values()]
        .filter((a) => !projectSlug || a.project_id === projectId)
        .sort((x, y) => x.created_at.localeCompare(y.created_at))
        .map((a) => structuredClone(a))
    },

    async create(input) {
      validate(input)
      if (automations.size >= MAX_AUTOMATIONS) throw new AutomationError('automation_limit_reached')
      if (input.session_id && input.session_mode !== 'fixed') throw new AutomationError('invalid_input')
      const projectId = input.project_slug ? await resolveProject(input.project_slug) : null
      const ts = clock()
      const row: Automation = {
        id: newId(),
        name: input.name.trim(),
        description: input.description ?? '',
        cron_expression: input.cron_expression.trim(),
        timezone: input.timezone,
        profile_slug: input.profile_slug,
        prompt: input.prompt,
        session_mode: input.session_mode,
        session_id: input.session_id ?? null,
        project_id: projectId,
        permission_mode: input.permission_mode,
        enabled: true,
        pause_reason: null,
        next_run_at: estimateNextRun(input.cron_expression, ts),
        created_at: ts.toISOString(),
        updated_at: ts.toISOString(),
        color: input.color ?? null,
      }
      const out = save(row)
      changed()
      return out
    },

    async update(id, patch) {
      const current = require(id)
      validate(patch)
      if (patch.session_id && (patch.session_mode ?? current.session_mode) !== 'fixed') throw new AutomationError('invalid_input')
      const { session_id, name, ...rest } = patch
      const next: Automation = {
        ...current,
        ...rest,
        name: name !== undefined ? name.trim() : current.name,
        session_id: session_id !== undefined ? session_id : current.session_id,
        updated_at: clock().toISOString(),
      } as Automation
      if (patch.cron_expression !== undefined && next.enabled) next.next_run_at = estimateNextRun(next.cron_expression, clock())
      const out = save(next)
      changed()
      return out
    },

    async delete(id) {
      require(id)
      automations.delete(id)
      runs.delete(id)
      changed()
    },

    async pause(id) {
      const out = save({ ...require(id), enabled: false, pause_reason: null, next_run_at: null })
      changed()
      return out
    },

    async resume(id) {
      const a = require(id)
      const out = save({ ...a, enabled: true, pause_reason: null, next_run_at: estimateNextRun(a.cron_expression, clock()) })
      changed()
      return out
    },

    async runNow(id) {
      const a = require(id)
      const runId = newId()
      simulateRun(a, 'manual', runId)
      return runId
    },

    async runs(id, limit) {
      return structuredClone((runs.get(id) ?? []).slice(0, limit ?? RUNS_KEPT))
    },

    async status() {
      const active = [...automations.values()].filter((a) => a.enabled)
      const next = active.map((a) => a.next_run_at).filter((n): n is string => !!n).sort()[0] ?? null
      const running = [...runs.values()].filter((l) => l.some((r) => r.status === 'running')).length
      return { enabled_count: active.length, next_run_at: next, running }
    },

    async autostart() {
      return { ...autostart }
    },

    async setAutostart(enabled) {
      autostart = { enabled, user_override: true }
      return { ...autostart }
    },

    subscribe(cb) {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
  }

  /** Project id for `slug`. @throws AutomationError `project_not_found` */
  async function resolveProject(slug: string): Promise<string> {
    if (!deps.projects) throw new AutomationError('project_not_found')
    try {
      return (await deps.projects.get(slug)).id
    } catch {
      throw new AutomationError('project_not_found')
    }
  }
}
