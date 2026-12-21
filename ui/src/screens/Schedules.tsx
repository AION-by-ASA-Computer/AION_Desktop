/**
 * "Automazioni" screen entry point, mounted by `App` for `/schedules`.
 *
 * Role: thin wrapper over `SchedulesPanel` (same pattern as `Plugins.tsx`). Kept apart so the route table
 * stays a list of one-line imports.
 */
import { SchedulesPanel } from './schedules/SchedulesPanel'

export default function Schedules() {
  return <SchedulesPanel />
}
