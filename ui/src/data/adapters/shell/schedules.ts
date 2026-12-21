/**
 * `schedules` port on the Tauri shell (`src-tauri/src/automations/`).
 *
 * Role: thin wrapper over `ipc.ts`. Every rule (cron and timezone validity, the agent and the project
 * must exist, the chat reused by a `fixed` automation must belong to the same scope) lives in Rust;
 * failures arrive as {@link AutomationError}. Mutations announce themselves with
 * {@link notifyAutomationsChanged}; `subscribe` also forwards the shell's own events (the scheduler
 * starts and finishes runs while the page is open). Used by the composition root.
 */
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

import { notifyAutomationsChanged, type SchedulesPort } from '@/data/schedules'
import * as ipc from './ipc'

/** Events of `automations/runner.rs`: after any write to the tables, and when a run starts / ends. */
const CHANGED_EVENT = 'automations://changed'
const RUN_EVENT = 'automations://run'

/** Resolves `promise`, then announces the change (only on success). */
async function announced<T>(promise: Promise<T>): Promise<T> {
  const out = await promise
  notifyAutomationsChanged()
  return out
}

/** Create the shell-backed schedules port. */
export function createShellSchedules(): SchedulesPort {
  return {
    list: (projectSlug) => ipc.automationList(projectSlug ?? null),
    create: (input) => announced(ipc.automationCreate(input)),
    update: (id, patch) => announced(ipc.automationUpdate(id, patch)),
    delete: (id) => announced(ipc.automationDelete(id)),
    pause: (id) => announced(ipc.automationPause(id)),
    resume: (id) => announced(ipc.automationResume(id)),
    runNow: (id) => announced(ipc.automationRunNow(id)),
    runs: (id, limit) => ipc.automationRuns(id, limit ?? null),
    status: ipc.automationStatus,
    autostart: ipc.autostartStatus,
    setAutostart: ipc.autostartSet,
    subscribe(onChange) {
      // `listen` is asynchronous: a caller that stops before it is ready must still end up unsubscribed.
      const pending: Promise<UnlistenFn>[] = [
        listen(CHANGED_EVENT, () => onChange()),
        listen(RUN_EVENT, () => onChange()),
      ]
      return () => pending.forEach((p) => void p.then((stop) => stop()).catch(() => {}))
    },
  }
}
