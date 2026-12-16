/**
 * In-memory `plugins` port.
 *
 * Role: stands in for the shell adapter in a plain browser and in tests; nothing survives a reload. It
 * follows the rules of `src-tauri/src/plugins/` that the UI relies on: the built-in plugin is always first and
 * cannot be removed, personal skills have unique `[a-z0-9-]` names, an import is staged until installed.
 * There is no file dialog here: `options.nextImport` is what the "dialog" will pick (null = cancelled).
 */
import { BUILTIN_PLUGIN_ID, PERSONAL_PLUGIN_ID, PluginError, SKILL_LIMITS, SKILL_NAME_PATTERN, type PluginsPort } from '@/data/plugins'
import type { ImportPreview, PluginInfo, SkillInput } from '@/domain/entities'
import { randomUUID } from '@/lib/uuid'

/** Options of {@link createMemoryPlugins}. */
export interface MemoryPluginsOptions {
  /** What the next `importInspect` finds (tests set it); null or omitted means the user cancelled the dialog. */
  nextImport?: { plugin: PluginInfo; warnings?: string[] } | null
}

/** Skills of the built-in plugin, as the app ships them (names only matter for the UI). */
const BUILTIN: PluginInfo = {
  id: BUILTIN_PLUGIN_ID,
  name: 'AION',
  version: '1.0.0',
  description: 'Skills included with AION Desktop.',
  origin: 'builtin',
  skills: [
    { name: 'long-documents', description: 'Read and write long documents in steps.' },
    { name: 'charts', description: 'Draw charts from data files.' },
    { name: 'file-search', description: 'Find things in the files of a folder.' },
  ],
  mcpServers: [],
  unsupported: [],
}

/** Normalize and check a skill (see the rules in the Agent Skills standard). */
function validated(input: SkillInput): SkillInput {
  const name = input.name.trim()
  const description = input.description.trim()
  if (!name.length || name.length > SKILL_LIMITS.name || !SKILL_NAME_PATTERN.test(name)) throw new PluginError('skill_name_invalid')
  if (!description) throw new PluginError('skill_description_required')
  if (description.length > SKILL_LIMITS.description || input.body.length > SKILL_LIMITS.body) throw new PluginError('skill_too_long')
  return { name, description, body: input.body }
}

/** Create the in-memory `plugins` port, holding only the built-in plugin. */
export function createMemoryPlugins(options: MemoryPluginsOptions = {}): PluginsPort {
  const personal = new Map<string, SkillInput>()
  const imported = new Map<string, PluginInfo>()
  const staged = new Map<string, PluginInfo>()
  const find = (name: string): SkillInput => {
    const skill = personal.get(name)
    if (!skill) throw new PluginError('skill_not_found')
    return skill
  }
  return {
    async list() {
      const mine: PluginInfo = {
        id: PERSONAL_PLUGIN_ID,
        name: PERSONAL_PLUGIN_ID,
        version: '',
        description: '',
        origin: 'personal',
        skills: [...personal.values()].map(({ name, description }) => ({ name, description })).sort((a, b) => a.name.localeCompare(b.name)),
        mcpServers: [],
        unsupported: [],
      }
      const others = [...imported.values()].sort((a, b) => a.name.localeCompare(b.name))
      return structuredClone([BUILTIN, mine, ...others])
    },
    async importInspect() {
      const next = options.nextImport
      if (!next) return null
      const stagingId = randomUUID()
      staged.set(stagingId, next.plugin)
      const preview: ImportPreview = { stagingId, plugin: next.plugin, warnings: next.warnings ?? [] }
      return structuredClone(preview)
    },
    async importInstall(stagingId) {
      const plugin = staged.get(stagingId)
      if (!plugin) throw new PluginError('plugin_not_found')
      staged.delete(stagingId)
      imported.set(plugin.id, { ...plugin, origin: 'import' })
    },
    async importDiscard(stagingId) {
      staged.delete(stagingId)
    },
    async uninstall(id) {
      if (id === BUILTIN_PLUGIN_ID || id === PERSONAL_PLUGIN_ID) throw new PluginError('plugin_builtin')
      if (!imported.delete(id)) throw new PluginError('plugin_not_found')
    },
    async getSkill(name) {
      return { ...find(name) }
    },
    async createSkill(input) {
      const skill = validated(input)
      if (personal.has(skill.name)) throw new PluginError('skill_exists')
      personal.set(skill.name, skill)
    },
    async updateSkill(name, input) {
      find(name)
      // The name is the folder on disk: an update never renames.
      personal.set(name, { ...validated({ ...input, name }), name })
    },
    async deleteSkill(name) {
      find(name)
      personal.delete(name)
    },
  }
}
