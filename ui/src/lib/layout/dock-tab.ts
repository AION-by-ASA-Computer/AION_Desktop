/**
 * Ported from AION_Agents chat-ui (`lib/layout/dock-tab.ts`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied as is. Role: names of the right-dock tabs; the shell stores the open tab, the panels arrive in Phase 5.
 */
/** Right-hand dock panel tabs in ChatWorkspace. */
export type DockTab =
  | "none"
  | "plan"
  | "artifacts"
  // | "agentdb"
  | "khub_file"
  | "memory"
  | "query_memory"
  | "navigation_memory"
  | "prompt_debug"
  | "research"
  /** Side thread (child conversation opened from a highlighted passage). */
  | "thread"
  /** Read-only transcript of a sub-agent run (opened from its SubagentCard). */
  | "subagent";
