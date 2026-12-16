/** Tests of the Plugins screen helpers and of the in-memory `plugins` port they work with. */
import { describe, expect, it } from 'vitest'
import { createMemoryPlugins } from '@/data/adapters/store/plugins'
import { createMemoryProfiles } from '@/data/adapters/store/profiles'
import { PluginError, SKILL_LIMITS } from '@/data/plugins'
import type { PluginInfo } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { agentsUsing, emptySkill, enableForAgents, pluginErrorText, skillCanSave, skillIsDirty, skillNameProblem } from './plugin-form'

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
    expect(pluginErrorText(new Error('disk full'), t)).toContain('disk full')
  })
})

describe('in-memory plugins port', () => {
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

  /** Scenario: an import is staged, shown, then installed (or discarded); the built-in plugin cannot be removed. */
  it('stages an import and refuses to remove the built-in plugin', async () => {
    const plugin: PluginInfo = { id: 'acme', name: 'Acme', version: '1.0.0', description: '', origin: 'import', skills: [{ name: 's', description: 'd' }], mcpServers: [], unsupported: [] }
    const port = createMemoryPlugins({ nextImport: { plugin, warnings: ['w'] } })
    const preview = await port.importInspect()
    expect(preview?.warnings).toEqual(['w'])
    await port.importInstall(preview!.stagingId, [])
    expect((await port.list()).map((p) => p.id)).toEqual(['aion', 'personal', 'acme'])
    await expect(port.uninstall('aion')).rejects.toMatchObject({ code: 'plugin_builtin' })
    await port.uninstall('acme')
    expect((await port.list()).map((p) => p.id)).toEqual(['aion', 'personal'])
    expect(await createMemoryPlugins().importInspect()).toBeNull()
  })
})

describe('agents and plugins', () => {
  /** Scenario: enabling a plugin writes the choice of the chosen agents only, and counts follow. */
  it('enables a plugin for the chosen agents', async () => {
    const profiles = createMemoryProfiles()
    const a = await profiles.create({ name: 'A', description: '', instructions: 'a' })
    const b = await profiles.create({ name: 'B', description: '', instructions: 'b' })
    await enableForAgents(profiles, [a, b], [a.slug], 'personal')
    const agents = await profiles.list()
    expect(agentsUsing('personal', agents)).toBe(1)
    // The other fields of the agent are untouched, and the built-in plugin stays on.
    const saved = agents.find((x) => x.slug === a.slug)!
    expect(saved.instructions).toBe('a')
    expect(saved.plugins).toEqual({ aion: { enabled: true, disabledSkills: [] }, personal: { enabled: true, disabledSkills: [] } })
    expect(agentsUsing('aion', agents)).toBe(agents.length)
  })
})
