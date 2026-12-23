/**
 * In-memory `plugins` port.
 *
 * Role: stands in for the shell adapter in a plain browser and in tests; nothing survives a reload. It
 * follows the rules of `src-tauri/src/plugins/` that the UI relies on: the built-in plugin is always first and
 * cannot be removed, personal skills have unique `[a-z0-9-]` names, an import is staged until installed.
 * There is no file dialog here: `options.nextImport` is what the "dialog" will pick (null = cancelled).
 */
import { BUILTIN_PLUGIN_ID, GMAIL_PLUGIN_ID, isConnector, MICROSOFT_PLUGIN_ID, PERSONAL_PLUGIN_ID, PluginError, SKILL_LIMITS, SKILL_NAME_PATTERN, type PluginsPort } from '@/data/plugins'
import type { PluginRule } from '@/domain/permissions'
import type { ConnectorStatus, ImportPreview, MarketCatalog, MarketView, McpActionResult, PluginConfigValue, PluginInfo, SkillContent, SkillInput } from '@/domain/entities'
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

/** The built-in connectors, shaped like `pi/plugins/aion-gmail/` and `pi/plugins/aion-microsoft-365/`. */
const CONNECTORS: PluginInfo[] = [
  {
    ...BUILTIN,
    id: GMAIL_PLUGIN_ID,
    name: 'Gmail',
    description: 'Search, read, draft and send Gmail messages.',
    skills: [{ name: 'gmail', title: 'Using Gmail', description: 'Find, read, draft and send email.' }],
    mcpServers: [{ name: 'gmail', transport: 'http', target: 'https://gmailmcp.googleapis.com/mcp/v1' }],
    configFields: [
      { key: 'client_id', kind: 'string', title: 'Client ID', description: '', required: true, default: null, sensitive: false },
      { key: 'client_secret', kind: 'string', title: 'Client secret', description: '', required: true, default: null, sensitive: true },
      { key: 'scopes', kind: 'string', title: 'scopes', description: '', required: false, default: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.settings.basic', sensitive: false },
    ],
  },
  {
    ...BUILTIN,
    id: MICROSOFT_PLUGIN_ID,
    name: 'Microsoft 365',
    description: 'Read, write and send mail; read calendar, contacts, files and tasks.',
    skills: [{ name: 'microsoft-365', title: 'Using Microsoft 365', description: 'Read mail, meetings, files and tasks.' }],
    mcpServers: [{ name: 'microsoft365', transport: 'stdio', target: 'npx -y @softeria/ms-365-mcp-server --org-mode --no-delete' }],
    configFields: [
      { key: 'client_id', kind: 'string', title: 'Application (client) ID', description: '', required: true, default: null, sensitive: false },
      { key: 'tenant', kind: 'string', title: 'Directory (tenant) ID', description: '', required: true, default: null, sensitive: false },
      { key: 'client_secret', kind: 'string', title: 'Client secret', description: '', required: false, default: null, sensitive: true },
      { key: 'command', kind: 'string', title: 'command', description: '', required: false, default: 'npx -y @softeria/ms-365-mcp-server@0.207.2 --org-mode --no-delete --preset mail,calendar,contacts,files,tasks,work', sensitive: false },
      { key: 'scopes', kind: 'string', title: 'scopes', description: '', required: false, default: 'User.Read Mail.ReadWrite Mail.Send Mail.Read.Shared Calendars.Read Contacts.Read Files.Read Tasks.Read', sensitive: false },
    ],
  },
]

/** Instructions of the built-in skills in the browser demo (short stand-ins for the shipped files). */
const BUILTIN_BODIES: Record<string, string> = {
  'long-documents': '# Long documents\n\nUse this when the document is too long to read whole.\n\n1. **Measure first.** Run `wc -l -c <file>`.\n2. **Read in parts.** Use `read` with an offset and a limit.\n3. **Say what you covered.**',
  charts: '# Charts\n\nProduce the chart as a file in the chat workspace.\n\n1. **Get the data.**\n2. **Choose the form.**\n3. **Save and report.**',
  'file-search': '# Searching files\n\nNarrow down before reading.\n\n1. **Fix the scope.**\n2. **By name** with `find`.\n3. **By content** with `grep`.',
}

/**
 * Demo catalog of the browser build: a few entries shaped like the official Claude marketplace, so the
 * "Discover" section can be seen and tried without the shell. Installing one stages a small fake plugin.
 */
const DEMO_CATALOG: MarketCatalog = {
  id: 'claude-plugins-official',
  repo: 'anthropics/claude-plugins-official',
  commit: 'c9308d8f85c0dd11919e9c9620743e5246980241',
  fetchedAt: Math.floor(Date.now() / 1000),
  name: 'claude-plugins-official',
  description: 'Directory of popular Claude Code extensions',
  owner: 'Anthropic',
  renames: {},
  plugins: [
    { name: 'linear', description: 'Linear issue tracking: create, update and search issues and projects.', category: 'productivity', tags: [], source: { kind: 'github', repo: 'anthropics/claude-plugins-official', commit: 'c9308d8f85c0dd11919e9c9620743e5246980241', path: 'external_plugins/linear' } },
    { name: 'notion', description: 'Search, read and update your Notion workspace.', category: 'productivity', homepage: 'https://www.notion.so', tags: [], source: { kind: 'github', repo: 'makenotion/claude-code-notion-plugin', commit: '9847f2aa1a15f25df35ed1fb7b4557dbb60cd651', path: '' } },
    { name: 'stripe', description: 'Stripe development: payments, billing and the Stripe API, with best-practice skills.', category: 'development', tags: [], source: { kind: 'github', repo: 'stripe/ai', commit: 'deae744bc0cbf6034b4b6f22f51c690b71a4e779', path: 'providers/claude/plugin' } },
    { name: 'sentry', description: 'Find and fix production errors with Sentry issues and traces.', category: 'monitoring', author: 'Sentry', tags: [], source: { kind: 'github', repo: 'getsentry/sentry-for-claude', commit: '0000000000000000000000000000000000000001', path: '' } },
    { name: 'figma', description: 'Bring Figma designs into code: frames, components and variables.', category: 'design', author: 'Figma', tags: [], source: { kind: 'github', repo: 'figma/mcp-server-guide', commit: '0000000000000000000000000000000000000002', path: '' } },
    { name: 'xcode-tools', description: 'Build and test Apple apps with Xcode.', category: 'development', author: 'Apple', tags: [], source: { kind: 'unsupported', reason: 'command' } },
  ],
}

/** Demo stand-in of AION's own catalog, listed under "Verified by AION" (`AION_ID` in the shell's `marketplace.rs`). */
const DEMO_AION_CATALOG: MarketCatalog = {
  id: 'aion-plugins',
  repo: 'AION-by-ASA-Computer/AION_Plugins',
  commit: '0000000000000000000000000000000000000003',
  fetchedAt: Math.floor(Date.now() / 1000),
  name: 'aion-plugins',
  description: 'Plugins and MCP servers selected and configured by AION',
  owner: 'AION',
  renames: {},
  plugins: [
    { name: 'clickup', displayName: 'ClickUp', description: 'Search, create and update ClickUp tasks and docs.', version: '0.1.0', category: 'productivity', author: 'AION', tags: [], source: { kind: 'github', repo: 'AION-by-ASA-Computer/AION_Plugins', commit: '0000000000000000000000000000000000000003', path: 'plugins/clickup' } },
  ],
}

/**
 * What each demo catalog entry contains once "downloaded", so the entry page shows every compatibility case
 * without the shell: remote servers (linear, notion), skills with scripts and ignored commands (stripe), a local
 * server whose program is not installed plus a key to enter (sentry), and a server AION cannot run (figma).
 * Entries not listed here get one generated skill.
 */
const DEMO_CONTENTS: Record<string, { plugin: Partial<PluginInfo>; warnings?: string[]; bodies?: Record<string, string> }> = {
  linear: { plugin: { skills: [], mcpServers: [{ name: 'linear', transport: 'http', target: 'https://mcp.linear.app/mcp' }] } },
  notion: {
    plugin: {
      skills: [{ name: 'notion-search', title: 'Search Notion', description: 'Find pages and databases in the workspace before answering questions about the team’s notes.' }],
      mcpServers: [{ name: 'notion', transport: 'http', target: 'https://mcp.notion.com/mcp' }],
    },
  },
  stripe: {
    plugin: {
      skills: [
        { name: 'stripe-best-practices', title: 'Stripe best practices', description: 'Build payments with Stripe the recommended way: Checkout, Payment Intents, webhooks and idempotency.' },
        { name: 'stripe-webhooks', title: 'Handling webhooks', description: 'Verify, process and retry Stripe webhook events safely.' },
        { name: 'stripe-billing', title: 'Subscriptions and billing', description: 'Model plans, prices, trials and invoices with Stripe Billing.' },
      ],
      mcpServers: [{ name: 'stripe', transport: 'http', target: 'https://mcp.stripe.com' }],
      unsupported: ['commands'],
      hasScripts: true,
    },
    warnings: ['scripts'],
    bodies: {
      'stripe-best-practices':
        '# Stripe best practices\n\nUse this skill whenever the user builds or reviews a payment flow.\n\n## Choose the integration\n\nPrefer **Checkout** for one-off payments: it handles cards, wallets and 3-D Secure. Use the **Payment Element** only when the page must stay inside the app.\n\n## Payment Intents\n\n1. Create the intent on the server with the amount in the smallest currency unit.\n2. Confirm it on the client with the client secret.\n3. Never trust the amount sent by the browser.\n\n## Webhooks\n\nFulfil orders from `checkout.session.completed`, not from the redirect: the user may close the tab.\n\n```bash\nstripe listen --forward-to localhost:4242/webhook\n```\n\n## Idempotency\n\nSend an `Idempotency-Key` header on every POST that creates money movement, so a retry never charges twice.',
    },
  },
  sentry: {
    plugin: {
      skills: [{ name: 'sentry-triage', title: 'Triage Sentry issues', description: 'Read an issue, its stack trace and recent events, then propose a fix.' }],
      mcpServers: [{ name: 'sentry', transport: 'stdio', target: 'npx -y @sentry/mcp-server@latest', missing: 'npx' }],
      configFields: [{ key: 'SENTRY_ACCESS_TOKEN', kind: 'string', title: 'SENTRY_ACCESS_TOKEN', description: '', required: true, default: null, sensitive: true }],
    },
    warnings: ['mcp_local'],
  },
  figma: { plugin: { skills: [], mcpServers: [{ name: 'figma', transport: 'http', target: 'https://mcp.figma.com/sse', unsupported: 'unsupported_transport:sse' }], unsupported: ['agents'] } },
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
  // Followed marketplaces of the demo: the official one, as in a fresh install.
  let markets: MarketView[] = [{ id: DEMO_CATALOG.id, repo: DEMO_CATALOG.repo, catalog: DEMO_CATALOG, builtin: true }, { id: DEMO_AION_CATALOG.id, repo: DEMO_AION_CATALOG.repo, catalog: DEMO_AION_CATALOG, builtin: true }]
  // Configuration the user typed, per plugin. Like the shell, a sensitive value is never given back.
  const config = new Map<string, Record<string, string>>()
  /** Connectors with a (pretend) signed-in account. */
  const signedIn = new Set<string>()
  /** A plugin that is not the main built-in one: a connector or an import. */
  const pluginOf = (id: string): PluginInfo | undefined => CONNECTORS.find((p) => p.id === id) ?? imported.get(id)
  /** When each plugin asks; the demo runs no tools, so it is only shown back. */
  const rules = new Map<string, PluginRule>()
  const connectorState = (id: string): ConnectorStatus => {
    const plugin = CONNECTORS.find((p) => p.id === id)
    if (!plugin) throw new PluginError('plugin_not_found')
    const stored = config.get(id) ?? {}
    const configured = plugin.configFields.every((f) => !f.required || stored[f.key] !== undefined)
    const on = configured && signedIn.has(id)
    return { configured, signedIn: on, account: on ? 'anna.rossi@example.com' : null }
  }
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
      return structuredClone([BUILTIN, mine, ...[...CONNECTORS, ...others].map((p) => ({ ...p, permission: rules.get(p.id) ?? 'chat' }))])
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
    async linkInspect() {
      // Needs the shell (download from GitHub); the demo explains it with the usual error.
      throw new PluginError('download_failed', 'not available in the browser demo')
    },
    async marketInspect(marketplace, name) {
      const entry = markets.find((m) => m.id === marketplace)?.catalog?.plugins.find((p) => p.name === name)
      if (!entry) throw new PluginError('plugin_not_found')
      if (entry.source.kind !== 'github') throw new PluginError('source_unsupported')
      // A stand-in plugin (see DEMO_CONTENTS), recorded with its source like a real download.
      const demo = DEMO_CONTENTS[name]
      const plugin: PluginInfo = {
        id: name,
        name: entry.displayName ?? name,
        version: entry.version ?? '',
        description: entry.description,
        origin: 'import',
        kind: 'plugin',
        skills: [{ name: `${name}-guide`, title: `${name} guide`, description: entry.description }],
        mcpServers: [],
        configFields: [],
        unsupported: [],
        hasScripts: false,
        ...demo?.plugin,
        source: { marketplace, repo: entry.source.repo, commit: entry.source.commit ?? '', path: entry.source.path },
      }
      const stagingId = randomUUID()
      staged.set(stagingId, { plugin, bodies: demo?.bodies ?? {} })
      return structuredClone({ stagingId, plugin, warnings: demo?.warnings ?? [] })
    },
    async marketplaceList() {
      return structuredClone(markets)
    },
    async marketplaceRefresh() {
      return structuredClone(markets)
    },
    async marketplaceAdd() {
      throw new PluginError('download_failed', 'not available in the browser demo')
    },
    async marketplaceRemove(id) {
      // Same rule as the shell: the built-in marketplaces are always followed.
      if (markets.some((m) => m.id === id && m.builtin)) throw new PluginError('marketplace_builtin')
      markets = markets.filter((m) => m.id !== id)
    },
    async marketplaceIcons() {
      // No network in the demo: every entry keeps its lettered tile.
      return {}
    },
    async pluginIcons() {
      return {}
    },
    async setPermission(id, rule) {
      if (!pluginOf(id)) throw new PluginError('plugin_not_found')
      rules.set(id, rule)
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
      if (id === BUILTIN_PLUGIN_ID || isConnector(id) || id === PERSONAL_PLUGIN_ID) throw new PluginError('plugin_builtin')
      if (!imported.delete(id)) throw new PluginError('plugin_not_found')
      importedBodies.delete(id)
    },
    async readSkill(pluginId, name): Promise<SkillContent> {
      if (pluginId === PERSONAL_PLUGIN_ID) {
        const s = find(name)
        return { name, title: titleOf(s.body, name), description: s.description, body: s.body, source: sourceOf(name, s.description, s.body) }
      }
      const plugin = pluginId === BUILTIN_PLUGIN_ID ? BUILTIN : pluginOf(pluginId)
      if (!plugin) throw new PluginError('plugin_not_found')
      const summary = plugin.skills.find((k) => k.name === name)
      if (!summary) throw new PluginError('skill_not_found')
      const body = (pluginId === BUILTIN_PLUGIN_ID ? BUILTIN_BODIES : importedBodies.get(pluginId) ?? {})[name] ?? `# ${summary.title}\n\n${summary.description}`
      return { name, title: summary.title, description: summary.description, body, source: sourceOf(name, summary.description, body) }
    },
    async readStagedSkill(stagingId, name): Promise<SkillContent> {
      const entry = staged.get(stagingId)
      if (!entry) throw new PluginError('plugin_not_found')
      const summary = entry.plugin.skills.find((k) => k.name === name)
      if (!summary) throw new PluginError('skill_not_found')
      const body = entry.bodies[name] ?? `# ${summary.title}\n\n${summary.description}`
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
      const plugin = pluginOf(id)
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
      const plugin = pluginOf(id)
      if (!plugin) throw new PluginError('plugin_not_found')
      const stored = { ...(config.get(id) ?? {}) }
      for (const [key, value] of Object.entries(values)) {
        if (!plugin.configFields.some((f) => f.key === key)) throw new PluginError('config_unknown_field')
        if (value === null || value === '') delete stored[key]
        else stored[key] = value
      }
      config.set(id, stored)
      // As in the shell: a sign-in covers only the permissions it was given for.
      if ('scopes' in values) signedIn.delete(id)
    },
    async setLaunch(id, server, text) {
      if (id === BUILTIN_PLUGIN_ID || isConnector(id)) throw new PluginError('plugin_builtin')
      const plugin = imported.get(id)
      const found = plugin?.mcpServers.find((s) => s.name === server && !s.unsupported)
      if (!plugin || !found) throw new PluginError(plugin ? 'server_not_found' : 'plugin_not_found')
      const { original = found.target, ...rest } = found
      const typed = text?.trim()
      if (typed === '' || (typed !== undefined && found.transport === 'http' && !/^https?:\/\/\S+$/.test(typed))) throw new PluginError('launch_invalid')
      // Like the shell: the original text typed again counts as a reset.
      const next = typed === undefined || typed === original ? { ...rest, target: original } : { ...rest, target: typed, original }
      imported.set(id, { ...plugin, mcpServers: plugin.mcpServers.map((s) => (s === found ? next : s)) })
    },
    // No MCP runtime in a plain browser: a declared server "connects" with no tools, so the screens can be tried.
    async mcpAction(action, plugin, server): Promise<McpActionResult> {
      const found = pluginOf(plugin)?.mcpServers.find((s) => s.name === server)
      if (!found) throw new PluginError('server_not_found')
      return { ok: true, message: '', status: action === 'logout' ? 'needs_login' : 'connected', tools: [] }
    },
    async mcpCancel() {},
    async connectorStatus(plugin) {
      return connectorState(plugin)
    },
    // No provider to talk to: the sign-in just succeeds, after a moment so its waiting state can be seen.
    async connectorSignIn(plugin) {
      if (!connectorState(plugin).configured) throw new PluginError('connector_not_configured')
      await new Promise((resolve) => setTimeout(resolve, 800))
      signedIn.add(plugin)
      return connectorState(plugin)
    },
    async connectorCancel() {},
    async connectorSignOut(plugin) {
      signedIn.delete(plugin)
      return connectorState(plugin)
    },
  }
}
