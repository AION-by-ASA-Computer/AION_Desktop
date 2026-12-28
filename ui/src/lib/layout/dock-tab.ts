/**
 * The right dock tabs the desktop shell supports.
 *
 * Role: single source of truth for the dock tab identifier (desktop copy of the vendor
 * `lib/dock-tab.ts`, see docs/ui-port-manifest.md). Reduced for the desktop per
 * docs/piano-fase-5-dock.md §3 (trivial): `web`/`pdf`/`subagent`/`memory`/`queryMemory`/
 * `research`/`taskMonitor` are out of v1 (pi has no events for them, or the feature is
 * desktop-infeasible — see docs/ui-dock-feasibility.md). `file` is the chat-files preview tab; `plan` is the Plan Mode tab (desktop-specific `PlanDockPanel`, fed by the
 * `aion-plan` pi extension, offered only while the chat has a plan);
 * `project` lists the project folder (`ProjectFilesPanel`, offered only in project chats);
 * `thread` shows a side thread of the chat (`SideThreadPanel`, offered while one is selected);
 * `browser` is the agent screen (docs/piano-browser-integrato.md, phase 2)
 * (docs/piano-fase-5-dock.md: the desktop `pdf` tab, generalized to any previewable file).
 * Used by: `shell/ShellProvider`, `shell/shell-context`, `dock/*`, `ChatHeader`.
 */

/** The tab shown in the shell dock, or `none` while the dock is closed. */
export type DockTab = "none" | "artifacts" | "project" | "file" | "browser" | "plan" | "thread"

/** Tab ids with no state to persist (the "closed" sentinel). */
const NON_TAB_IDS = new Set<string>(["none"])

/** Narrow a persisted/queried id to a real dock tab. */
export function isDockTabId(value: unknown): value is Exclude<DockTab, "none"> {
  return typeof value === "string" && !NON_TAB_IDS.has(value) && (["artifacts", "project", "file", "browser", "plan", "thread"] as string[]).includes(value)
}
