/**
 * Small UI types shared by the chat components that the web app declared inside big layout files.
 *
 * Role: in the web chat-ui `AgentMode` lives in `ChatHeader`, `UsedTool` in `CapabilitiesChip` and
 * `SkillStatus` in `ChatWorkspace`. Those files are not part of the desktop chat, so the three
 * shapes are declared here and the ported components import them from this module.
 * Used by: `AgentModeSelectChip`, `ContextBudgetBar`, the composer and the chat view.
 */

/**
 * Agent modes of the web composer. The desktop offers `normal` and `plan` (Plan Mode, run by the
 * `aion-plan` pi extension); the other values are kept only so the ported types still compile.
 */
export type AgentMode = 'normal' | 'plan' | 'ask' | 'debug' | 'deep_research'

/** A tool used during the conversation, aggregated for the context-budget details panel. */
export type UsedTool = {
  name: string
  callCount: number
  hasError: boolean
}

/** Load state of a skill shown in the context-budget details panel. */
export type SkillStatus = {
  name: string
  /** loaded = the skill was injected, failed = requested but unavailable, pending = never requested. */
  loadState: 'loaded' | 'failed' | 'pending'
}
