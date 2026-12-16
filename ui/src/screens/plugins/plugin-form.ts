/**
 * Pure helpers of the Plugins screen: skill form state, limits check, usage counts and error texts.
 *
 * Role: keeps the rules testable without rendering. The limits are enforced again by the port (Rust in the
 * app); these checks only explain a problem before the user presses Save. `enableForAgents` is the one
 * function with side effects: it writes an agent's plugin choice through the `profiles` port.
 * Used by: `PluginsPage`, `SkillEditorDialog`, `ImportPluginDialog`.
 */
import { PluginError, SKILL_LIMITS, SKILL_NAME_PATTERN } from '@/data/plugins'
import type { ProfilesPort } from '@/data/profiles'
import type { AgentProfile, SkillInput } from '@/domain/entities'
import type { useT } from '@/i18n/use-t'
import { formOf } from '../agents/agent-form'
import { isPluginOn, setPluginOn } from '../agents/skill-selection'

/** Translation function, as returned by `useT`. */
type Translate = ReturnType<typeof useT>

/** Empty form of a new skill. */
export const emptySkill: SkillInput = { name: '', description: '', body: '' }

/** True when the form differs from what is stored (`null` = a new skill), i.e. closing would lose something. */
export function skillIsDirty(form: SkillInput, stored: SkillInput | null): boolean {
  const base = stored ?? emptySkill
  return form.name !== base.name || form.description !== base.description || form.body !== base.body
}

/** Why the name cannot be used, or null when it is fine (an empty name is "not yet", not an error to show). */
export function skillNameProblem(name: string): 'invalid' | null {
  if (name === '') return null
  return name.length > SKILL_LIMITS.name || !SKILL_NAME_PATTERN.test(name) ? 'invalid' : null
}

/** True when the skill can be saved: valid name, a description and every field within its limit. */
export function skillCanSave(form: SkillInput): boolean {
  return (
    form.name !== '' &&
    skillNameProblem(form.name) === null &&
    form.description.trim() !== '' &&
    form.description.length <= SKILL_LIMITS.description &&
    form.body.length <= SKILL_LIMITS.body
  )
}

/** Number of agents that use plugin `id` (what the uninstall dialog warns about). */
export function agentsUsing(id: string, agents: AgentProfile[]): number {
  return agents.filter((a) => isPluginOn(a.plugins, id)).length
}

/**
 * Switch plugin `id` on for the agents with these slugs, keeping everything else they chose.
 *
 * Needed because activation is per agent only: a new personal skill does nothing until an agent uses it.
 * Agents that already use the plugin are not written again.
 */
export async function enableForAgents(profiles: ProfilesPort, agents: AgentProfile[], slugs: string[], id: string): Promise<void> {
  for (const agent of agents) {
    if (!slugs.includes(agent.slug) || isPluginOn(agent.plugins, id)) continue
    await profiles.update(agent.slug, { ...formOf(agent), plugins: setPluginOn(agent.plugins, id, true) })
  }
}

/** Text shown for a failed operation: a precise message for known codes, the raw error otherwise. */
export function pluginErrorText(err: unknown, t: Translate): string {
  if (err instanceof PluginError) {
    switch (err.code) {
      case 'skill_name_invalid':
        return t('desktop.plugins.errorNameInvalid')
      case 'skill_description_required':
        return t('desktop.plugins.errorDescriptionRequired')
      case 'skill_too_long':
        return t('desktop.plugins.errorTooLong')
      case 'skill_exists':
        return t('desktop.plugins.errorExists')
      case 'skill_not_found':
      case 'plugin_not_found':
        return t('desktop.plugins.errorNotFound')
      case 'plugin_builtin':
        return t('desktop.plugins.errorBuiltin')
      case 'plugin_invalid':
        return t('desktop.plugins.errorInvalid')
    }
  }
  return t('myProfilesPage.error_generic', { error: err instanceof Error ? err.message : String(err) })
}
