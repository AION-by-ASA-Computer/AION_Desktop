/**
 * In-memory `profiles` port, plus the slug of the built-in agent.
 *
 * Role: stands in for the shell adapter in a plain browser and in tests; nothing survives a reload.
 * The rules (limits, built-in agent always first and not deletable, slug fixed at creation) are those of
 * `src-tauri/src/profiles.rs`, so the Agents page behaves the same in both.
 * `LOCAL_PROFILE_SLUG` is also the agent every new conversation row is created with (`memory.ts`) and the one a
 * chat falls back to when its agent was deleted (`useChatAgent`).
 */
import type { AgentProfile, AgentProfileInput, AgentPluginSelection } from '@/domain/entities'
import { AGENT_COLORS, AGENT_LIMITS, AGENT_SYMBOLS, ProfileError, type ProfilesPort } from '@/data/profiles'
import { randomUUID } from '@/lib/uuid'

/** Slug of the built-in agent (mirrors `DEFAULT_PROFILE` in Rust). */
export const LOCAL_PROFILE_SLUG = 'aion_std'

/** Id of the built-in plugin (mirrors `BUILTIN_PLUGIN` in Rust). */
const BUILTIN_PLUGIN = 'aion'

/** Selection of an agent that never chose: only the built-in plugin, with all its skills. */
const defaultPlugins = (): AgentPluginSelection => ({ [BUILTIN_PLUGIN]: { enabled: true, disabledSkills: [] } })

/** Deep copy, so a caller changing a returned selection never alters the store. */
const copyPlugins = (plugins: AgentPluginSelection): AgentPluginSelection =>
  Object.fromEntries(Object.entries(plugins).map(([id, c]) => [id, { ...c, disabledSkills: [...c.disabledSkills], ...(c.disabledServers ? { disabledServers: [...c.disabledServers] } : {}), ...(c.allowedTools ? { allowedTools: [...c.allowedTools] } : {}) }]))

/** Normalize and check the editable fields (see `ProfileInput::validated` in Rust). */
function validated(input: AgentProfileInput): Omit<AgentProfileInput, 'plugins'> & { plugins?: AgentPluginSelection } {
  // Colour and symbol come from closed lists, so a stored card never holds CSS or SVG.
  if ((input.color !== undefined && !(AGENT_COLORS as readonly string[]).includes(input.color)) || (input.symbol !== undefined && !(AGENT_SYMBOLS as readonly string[]).includes(input.symbol))) {
    throw new ProfileError('profile_invalid_look')
  }
  // The name is shown on one line everywhere, so line breaks and runs of spaces collapse.
  const name = input.name.trim().replace(/\s+/g, ' ')
  const description = input.description.trim()
  if (!name) throw new ProfileError('profile_name_required')
  const tooLong = name.length > AGENT_LIMITS.name || description.length > AGENT_LIMITS.description || input.instructions.length > AGENT_LIMITS.instructions
  if (tooLong) throw new ProfileError('profile_too_long')
  return {
    name,
    description,
    instructions: input.instructions,
    ...(input.plugins ? { plugins: structuredClone(input.plugins) } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.symbol !== undefined ? { symbol: input.symbol } : {}),
  }
}

/** Create the in-memory `profiles` port, holding only the built-in agent. */
export function createMemoryProfiles(): ProfilesPort {
  const bySlug = new Map<string, AgentProfile>([
    [LOCAL_PROFILE_SLUG, { slug: LOCAL_PROFILE_SLUG, name: 'AION', description: 'AION Desktop', instructions: '', builtin: true, updated_at: '', plugins: defaultPlugins() }],
  ])
  const find = (slug: string): AgentProfile => {
    const profile = bySlug.get(slug)
    if (!profile) throw new ProfileError('profile_not_found')
    return profile
  }
  // Returned objects are copies, so a caller changing one never alters the store.
  const store = (profile: AgentProfile): AgentProfile => {
    bySlug.set(profile.slug, profile)
    return { ...profile, plugins: copyPlugins(profile.plugins) }
  }
  const copy = (p: AgentProfile): AgentProfile => ({ ...p, plugins: copyPlugins(p.plugins) })
  return {
    async list() {
      const own = [...bySlug.values()].filter((p) => !p.builtin).sort((a, b) => a.name.localeCompare(b.name))
      return [find(LOCAL_PROFILE_SLUG), ...own].map(copy)
    },
    async get(slug) {
      return copy(find(slug))
    },
    async create(input) {
      const { plugins, ...fields } = validated(input)
      return store({ ...fields, plugins: plugins ?? defaultPlugins(), slug: `agent-${randomUUID().slice(0, 8)}`, builtin: false, updated_at: new Date().toISOString() })
    },
    async update(slug, input) {
      const current = find(slug)
      const { plugins, ...fields } = validated(input)
      // Like the shell: an input without `plugins`, `color` or `symbol` keeps the stored value
      // (the spread of `current` first, then only the fields the input carries).
      return store({ ...current, ...fields, plugins: plugins ?? current.plugins, updated_at: new Date().toISOString() })
    },
    async delete(slug) {
      if (find(slug).builtin) throw new ProfileError('profile_builtin')
      bySlug.delete(slug)
    },
  }
}
