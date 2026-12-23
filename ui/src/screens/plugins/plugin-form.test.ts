/** Tests of the Plugins screen helpers and of the in-memory `plugins` port they work with. */
import { describe, expect, it } from 'vitest'
import { createMemoryPlugins } from '@/data/adapters/store/plugins'
import { createMemoryProfiles } from '@/data/adapters/store/profiles'
import { PluginError, SKILL_LIMITS } from '@/data/plugins'
import type { PluginConfigField, PluginInfo } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { agentUses, assignSkill, configUpdate, emptySkill, importWarningText, missingRequired, pluginErrorText, skillCanSave, skillIsDirty, skillNameProblem, unsupportedReasonKey } from './plugin-form'

const skill = { name: 'my-skill', description: 'Does a thing', body: 'Steps.' }

describe('skill form', () => {
  /** Scenario: closing an untouched editor must not ask for confirmation; closing an edited one must. */
  it('is dirty only when a field differs from what is stored', () => {
    expect(skillIsDirty(skill, skill)).toBe(false)
    expect(skillIsDirty({ ...skill, body: 'x' }, skill)).toBe(true)
    expect(skillIsDirty(emptySkill, null)).toBe(false)
  })

  /** Scenario: Save needs a name of lowercase letters, digits and single hyphens, and a description. */
  it('can be saved only with a valid name and a description', () => {
    expect(skillCanSave(skill)).toBe(true)
    expect(skillCanSave({ ...skill, name: 'Bad Name' })).toBe(false)
    expect(skillCanSave({ ...skill, name: 'a--b' })).toBe(false)
    expect(skillCanSave({ ...skill, description: '  ' })).toBe(false)
    expect(skillCanSave({ ...skill, description: 'x'.repeat(SKILL_LIMITS.description + 1) })).toBe(false)
    expect(skillNameProblem('')).toBeNull()
    expect(skillNameProblem('UPPER')).toBe('invalid')
  })

  /** Scenario: a known error code gets its own sentence, anything else shows the original text. */
  it('translates known errors and reports the others', () => {
    expect(pluginErrorText(new PluginError('skill_exists'), t)).toBe(t('desktop.plugins.errorExists'))
    expect(pluginErrorText(new PluginError('plugin_unsafe_path'), t)).toBe(t('desktop.plugins.errorUnsafe'))
    expect(pluginErrorText(new Error('disk full'), t)).toContain('disk full')
  })

  /** Scenario: the shell's warning codes become sentences, including the two about MCP servers; unknown ones stay visible. */
  it('translates import warnings', () => {
    expect(importWarningText('scripts', t)).toBe(t('desktop.plugins.warnScripts'))
    expect(importWarningText('replaces:acme', t)).toContain('acme')
    expect(importWarningText('mcp_local', t)).toBe(t('desktop.plugins.warnMcpLocal'))
    expect(importWarningText('mcp_secrets_reset', t)).toBe(t('desktop.plugins.warnMcpSecretsReset'))
    expect(importWarningText('new_code', t)).toBe('new_code')
  })
})

const field = (over: Partial<PluginConfigField>): PluginConfigField => ({ key: 'K', kind: 'string', title: 'K', description: '', required: false, default: null, sensitive: false, ...over })

describe('MCP helpers of the plugin forms', () => {
  /** Scenario: MCP failures have their own sentences; a failed action shows pi's own text. */
  it('translates MCP errors', () => {
    expect(pluginErrorText(new PluginError('mcp_busy'), t)).toBe(t('desktop.plugins.mcpErrorBusy'))
    expect(pluginErrorText(new PluginError('keychain'), t)).toBe(t('desktop.plugins.errorKeychain'))
    expect(pluginErrorText(new PluginError('mcp_failed', 'npx not found'), t)).toContain('npx not found')
  })

  /** Scenario: each "unsupported" code of the shell maps to a reason; an unknown one still gets a generic text. */
  it('maps unsupported codes to reasons', () => {
    expect(unsupportedReasonKey('unsupported_transport:sse')).toBe('desktop.plugins.mcpReason_sse')
    expect(unsupportedReasonKey('unsupported_transport:grpc')).toBe('desktop.plugins.mcpReason_transport')
    expect(unsupportedReasonKey('headers_helper')).toBe('desktop.plugins.mcpReason_headers_helper')
    expect(unsupportedReasonKey('brand_new')).toBe('desktop.plugins.mcpReason_other')
  })

  /** Scenario: a required field with no stored value, no secret and no default blocks the servers; the others do not. */
  it('finds the required settings still missing', () => {
    const fields = [field({ key: 'A', required: true }), field({ key: 'B', required: true, default: 'x' }), field({ key: 'C', required: true, sensitive: true }), field({ key: 'D' })]
    expect(missingRequired(fields, { C: { value: null, set: true } })).toEqual(['A'])
    expect(missingRequired(fields, {})).toEqual(['A', 'C'])
  })

  /** Scenario: saving sends only what changed; an empty secret box keeps the saved secret, an emptied normal field clears it. */
  it('builds the settings update from the touched fields', () => {
    const fields = [field({ key: 'SECRET', sensitive: true }), field({ key: 'DIR' }), field({ key: 'KEEP' })]
    const stored = { SECRET: { value: null, set: true }, DIR: { value: '/a', set: true }, KEEP: { value: 'k', set: true } }
    expect(configUpdate(fields, stored, { SECRET: '', DIR: '', KEEP: 'k' })).toEqual({ DIR: null })
    expect(configUpdate(fields, stored, { SECRET: 'new', DIR: '/b' })).toEqual({ SECRET: 'new', DIR: '/b' })
    expect(configUpdate(fields, stored, {})).toEqual({})
  })
})

describe('in-memory plugins port', () => {
  /** Scenario: a connector cannot sign in before its app is filled in, then it can, and signing out keeps the app. */
  it('signs a connector in and out', async () => {
    const port = createMemoryPlugins()
    await expect(port.connectorSignIn('aion-gmail')).rejects.toMatchObject({ code: 'connector_not_configured' })
    await port.configSet('aion-gmail', { client_id: 'id', client_secret: 'x' })
    expect((await port.connectorSignIn('aion-gmail')).signedIn).toBe(true)
    expect(await port.connectorSignOut('aion-gmail')).toMatchObject({ configured: true, signedIn: false, account: null })
  })

  /** Scenario: personal skills are created, read, updated (name fixed) and deleted; duplicates are refused. */
  it('manages personal skills', async () => {
    const port = createMemoryPlugins()
    await port.createSkill(skill)
    await expect(port.createSkill(skill)).rejects.toMatchObject({ code: 'skill_exists' })
    await port.updateSkill('my-skill', { ...skill, name: 'ignored', description: 'New' })
    expect(await port.getSkill('my-skill')).toMatchObject({ name: 'my-skill', description: 'New' })
    const personal = (await port.list()).find((p) => p.id === 'personal')
    expect(personal?.skills.map((s) => s.name)).toEqual(['my-skill'])
    await port.deleteSkill('my-skill')
    await expect(port.getSkill('my-skill')).rejects.toMatchObject({ code: 'skill_not_found' })
  })

  /** Scenario: the reader gets the body, title and source of a built-in, personal and imported skill; unknown ones fail. */
  it('reads the content of a skill of any plugin', async () => {
    const plugin: PluginInfo = { id: 'acme', name: 'Acme', version: '1.0.0', description: '', origin: 'import', kind: 'plugin', skills: [{ name: 's', title: 'Esse', description: 'd' }], mcpServers: [], configFields: [], unsupported: [], hasScripts: false }
    const port = createMemoryPlugins({ nextImport: { plugin, bodies: { s: '# Esse\n\nTesto' } } })
    await port.createSkill({ name: 'mine', description: 'My', body: '# Mia\n\nCiao' })
    const preview = await port.importInspect('file')
    await port.importInstall(preview!.stagingId, [])
    expect(await port.readSkill('acme', 's')).toMatchObject({ title: 'Esse', body: '# Esse\n\nTesto' })
    const mine = await port.readSkill('personal', 'mine')
    expect(mine.title).toBe('Mia')
    expect(mine.source).toContain('name: mine')
    expect((await port.readSkill('aion', 'charts')).body).toContain('Charts')
    await expect(port.readSkill('ghost', 's')).rejects.toMatchObject({ code: 'plugin_not_found' })
    await expect(port.readSkill('acme', 'nope')).rejects.toMatchObject({ code: 'skill_not_found' })
  })

  /** Scenario: settings are stored per plugin, a sensitive value is never given back, unknown fields are refused, actions need a real server. */
  it('keeps plugin settings and answers MCP actions', async () => {
    const plugin: PluginInfo = {
      id: 'acme', name: 'Acme', version: '1', description: '', origin: 'import', kind: 'plugin', skills: [], unsupported: [], hasScripts: false,
      mcpServers: [{ name: 'fake', transport: 'stdio', target: 'node x.mjs' }],
      configFields: [field({ key: 'TOKEN', sensitive: true }), field({ key: 'DIR' })],
    }
    const port = createMemoryPlugins({ nextImport: { plugin } })
    const preview = await port.importInspect('file')
    await port.importInstall(preview!.stagingId, [])
    await port.configSet('acme', { TOKEN: 's3cret', DIR: '/data' })
    expect(await port.configGet('acme')).toEqual({ TOKEN: { value: null, set: true }, DIR: { value: '/data', set: true } })
    await port.configSet('acme', { DIR: null })
    expect((await port.configGet('acme')).DIR).toEqual({ value: null, set: false })
    await expect(port.configSet('acme', { NOPE: 'x' })).rejects.toMatchObject({ code: 'config_unknown_field' })
    expect(await port.mcpAction('check', 'acme', 'fake')).toMatchObject({ ok: true, status: 'connected' })
    await expect(port.mcpAction('check', 'acme', 'ghost')).rejects.toMatchObject({ code: 'server_not_found' })
  })

  /** Scenario: an import is staged, shown, then installed (or discarded); the built-in plugin cannot be removed. */
  it('stages an import and refuses to remove the built-in plugin', async () => {
    const plugin: PluginInfo = { id: 'acme', name: 'Acme', version: '1.0.0', description: '', origin: 'import', kind: 'plugin', skills: [{ name: 's', title: 'S', description: 'd' }], mcpServers: [], configFields: [], unsupported: [], hasScripts: false }
    const port = createMemoryPlugins({ nextImport: { plugin, warnings: ['w'] } })
    const preview = await port.importInspect('file')
    expect(preview?.warnings).toEqual(['w'])
    await port.importInstall(preview!.stagingId, [])
    expect((await port.list()).map((p) => p.id)).toEqual(['aion', 'personal', 'aion-gmail', 'aion-microsoft-365', 'acme'])
    await expect(port.uninstall('aion')).rejects.toMatchObject({ code: 'plugin_builtin' })
    await expect(port.uninstall('aion-gmail')).rejects.toMatchObject({ code: 'plugin_builtin' })
    await port.uninstall('acme')
    expect((await port.list()).map((p) => p.id)).toEqual(['aion', 'personal', 'aion-gmail', 'aion-microsoft-365'])
    expect(await createMemoryPlugins().importInspect('file')).toBeNull()
  })
})

describe('agents and plugins', () => {
  /**
   * Scenario: a new skill goes to the chosen agent only. That agent gets none of the other personal skills, and an
   * agent that already uses personal skills does not get the new one by itself.
   */
  it('gives a new skill to the chosen agents and to no other', async () => {
    const profiles = createMemoryProfiles()
    const port = createMemoryPlugins()
    await port.createSkill({ ...skill, name: 'old' })
    const a = await profiles.create({ name: 'A', description: '', instructions: 'a' })
    const b = await profiles.create({ name: 'B', description: '', instructions: 'b', plugins: { personal: { enabled: true, disabledSkills: [] } } })
    await port.createSkill({ ...skill, name: 'new' })
    const personal = (await port.list()).find((p) => p.id === 'personal')!
    await assignSkill(profiles, [a.slug], personal, 'new')

    const agents = await profiles.list()
    const saved = (slug: string) => agents.find((x) => x.slug === slug)!
    expect(saved(a.slug).instructions).toBe('a')
    expect(saved(a.slug).plugins).toEqual({ aion: { enabled: true, disabledSkills: [] }, personal: { enabled: true, disabledSkills: ['old'] } })
    expect(saved(b.slug).plugins).toEqual({ personal: { enabled: true, disabledSkills: ['new'] } })
    expect(agents.filter((x) => agentUses(x, personal)).map((x) => x.name)).toEqual(['A', 'B'])
  })

  /** Scenario: an agent whose last personal skill was taken away no longer counts as using them. */
  it('does not count an agent with everything switched off', () => {
    const plugin = { id: 'personal', skills: [{ name: 's', title: 's', description: '' }], mcpServers: [] } as unknown as PluginInfo
    const agent = (disabledSkills: string[]) => ({ plugins: { personal: { enabled: true, disabledSkills } } }) as unknown as Parameters<typeof agentUses>[0]
    expect(agentUses(agent([]), plugin)).toBe(true)
    expect(agentUses(agent(['s']), plugin)).toBe(false)
  })
})
