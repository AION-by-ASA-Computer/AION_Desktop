/**
 * In-memory `plugins` port.
 *
 * Role: stands in for the shell adapter in a plain browser and in tests; nothing survives a reload. It
 * follows the rules of `src-tauri/src/plugins/` that the UI relies on: the built-in plugin is always first and
 * cannot be removed, personal skills have unique `[a-z0-9-]` names, an import is staged until installed.
 * There is no file dialog here: `options.nextImport` is what the "dialog" will pick (null = cancelled).
 */
import { BUILTIN_PLUGIN_ID, PERSONAL_PLUGIN_ID, PluginError, SKILL_LIMITS, SKILL_NAME_PATTERN, type PluginsPort } from '@/data/plugins'
import type { ImportPreview, McpActionResult, PluginConfigValue, PluginInfo, SkillContent, SkillInput } from '@/domain/entities'
import { randomUUID } from '@/lib/uuid'

/** Options of {@link createMemoryPlugins}. */
export interface MemoryPluginsOptions {
  /** What the next `importInspect` finds (tests set it); null or omitted means the user cancelled the dialog. */
  nextImport?: { plugin: PluginInfo; warnings?: string[]; /** Instructions per skill name; a skill without one gets a short generated text. */ bodies?: Record<string, string> } | null
}

/** Skills of the built-in plugin, as the app ships them (names only matter for the UI). */
const BUILTIN: PluginInfo = {
  id: BUILTIN_PLUGIN_ID,
  name: 'AION',
  version: '1.0.0',
  description: 'Skills included with AION Desktop.',
  origin: 'builtin',
  kind: 'plugin',
  skills: [
    { name: 'long-documents', title: 'Long documents', description: 'Read and write long documents in steps.' },
    { name: 'charts', title: 'Charts', description: 'Draw charts from data files.' },
    { name: 'file-search', title: 'Searching files', description: 'Find things in the files of a folder.' },
  ],
  mcpServers: [],
  configFields: [],
  unsupported: [],
  hasScripts: false,
}

/** Instructions of the built-in skills in the browser demo (short stand-ins for the shipped files). */
const BUILTIN_BODIES: Record<string, string> = {
  'long-documents': '# Long documents\n\nUse this when the document is too long to read whole.\n\n1. **Measure first.** Run `wc -l -c <file>`.\n2. **Read in parts.** Use `read` with an offset and a limit.\n3. **Say what you covered.**',
  charts: '# Charts\n\nProduce the chart as a file in the chat workspace.\n\n1. **Get the data.**\n2. **Choose the form.**\n3. **Save and report.**',
  'file-search': '# Searching files\n\nNarrow down before reading.\n\n1. **Fix the scope.**\n2. **By name** with `find`.\n3. **By content** with `grep`.',
}

/** First `# heading` of a body, the way the shell derives a skill title. */
const titleOf = (body: string, fallback: string): string => /^# (.+)$/m.exec(body)?.[1]?.trim() || fallback

/** The `SKILL.md` text for a skill: frontmatter, blank line, body. */
const sourceOf = (name: string, description: string, body: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`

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
  const staged = new Map<string, { plugin: PluginInfo; bodies: Record<string, string> }>()
  const importedBodies = new Map<string, Record<string, string>>()
  // Configuration the user typed, per plugin. Like the shell, a sensitive value is never given back.
  const config = new Map<string, Record<string, string>>()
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
        kind: 'skills',
        skills: [...personal.values()]
          .map(({ name, description, body }) => ({ name, description, title: titleOf(body, name) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        mcpServers: [],
        configFields: [],
        unsupported: [],
        hasScripts: false,
      }
      const others = [...imported.values()].sort((a, b) => a.name.localeCompare(b.name))
      return structuredClone([BUILTIN, mine, ...others])
    },
    async importInspect() {
      const next = options.nextImport
      if (!next) return null
      const stagingId = randomUUID()
      staged.set(stagingId, { plugin: next.plugin, bodies: next.bodies ?? {} })
      const preview: ImportPreview = { stagingId, plugin: next.plugin, warnings: next.warnings ?? [] }
      return structuredClone(preview)
    },
    async importMcp() {
      // The in-memory adapter has no shell to stage a folder; only the real app supports this.
      throw new Error('importMcp is not available in the in-memory adapter')
    },
    async importInstall(stagingId) {
      const entry = staged.get(stagingId)
      if (!entry) throw new PluginError('plugin_not_found')
      staged.delete(stagingId)
      imported.set(entry.plugin.id, { ...entry.plugin, origin: 'import' })
      importedBodies.set(entry.plugin.id, entry.bodies)
    },
    async importDiscard(stagingId) {
      staged.delete(stagingId)
    },
    async uninstall(id) {
      if (id === BUILTIN_PLUGIN_ID || id === PERSONAL_PLUGIN_ID) throw new PluginError('plugin_builtin')
      if (!imported.delete(id)) throw new PluginError('plugin_not_found')
      importedBodies.delete(id)
    },
    async readSkill(pluginId, name): Promise<SkillContent> {
      if (pluginId === PERSONAL_PLUGIN_ID) {
        const s = find(name)
        return { name, title: titleOf(s.body, name), description: s.description, body: s.body, source: sourceOf(name, s.description, s.body) }
      }
      const plugin = pluginId === BUILTIN_PLUGIN_ID ? BUILTIN : imported.get(pluginId)
      if (!plugin) throw new PluginError('plugin_not_found')
      const summary = plugin.skills.find((k) => k.name === name)
      if (!summary) throw new PluginError('skill_not_found')
      const body = (pluginId === BUILTIN_PLUGIN_ID ? BUILTIN_BODIES : importedBodies.get(pluginId) ?? {})[name] ?? `# ${summary.title}\n\n${summary.description}`
      return { name, title: summary.title, description: summary.description, body, source: sourceOf(name, summary.description, body) }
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
    async configGet(id) {
      const plugin = imported.get(id)
      if (!plugin) throw new PluginError('plugin_not_found')
      const stored = config.get(id) ?? {}
      const view: Record<string, PluginConfigValue> = {}
      for (const f of plugin.configFields) {
        const has = stored[f.key] !== undefined
        view[f.key] = { value: has && !f.sensitive ? stored[f.key] : null, set: has }
      }
      return view
    },
    async configSet(id, values) {
      const plugin = imported.get(id)
      if (!plugin) throw new PluginError('plugin_not_found')
      const stored = { ...(config.get(id) ?? {}) }
      for (const [key, value] of Object.entries(values)) {
        if (!plugin.configFields.some((f) => f.key === key)) throw new PluginError('config_unknown_field')
        if (value === null || value === '') delete stored[key]
        else stored[key] = value
      }
      config.set(id, stored)
    },
    // No MCP runtime in a plain browser: a declared server "connects" with no tools, so the screens can be tried.
    async mcpAction(action, plugin, server): Promise<McpActionResult> {
      const found = imported.get(plugin)?.mcpServers.find((s) => s.name === server)
      if (!found) throw new PluginError('server_not_found')
      return { ok: true, message: '', status: action === 'logout' ? 'needs_login' : 'connected', tools: [] }
    },
    async mcpCancel() {},
  }
}
