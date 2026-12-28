/** Tests of the ready examples of the agent editor (pure logic, no UI). */
import { describe, expect, it } from 'vitest'
import type { PluginInfo } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { applyExample, EXAMPLES, matchingSkills } from './agent-examples'

/** Minimal plugin with the given skill names; only the fields the helpers read are meaningful. */
const plugin = (id: string, skills: string[], error?: string): PluginInfo =>
  ({ id, name: id, version: '1', description: '', origin: 'user', kind: 'plugin', skills: skills.map((name) => ({ name, description: '' })), mcpServers: [], configFields: [], unsupported: [], hasScripts: false, error }) as unknown as PluginInfo

const byId = (id: string) => EXAMPLES.find((e) => e.id === id)!

describe('ready examples', () => {
  /** Scenario: an example only switches on installed skills whose name matches; damaged plugins are skipped. */
  it('matches installed skills by name and skips damaged plugins', () => {
    const plugins = [plugin('p', ['Email-writer', 'charts']), plugin('bad', ['email'], 'broken')]
    expect(matchingSkills(byId('email'), plugins)).toEqual([{ plugin: plugins[0], skill: 'Email-writer' }])
    expect(matchingSkills(byId('study'), plugins)).toEqual([])
  })

  /** Scenario: the built-in Office skills are named after their format; each goes to the example it suits. */
  it('matches the Office skills by file format', () => {
    const plugins = [plugin('aion', ['docx', 'pptx', 'xlsx'])]
    expect(matchingSkills(byId('documents'), plugins).map((m) => m.skill)).toEqual(['docx', 'pptx'])
    expect(matchingSkills(byId('numbers'), plugins).map((m) => m.skill)).toEqual(['xlsx'])
  })

  /** Scenario: the example fills the text and the look; with no matching skill `plugins` stays omitted (default kept). */
  it('fills name, look and instructions and leaves plugins out without a match', () => {
    const input = applyExample(byId('email'), [plugin('p', ['charts'])], t)
    expect(input).toMatchObject({ color: 'blue', symbol: 'mail' })
    expect(input.name).not.toBe('')
    expect(input.instructions).not.toBe('')
    expect('plugins' in input).toBe(false)
  })

  /** Scenario: a matching skill of a plugin that is off lights up alone, the plugin's other skills stay off. */
  it('switches on only the matching skill', () => {
    const input = applyExample(byId('email'), [plugin('p', ['email', 'other'])], t)
    expect(input.plugins?.p).toMatchObject({ enabled: true, disabledSkills: ['other'] })
  })
})
