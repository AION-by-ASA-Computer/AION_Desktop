/**
 * Pure helpers over an agent's plugin selection (`AgentProfileInput.plugins`).
 *
 * Role: the Skills tab of the agent editor reads and edits the selection only through these functions,
 * so the defaults are spelled once and tested without rendering. The defaults mirror the shell: an agent
 * that never chose (no `plugins`) uses the built-in `aion` plugin and nothing else; a plugin the agent
 * does not mention is off; a skill is on unless it is listed in `disabledSkills`.
 * Used by: `SkillPicker`, `AgentEditorDialog`, the import dialog (default agent choice).
 */
import { BUILTIN_PLUGIN_ID, PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentPluginSelection, PluginInfo } from '@/domain/entities'

/** The choice of an agent that never made one. */
export const DEFAULT_PLUGIN_SELECTION: AgentPluginSelection = { [BUILTIN_PLUGIN_ID]: { enabled: true, disabledSkills: [] } }

/** True when the agent uses plugin `id`. */
export function isPluginOn(selection: AgentPluginSelection | undefined, id: string): boolean {
  return (selection ?? DEFAULT_PLUGIN_SELECTION)[id]?.enabled === true
}

/** True when skill `skill` of plugin `id` is on: the plugin is on and the skill is not disabled. */
export function isSkillOn(selection: AgentPluginSelection | undefined, id: string, skill: string): boolean {
  const choice = (selection ?? DEFAULT_PLUGIN_SELECTION)[id]
  return choice?.enabled === true && !choice.disabledSkills.includes(skill)
}

/** Selection with plugin `id` switched on or off; its disabled skills are kept for when it comes back on. */
export function setPluginOn(selection: AgentPluginSelection | undefined, id: string, on: boolean): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  return { ...base, [id]: { disabledSkills: base[id]?.disabledSkills ?? [], enabled: on } }
}

/**
 * Selection with one skill switched on or off. Switching a skill on in a plugin that is off turns the plugin
 * on too: the user asked for that skill, and a switch that does nothing would be confusing.
 */
export function setSkillOn(selection: AgentPluginSelection | undefined, id: string, skill: string, on: boolean): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  const current = base[id] ?? { enabled: false, disabledSkills: [] }
  const rest = current.disabledSkills.filter((s) => s !== skill)
  return { ...base, [id]: { enabled: on ? true : current.enabled, disabledSkills: on ? rest : [...rest, skill] } }
}

/** Plugins that have something to pick: a damaged one is shown (locked), an empty personal one is not. */
export function pickablePlugins(plugins: PluginInfo[]): PluginInfo[] {
  return plugins.filter((p) => p.error || p.skills.length > 0 || p.id !== PERSONAL_PLUGIN_ID)
}
