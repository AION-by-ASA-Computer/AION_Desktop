/**
 * Pure helpers over an agent's plugin selection (`AgentProfileInput.plugins`).
 *
 * Role: the Skills tab of the agent editor reads and edits the selection only through these functions,
 * so the defaults are spelled once and tested without rendering. The defaults mirror the shell: an agent
 * that never chose (no `plugins`) uses the built-in `aion` plugin and nothing else; a plugin the agent
 * does not mention is off; a skill or an MCP server is on unless it is listed in `disabledSkills` /
 * `disabledServers`. Every setter keeps the fields it does not touch (`disabledServers`, `allowedTools`),
 * otherwise a switch would silently forget the tools the user allowed for good.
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
  const current = base[id] ?? { enabled: false, disabledSkills: [] }
  return { ...base, [id]: { ...current, enabled: on } }
}

/**
 * Selection with one skill switched on or off. Switching a skill on in a plugin that is off turns the plugin
 * on too: the user asked for that skill, and a switch that does nothing would be confusing.
 */
export function setSkillOn(selection: AgentPluginSelection | undefined, id: string, skill: string, on: boolean): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  const current = base[id] ?? { enabled: false, disabledSkills: [] }
  const rest = current.disabledSkills.filter((s) => s !== skill)
  return { ...base, [id]: { ...current, enabled: on ? true : current.enabled, disabledSkills: on ? rest : [...rest, skill] } }
}

/** True when MCP server `server` of plugin `id` is on: the plugin is on and the server is not disabled. */
export function isServerOn(selection: AgentPluginSelection | undefined, id: string, server: string): boolean {
  const choice = (selection ?? DEFAULT_PLUGIN_SELECTION)[id]
  return choice?.enabled === true && !(choice.disabledServers ?? []).includes(server)
}

/**
 * Selection with one MCP server switched on or off. Like skills, switching a server on in a plugin that is
 * off turns the plugin on. An empty `disabledServers` is left out, so the agent card stays as it was.
 */
export function setServerOn(selection: AgentPluginSelection | undefined, id: string, server: string, on: boolean): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  const current = base[id] ?? { enabled: false, disabledSkills: [] }
  const rest = (current.disabledServers ?? []).filter((s) => s !== server)
  const { disabledServers: _old, ...others } = current
  const disabledServers = on ? rest : [...rest, server]
  return { ...base, [id]: { ...others, enabled: on ? true : current.enabled, ...(disabledServers.length > 0 ? { disabledServers } : {}) } }
}

/** Tools of plugin `id` the agent may call without asking (`<server>/<tool>`). */
export function allowedToolsOf(selection: AgentPluginSelection | undefined, id: string): string[] {
  return (selection ?? DEFAULT_PLUGIN_SELECTION)[id]?.allowedTools ?? []
}

/** Selection where "always allow" for `tool` (`<server>/<tool>`) is withdrawn: the app will ask again next time. */
export function revokeTool(selection: AgentPluginSelection | undefined, id: string, tool: string): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  const current = base[id]
  if (!current) return base
  const { allowedTools: _old, ...others } = current
  const left = (current.allowedTools ?? []).filter((t) => t !== tool)
  return { ...base, [id]: { ...others, ...(left.length > 0 ? { allowedTools: left } : {}) } }
}

/** Plugins that have something to pick: a damaged one is shown (locked), an empty personal one is not. */
export function pickablePlugins(plugins: PluginInfo[]): PluginInfo[] {
  return plugins.filter((p) => p.error || p.skills.length > 0 || p.mcpServers.length > 0 || p.id !== PERSONAL_PLUGIN_ID)
}

/** One thing an agent can use, as the capability picker lists it: a skill or an MCP server of a plugin. */
export type CapabilityKind = 'skill' | 'server'

/** True when capability `name` of `kind` in plugin `id` is on. */
export function isCapabilityOn(selection: AgentPluginSelection | undefined, id: string, kind: CapabilityKind, name: string): boolean {
  return kind === 'skill' ? isSkillOn(selection, id, name) : isServerOn(selection, id, name)
}

/**
 * Selection with one capability switched on or off, as a tile of the picker does it.
 *
 * Unlike {@link setSkillOn}, switching a capability on in a plugin that is off does not bring the rest of the
 * plugin along: the plugin is turned on and every other skill and supported server of it is listed as
 * disabled, so the tile the user touched is the only one that lights up. Switching off is the plain setter.
 */
export function setCapabilityOn(selection: AgentPluginSelection | undefined, plugin: PluginInfo, kind: CapabilityKind, name: string, on: boolean): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  if (!on) return kind === 'skill' ? setSkillOn(base, plugin.id, name, false) : setServerOn(base, plugin.id, name, false)
  if (isPluginOn(base, plugin.id)) return kind === 'skill' ? setSkillOn(base, plugin.id, name, true) : setServerOn(base, plugin.id, name, true)
  // Plugin off: start from "everything disabled", then switch the touched capability on.
  const current = base[plugin.id] ?? { enabled: false, disabledSkills: [] }
  const disabledServers = plugin.mcpServers.filter((s) => !s.unsupported).map((s) => s.name)
  const closed: AgentPluginSelection = {
    ...base,
    [plugin.id]: { ...current, enabled: true, disabledSkills: plugin.skills.map((s) => s.name), ...(disabledServers.length > 0 ? { disabledServers } : {}) },
  }
  return kind === 'skill' ? setSkillOn(closed, plugin.id, name, true) : setServerOn(closed, plugin.id, name, true)
}

/** Selection with every skill and supported server of `plugin` on (`true`) or the whole plugin off (`false`). */
export function setAllCapabilities(selection: AgentPluginSelection | undefined, plugin: PluginInfo, on: boolean): AgentPluginSelection {
  const base = selection ?? DEFAULT_PLUGIN_SELECTION
  if (!on) return setPluginOn(base, plugin.id, false)
  const current = base[plugin.id] ?? { enabled: false, disabledSkills: [] }
  const { disabledServers: _servers, ...others } = current
  return { ...base, [plugin.id]: { ...others, enabled: true, disabledSkills: [] } }
}

/** Number of capabilities of `plugin` that are on, and how many it offers (unsupported servers are not offered). */
export function capabilityCount(selection: AgentPluginSelection | undefined, plugin: PluginInfo): { on: number; total: number } {
  const servers = plugin.mcpServers.filter((s) => !s.unsupported)
  const on = plugin.skills.filter((s) => isSkillOn(selection, plugin.id, s.name)).length + servers.filter((s) => isServerOn(selection, plugin.id, s.name)).length
  return { on, total: plugin.skills.length + servers.length }
}

/**
 * How many capabilities the agent uses in all, for the "N capabilities on" line of the editor poster.
 * Damaged plugins do not count: their skills are never used.
 */
export function activeCapabilityTotal(selection: AgentPluginSelection | undefined, plugins: PluginInfo[]): number {
  return plugins.filter((p) => !p.error).reduce((sum, p) => sum + capabilityCount(selection, p).on, 0)
}
