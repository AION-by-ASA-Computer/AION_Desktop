/**
 * Pure helpers of the Agents screen: form state, limits check, step order, copy name and error texts.
 *
 * Role: keeps the rules testable without rendering. The limits are enforced again by the port (Rust in the
 * app), so these checks only exist to explain a problem before the user presses Save.
 * Used by: `AgentsPage`, `AgentEditorDialog`, the plugins screen (`plugin-form.ts` uses {@link formOf}).
 */
import { AGENT_LIMITS, ProfileError } from '@/data/profiles'
import type { AgentProfile, AgentProfileInput } from '@/domain/entities'
import type { useT } from '@/i18n/use-t'
import { lookOf, NEW_AGENT_LOOK } from './agent-look'

/** Translation function, as returned by `useT`. */
type Translate = ReturnType<typeof useT>

/**
 * Editor fields of `agent`, or the fields of a blank new agent (`null`: empty texts, the default look).
 * For an existing agent, `plugins`, `color` and `symbol` are left out when it never chose them, so saving it
 * does not turn the defaults into an explicit choice (an omitted field means "keep what is stored").
 */
export function formOf(agent: AgentProfile | null): AgentProfileInput {
  const form: AgentProfileInput = { name: agent?.name ?? '', description: agent?.description ?? '', instructions: agent?.instructions ?? '' }
  if (!agent) return { ...form, ...NEW_AGENT_LOOK }
  if (agent.plugins) form.plugins = structuredClone(agent.plugins)
  if (agent.color !== undefined) form.color = agent.color
  if (agent.symbol !== undefined) form.symbol = agent.symbol
  return form
}

/** True when the form differs from what is stored, i.e. closing the editor would lose something. */
export function isDirty(form: AgentProfileInput, agent: AgentProfile | null): boolean {
  const stored = formOf(agent)
  return (
    form.name !== stored.name ||
    form.description !== stored.description ||
    form.instructions !== stored.instructions ||
    form.color !== stored.color ||
    form.symbol !== stored.symbol ||
    // Order of keys and of disabled skills carries no meaning, so compare the normalized selection.
    selectionKey(form.plugins) !== selectionKey(stored.plugins)
  )
}

/** Stable text of a plugin selection, for comparing two of them. */
function selectionKey(plugins: AgentProfileInput['plugins']): string {
  if (!plugins) return ''
  return JSON.stringify(
    Object.keys(plugins)
      .sort()
      .map((id) => [id, plugins[id].enabled, [...plugins[id].disabledSkills].sort(), [...(plugins[id].disabledServers ?? [])].sort(), [...(plugins[id].allowedTools ?? [])].sort()]),
  )
}

/** True when the instructions fit the limit; the editor jumps to the Comportamento step when they do not. */
export const instructionsFit = (form: AgentProfileInput): boolean => form.instructions.length <= AGENT_LIMITS.instructions

/** True when the form can be saved: it has a name and the prompt fits (name/description are capped by their inputs). */
export function canSave(form: AgentProfileInput): boolean {
  return form.name.trim() !== '' && instructionsFit(form)
}

/** Steps of the editor: the creation flow starts with the examples; editing is free tabs without them. */
export type EditorStep = 'start' | 'look' | 'behavior' | 'abilities'

/** Steps in order for a new agent (`creating`) or an existing one. */
export const stepsFor = (creating: boolean): EditorStep[] => (creating ? ['start', 'look', 'behavior', 'abilities'] : ['look', 'behavior', 'abilities'])

/**
 * Step to show after a failed save: the first one that holds the problem (empty name → look, instructions over
 * the limit → behavior), or `null` when the form has no problem the editor can point to.
 */
export function stepWithProblem(form: AgentProfileInput): EditorStep | null {
  if (form.name.trim() === '') return 'look'
  if (!instructionsFit(form)) return 'behavior'
  return null
}

/** Share of the instructions limit at which the character counter appears (0.8 = 80%). */
export const COUNTER_FROM = 0.8

/** True when the character counter should be visible: from 80% of the limit onwards. */
export const showCounter = (length: number): boolean => length >= AGENT_LIMITS.instructions * COUNTER_FROM

/**
 * Fields of a copy of `agent`.
 *
 * The original name is shortened when needed, so that the translated suffix ("(copy)") always fits in the
 * name limit and duplicating never fails because of a long name. The copy gets the look the original is drawn
 * with (even if it never chose one), so the two stay recognisably related.
 */
export function copyOf(agent: AgentProfile, t: Translate): AgentProfileInput {
  const suffixLength = t('myProfilesPage.copy_name', { name: '' }).length
  const base = agent.name.slice(0, AGENT_LIMITS.name - suffixLength).trimEnd()
  const look = lookOf(agent)
  return { ...formOf(agent), name: t('myProfilesPage.copy_name', { name: base }), color: look.color, symbol: look.symbol }
}

/**
 * Text with the differences a keyboard cannot control removed: accents stored as one or two code points, the kind
 * of space, and quotes or dashes that macOS "smart punctuation" (or the program a name was pasted from) replaces.
 */
const typeable = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/\s/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014|\u2013|--/g, '-')

/**
 * True when `typed` is the agent's name, as asked before deleting it. Upper/lower case and every space count; only
 * the look-alike characters of {@link typeable} are treated as equal, otherwise an agent called "L’avvocato" could
 * not be deleted from a keyboard that only has the straight apostrophe.
 */
export const nameMatches = (typed: string, name: string): boolean => typeable(typed) === typeable(name)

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
      case 'profile_invalid_look':
        return t('desktop.agents.errorLook')
    }
  }
  return t('myProfilesPage.error_generic', { error: err instanceof Error ? err.message : String(err) })
}
