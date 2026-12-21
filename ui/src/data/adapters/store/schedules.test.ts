/**
 * Tests of the in-memory `schedules` port (browser preview and UI tests). The same rules are tested in
 * Rust (`src-tauri/src/automations/`), so these check that the preview behaves like the shell.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AutomationInput } from '@/data/schedules'
import { createMemoryStore } from './memory'
import { createMemoryProjects } from './projects'
import { createMemorySchedules, estimateNextRun } from './schedules'

/** A valid automation; tests override single fields. */
const input = (over: Partial<AutomationInput> = {}): AutomationInput => ({
  name: 'Morning briefing',
  cron_expression: '0 9 * * *',
  timezone: 'Europe/Rome',
  profile_slug: 'generic_assistant',
  prompt: 'Summarize my day.',
  session_mode: 'new',
  permission_mode: 'auto',
  ...over,
})

/** Ports wired like the browser preview: projects and conversations share one store. */
function setup() {
  const store = createMemoryStore()
  const projects = createMemoryProjects({ conversations: store.conversations })
  const schedules = createMemorySchedules({ projects, conversations: store.conversations, runDelayMs: 10 })
  return { store, projects, schedules }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createMemorySchedules', () => {
  /** Scenario: create normalises the name, starts enabled with a next run, and list returns it. */
  it('creates an enabled automation with a next run', async () => {
    const { schedules } = setup()
    const a = await schedules.create(input({ name: '  Briefing  ' }))
    expect(a).toMatchObject({ name: 'Briefing', enabled: true, project_id: null, permission_mode: 'auto', pause_reason: null })
    expect(a.next_run_at).toBeTruthy()
    expect((await schedules.list()).map((x) => x.id)).toEqual([a.id])
  })

  /** Scenario: invalid fields are refused with the same codes as the Rust store. */
  it('validates name, cron, timezone and prompt length', async () => {
    const { schedules } = setup()
    await expect(schedules.create(input({ name: '  ' }))).rejects.toMatchObject({ code: 'automation_name_required' })
    await expect(schedules.create(input({ cron_expression: 'nope' }))).rejects.toMatchObject({ code: 'invalid_cron' })
    await expect(schedules.create(input({ timezone: 'Mars/Base' }))).rejects.toMatchObject({ code: 'invalid_timezone' })
    await expect(schedules.create(input({ prompt: 'x'.repeat(20_001) }))).rejects.toMatchObject({ code: 'automation_prompt_too_long' })
    expect(await schedules.list()).toEqual([])
  })

  /** Scenario: at most 50 automations exist; the 51st is refused. */
  it('caps the number of automations', async () => {
    const { schedules } = setup()
    for (let i = 0; i < 50; i++) await schedules.create(input({ name: `A${i}` }))
    await expect(schedules.create(input())).rejects.toMatchObject({ code: 'automation_limit_reached' })
  })

  /** Scenario: a project automation is listed only for its project; an unknown project is refused. */
  it('scopes the list by project', async () => {
    const { schedules, projects } = setup()
    const p = await projects.create({ name: 'Piano' })
    const inside = await schedules.create(input({ name: 'In', project_slug: p.slug }))
    const personal = await schedules.create(input({ name: 'Out' }))
    expect(inside.project_id).toBe(p.id)
    expect((await schedules.list(p.slug)).map((a) => a.id)).toEqual([inside.id])
    expect((await schedules.list()).map((a) => a.id).sort()).toEqual([inside.id, personal.id].sort())
    await expect(schedules.create(input({ project_slug: 'missing' }))).rejects.toMatchObject({ code: 'project_not_found' })
  })

  /** Scenario: pause clears the next run, resume recomputes it; update changes fields but not the project. */
  it('pauses, resumes and updates', async () => {
    const { schedules } = setup()
    const a = await schedules.create(input())
    const paused = await schedules.pause(a.id)
    expect(paused).toMatchObject({ enabled: false, next_run_at: null })
    expect((await schedules.resume(a.id)).next_run_at).toBeTruthy()
    const edited = await schedules.update(a.id, { name: 'Renamed', permission_mode: 'ask' })
    expect(edited).toMatchObject({ name: 'Renamed', permission_mode: 'ask', cron_expression: '0 9 * * *' })
    await expect(schedules.update('missing', { name: 'x' })).rejects.toMatchObject({ code: 'not_found' })
  })

  /** Scenario: delete removes the automation and its history. */
  it('deletes an automation', async () => {
    const { schedules } = setup()
    const a = await schedules.create(input())
    await schedules.delete(a.id)
    expect(await schedules.list()).toEqual([])
    await expect(schedules.delete(a.id)).rejects.toMatchObject({ code: 'not_found' })
  })

  /**
   * Scenario: "Run now" leaves a running run that turns into success, creating a chat tagged as scheduled
   * (the tag the sidebar badge reads) with the prompt and a text-only answer.
   */
  it('simulates a run that creates a tagged chat', async () => {
    const { schedules, store } = setup()
    const a = await schedules.create(input({ session_mode: 'fixed' }))
    const runId = await schedules.runNow(a.id)
    expect((await schedules.runs(a.id))[0]).toMatchObject({ id: runId, status: 'running', trigger: 'manual' })
    await vi.advanceTimersByTimeAsync(20)
    const [run] = await schedules.runs(a.id)
    expect(run).toMatchObject({ status: 'success', conversation_id: expect.any(String) })
    const chat = run.conversation_id as string
    const row = (await store.conversations.list()).find((c) => c.id === chat)
    expect(row?.metadata).toMatchObject({ source: 'scheduled_job', cron_job_id: a.id, cron_job_name: 'Morning briefing' })
    const history = await store.conversations.history(chat)
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect((await schedules.list())[0].session_id).toBe(chat)
  })

  /** Scenario: subscribers hear every change and stop after unsubscribing. */
  it('notifies subscribers', async () => {
    const { schedules } = setup()
    const seen = vi.fn()
    const off = schedules.subscribe(seen)
    const a = await schedules.create(input())
    await schedules.pause(a.id)
    expect(seen).toHaveBeenCalledTimes(2)
    off()
    await schedules.resume(a.id)
    expect(seen).toHaveBeenCalledTimes(2)
  })

  /** Scenario: the status summarises active automations, and the autostart switch records a manual choice. */
  it('reports status and autostart', async () => {
    const { schedules } = setup()
    expect(await schedules.status()).toEqual({ enabled_count: 0, next_run_at: null, running: 0 })
    const a = await schedules.create(input())
    expect((await schedules.status()).enabled_count).toBe(1)
    await schedules.pause(a.id)
    expect((await schedules.status()).enabled_count).toBe(0)
    expect(await schedules.autostart()).toEqual({ enabled: false, user_override: false })
    expect(await schedules.setAutostart(true)).toEqual({ enabled: true, user_override: true })
  })
})

describe('estimateNextRun', () => {
  /** Scenario: a daily preset lands on the requested hour, strictly after `from`. */
  it('finds the next daily slot', () => {
    const from = new Date(2026, 0, 5, 10, 0, 0)
    const next = new Date(estimateNextRun('0 9 * * *', from))
    expect(next.getHours()).toBe(9)
    expect(next.getMinutes()).toBe(0)
    expect(next.getTime()).toBeGreaterThan(from.getTime())
  })
})
