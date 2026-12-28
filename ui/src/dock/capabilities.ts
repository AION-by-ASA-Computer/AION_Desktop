/**
 * Capability registry of the right dock (docs/piano-fase-5-dock.md, Traccia A / T1).
 *
 * Role: the only place that knows which dock tabs the desktop product ships today. The tab bar
 * (`dock/DockShell.tsx`) renders whatever `getAvailableTabs` returns, so a new tab is added here
 * without touching the tab-bar code.
 * Used by: `dock/useDockState.tsx`, `dock/DockShell.tsx`.
 */
import type { DockTab } from '@/lib/layout/dock-tab'

/**
 * A tab descriptor: `id` selects the panel rendered by `DockShell`, `labelKey` is the i18n key of
 * the tab title. `available` gates whether the tab is offered at all.
 */
export type DockTabCapability = {
  id: Exclude<DockTab, 'none'>
  labelKey: string
  available: boolean
}

/**
 * The tabs on offer. v1 (docs/piano-fase-5-dock.md §4): artifacts always; the file tab is opened
 * dynamically by `useDockState.openFilePreview` (the state hook appends it when a preview target
 * exists), so the static registry only carries `artifacts`.
 */
export const DOCK_TAB_CAPABILITIES: DockTabCapability[] = [
  { id: 'artifacts', labelKey: 'dock.tab_artifacts', available: true },
  // Files of the project folder: gated by the chat belonging to a project (useDockState `hasProject`).
  { id: 'project', labelKey: 'dock.tab_project', available: false },
  // The file preview tab is capability-gated by an open preview target (useDockState state).
  { id: 'file', labelKey: 'dock.tab_file', available: false },
  // Agent screen: the agent browser streamed in the dock (docs/piano-browser-integrato.md, phase 2).
  { id: 'browser', labelKey: 'dock.tab_browser', available: true },
  // Plan Mode (pi extension `aion-plan`): gated by the chat having a plan (useDockState `hasPlan`).
  { id: 'plan', labelKey: 'dock.tab_plan', available: false },
  // Side threads: gated by one being selected (useDockState `hasThread`).
  { id: 'thread', labelKey: 'sideThread.tab', available: false },
]

/** i18n key of a tab title (`dock/DockShell.tsx`): not every key follows the `dock.tab_*` pattern. */
export function dockTabLabelKey(id: Exclude<DockTab, 'none'>): string {
  return DOCK_TAB_CAPABILITIES.find((c) => c.id === id)?.labelKey ?? `dock.tab_${id}`
}

/** The tab ids currently offered, in tab-bar order. */
export function getAvailableTabs(): Array<Exclude<DockTab, 'none'>> {
  return DOCK_TAB_CAPABILITIES.filter((c) => c.available).map((c) => c.id)
}
