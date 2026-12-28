/**
 * The ready examples offered by the agent editor, and the pure logic that applies them.
 *
 * Role: an example fills name, description, instructions, colour and symbol of a new agent in one click. Texts
 * live in the translations (`desktop.agents.examples.<id>.*`) so each language reads naturally; this file only
 * holds the ids, the look and the logic.
 * An example never names a capability by id: ids belong to what is installed on this computer. It carries
 * keywords instead, and only skills whose name contains one of them are switched on (see {@link applyExample}),
 * so an example never points at something that does not exist.
 * Used by: `AgentEditorDialog` (Inizio step), `AgentsPage` (first-run buttons).
 */
import type { AgentColor, AgentSymbol } from '@/data/profiles'
import type { AgentPluginSelection, AgentProfileInput, PluginInfo } from '@/domain/entities'
import type { useT } from '@/i18n/use-t'
import { setCapabilityOn } from './skill-selection'

/** Translation function, as returned by `useT`. */
type Translate = ReturnType<typeof useT>

/** One ready example: its look and the skill-name keywords that tell which installed skills suit it. */
export interface AgentExample {
  /** Key under `desktop.agents.examples` in the translations. */
  id: string
  color: AgentColor
  symbol: AgentSymbol
  /** Lowercase fragments; a skill is switched on when its name contains one of them. May be empty. */
  skillHints: readonly string[]
}

/** The six examples, in the order the Inizio step shows them (the first four are also the first-run buttons). */
export const EXAMPLES: readonly AgentExample[] = [
  { id: 'email', color: 'blue', symbol: 'mail', skillHints: ['email', 'mail'] },
  { id: 'documents', color: 'teal', symbol: 'file-text', skillHints: ['document', 'docx', 'pptx', 'file-search', 'pdf'] },
  { id: 'translate', color: 'violet', symbol: 'languages', skillHints: ['translat', 'traduc'] },
  { id: 'numbers', color: 'green', symbol: 'calculator', skillHints: ['chart', 'spreadsheet', 'xlsx', 'invoice', 'fattur'] },
  { id: 'study', color: 'ochre', symbol: 'graduation-cap', skillHints: [] },
  { id: 'ideas', color: 'orange', symbol: 'lightbulb', skillHints: [] },
]

/**
 * Skills of the installed plugins that suit `example`: those whose name contains one of its hints. A damaged
 * plugin is skipped (its skills are never used).
 */
export function matchingSkills(example: AgentExample, plugins: PluginInfo[]): { plugin: PluginInfo; skill: string }[] {
  const found: { plugin: PluginInfo; skill: string }[] = []
  for (const plugin of plugins) {
    if (plugin.error) continue
    for (const skill of plugin.skills) {
      const name = skill.name.toLowerCase()
      if (example.skillHints.some((hint) => name.includes(hint))) found.push({ plugin, skill: skill.name })
    }
  }
  return found
}

/**
 * Fields of a new agent started from `example`: translated name, description and instructions, its colour and
 * symbol, and the matching installed skills switched on (on top of the default choice). `plugins` stays
 * omitted when nothing matches, so the agent keeps the default.
 */
export function applyExample(example: AgentExample, plugins: PluginInfo[], t: Translate): AgentProfileInput {
  const base = `desktop.agents.examples.${example.id}`
  let selection: AgentPluginSelection | undefined
  for (const { plugin, skill } of matchingSkills(example, plugins)) selection = setCapabilityOn(selection, plugin, 'skill', skill, true)
  return {
    name: t(`${base}.name`),
    description: t(`${base}.description`),
    instructions: t(`${base}.instructions`),
    color: example.color,
    symbol: example.symbol,
    ...(selection ? { plugins: selection } : {}),
  }
}
