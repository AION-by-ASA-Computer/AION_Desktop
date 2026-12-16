/**
 * Pure helpers of the Agents screen: form state, limits check, copy name and error texts.
 *
 * Role: keeps the rules testable without rendering. The limits are enforced again by the port (Rust in the
 * app), so these checks only exist to explain a problem before the user presses Save.
 * Used by: `AgentsPage`, `AgentEditorDialog`.
 */
import { AGENT_LIMITS, ProfileError } from '@/data/profiles'
import type { AgentProfile, AgentProfileInput } from '@/domain/entities'
import type { useT } from '@/i18n/use-t'

/** Translation function, as returned by `useT`. */
type Translate = ReturnType<typeof useT>

/** Editor fields of `agent`, or empty ones for a new agent (`null`). */
export function formOf(agent: AgentProfile | null): AgentProfileInput {
  return { name: agent?.name ?? '', description: agent?.description ?? '', instructions: agent?.instructions ?? '' }
}

/** True when the form differs from what is stored, i.e. closing the editor would lose something. */
export function isDirty(form: AgentProfileInput, agent: AgentProfile | null): boolean {
  const stored = formOf(agent)
  return form.name !== stored.name || form.description !== stored.description || form.instructions !== stored.instructions
}

/** True when the form can be saved: it has a name and the prompt fits (name/description are capped by their inputs). */
export function canSave(form: AgentProfileInput): boolean {
  return form.name.trim() !== '' && form.instructions.length <= AGENT_LIMITS.instructions
}

/**
 * Fields of a copy of `agent`.
 *
 * The original name is shortened when needed, so that the translated suffix ("(copy)") always fits in the
 * name limit and duplicating never fails because of a long name.
 */
export function copyOf(agent: AgentProfile, t: Translate): AgentProfileInput {
  const suffixLength = t('myProfilesPage.copy_name', { name: '' }).length
  const base = agent.name.slice(0, AGENT_LIMITS.name - suffixLength).trimEnd()
  return { ...formOf(agent), name: t('myProfilesPage.copy_name', { name: base }) }
}

/** Text shown for a failed operation: a precise message for known codes, the raw error otherwise. */
export function agentErrorText(err: unknown, t: Translate): string {
  if (err instanceof ProfileError) {
    switch (err.code) {
      case 'profile_name_required':
        return t('desktop.agents.errorNameRequired')
      case 'profile_too_long':
        return t('desktop.agents.errorTooLong')
      case 'profile_not_found':
        return t('myProfilesPage.error_profile_not_found')
      case 'profile_builtin':
        return t('desktop.agents.errorBuiltin')
    }
  }
  return t('myProfilesPage.error_generic', { error: err instanceof Error ? err.message : String(err) })
}
