/**
 * Port `schedules`: automations (prompts the agent runs on a cron schedule, with no window open).
 *
 * Role: replaces the vendor client `lib/api/aion.ts` cron-job functions (AION Agents `/v1/cron-jobs*`).
 * The scheduler, the headless runs, the tray and the "missed run" policy live in the Rust shell
 * (`src-tauri/src/automations/`); this port only lists/edits automations and reads their run history.
 * An automation may belong to a project (fixed at creation) and carries the permission mode its runs
 * use (nobody is there to confirm an action).
 * Used by `screens/schedules/` (the `/schedules` page) and `screens/projects/AutomationsSection.tsx`.
 * Implementations: `adapters/shell/schedules.ts` (Tauri) and `adapters/store/schedules.ts` (browser
 * preview and tests). Interfaces only, plus pure helpers.
 */
import type { AgentColor } from '@/data/profiles'

/** `fixed` reuses one chat across runs, `new` opens a chat per run. */
export type AutomationSessionMode = 'fixed' | 'new'

/** What a run may do without asking: `ask` denies actions that need confirmation. */
export type AutomationPermissionMode = 'ask' | 'auto' | 'full'

/** An automation as the Rust shell returns it (`AutomationRow`). */
export interface Automation {
  id: string
  name: string
  description: string
  cron_expression: string
  /** IANA zone the cron expression is evaluated in. */
  timezone: string
  profile_slug: string
  prompt: string
  session_mode: AutomationSessionMode
  /** Chat reused by `fixed`; null until the first run creates it. */
  session_id: string | null
  /** Project it belongs to (null = personal). The row carries the id, not the slug. */
  project_id: string | null
  permission_mode: AutomationPermissionMode
  enabled: boolean
  /** Why the shell paused it (`profile_missing`, `project_access_lost`...); null when active or paused by hand. */
  pause_reason: string | null
  /** Next fire time, ISO-8601 UTC; null while paused. */
  next_run_at: string | null
  created_at: string
  updated_at: string
  /** Colour id picked by the user (`AGENT_COLORS`); null = the screens derive one from the name (`colorOf`). */
  color: string | null
}

/** Outcome of a run. `skipped` also covers "missed while the app was not running". */
export type AutomationRunStatus = 'running' | 'success' | 'error' | 'skipped' | 'needs_confirmation'

/** What started a run. */
export type AutomationRunTrigger = 'scheduler' | 'manual' | 'catchup'

/** One entry of the run history (`RunRow`). */
export interface AutomationRun {
  id: string
  automation_id: string
  trigger: AutomationRunTrigger
  started_at: string
  finished_at: string | null
  status: AutomationRunStatus
  /** Chat the run produced (open it at `/c/<id>`). */
  conversation_id: string | null
  error_message: string | null
  /** First 4000 characters of the assistant answer. */
  assistant_preview: string | null
}

/** Fields of a new automation (`NewInput`). */
export interface AutomationInput {
  name: string
  description?: string
  cron_expression: string
  timezone: string
  profile_slug: string
  prompt: string
  session_mode: AutomationSessionMode
  session_id?: string | null
  /** Project to create it in; omitted for a personal automation. */
  project_slug?: string | null
  permission_mode: AutomationPermissionMode
  color?: AgentColor
}

/** Fields that may change (`PatchInput`); the project never does. */
export type AutomationPatch = Partial<Omit<AutomationInput, 'project_slug'>>

/** Summary of the scheduler (`AutomationStatus`). */
export interface AutomationStatus {
  enabled_count: number
  next_run_at: string | null
  running: number
}

/** Launch-at-login state (`AutostartStatus`). */
export interface AutostartStatus {
  enabled: boolean
  /** The user chose explicitly: the automations no longer decide. */
  user_override: boolean
}

/** Error codes of the shell (`StoreError`) the UI can explain. */
export type AutomationErrorCode =
  | 'invalid_cron'
  | 'invalid_timezone'
  | 'invalid_input'
  | 'profile_missing'
  | 'project_access_lost'
  | 'project_not_found'
  | 'session_project_mismatch'
  | 'not_found'
  | 'automation_name_required'
  | 'automation_prompt_too_long'
  | 'automation_limit_reached'

/** Failure of an automation operation. */
export class AutomationError extends Error {
  readonly code: AutomationErrorCode
  constructor(code: AutomationErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'AutomationError'
    this.code = code
  }
}

/** Window event sent after every change to the automations (create, edit, pause, run finished...). */
export const AUTOMATIONS_CHANGED_EVENT = 'aion-automations-changed'

/** Dispatches {@link AUTOMATIONS_CHANGED_EVENT}. */
export function notifyAutomationsChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(AUTOMATIONS_CHANGED_EVENT))
}

/** Port `schedules`. Mutations announce themselves with {@link notifyAutomationsChanged}. */
export interface SchedulesPort {
  /** Automations of the project `projectSlug`, or every one (personal and project) when omitted. */
  list(projectSlug?: string | null): Promise<Automation[]>
  create(input: AutomationInput): Promise<Automation>
  update(id: string, patch: AutomationPatch): Promise<Automation>
  /** Deletes the automation and its run history; the chats it produced stay. */
  delete(id: string): Promise<void>
  /** Pause by the user's choice. */
  pause(id: string): Promise<Automation>
  /** Resume; refused (`profile_missing` / `project_access_lost`) while the cause of an automatic pause remains. */
  resume(id: string): Promise<Automation>
  /** Starts a run now; resolves with its run id while the run goes on in the background. */
  runNow(id: string): Promise<string>
  /** Run history, newest first. */
  runs(id: string, limit?: number): Promise<AutomationRun[]>
  status(): Promise<AutomationStatus>
  autostart(): Promise<AutostartStatus>
  setAutostart(enabled: boolean): Promise<AutostartStatus>
  /**
   * Calls `cb` whenever an automation or a run changes (also for changes made by the scheduler while
   * the page is open). Returns the unsubscribe function.
   */
  subscribe(cb: () => void): () => void
}
