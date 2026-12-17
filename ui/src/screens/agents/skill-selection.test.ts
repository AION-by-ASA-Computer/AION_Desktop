/** Tests of the plugin selection helpers: the defaults of an agent that never chose, and the switches. */
import { describe, expect, it } from 'vitest'
import { allowedToolsOf, isPluginOn, isServerOn, isSkillOn, revokeTool, setPluginOn, setServerOn, setSkillOn } from './skill-selection'

describe('plugin selection', () => {
  /** Scenario: an agent created before plugins existed uses only the built-in plugin, with all its skills. */
  it('defaults to the built-in plugin only', () => {
    expect(isPluginOn(undefined, 'aion')).toBe(true)
    expect(isPluginOn(undefined, 'other')).toBe(false)
    expect(isSkillOn(undefined, 'aion', 'charts')).toBe(true)
  })

  /** Scenario: turning a plugin off keeps which skills were disabled, so turning it back on restores them. */
  it('keeps disabled skills when a plugin is switched off and on', () => {
    let sel = setSkillOn(undefined, 'aion', 'charts', false)
    sel = setPluginOn(sel, 'aion', false)
    expect(isSkillOn(sel, 'aion', 'file-search')).toBe(false)
    sel = setPluginOn(sel, 'aion', true)
    expect(isSkillOn(sel, 'aion', 'charts')).toBe(false)
    expect(isSkillOn(sel, 'aion', 'file-search')).toBe(true)
  })

  /** Scenario: switching on one skill of a plugin that is off enables the plugin, with the other skills as they were. */
  it('turns the plugin on when one of its skills is switched on', () => {
    const sel = setSkillOn({ x: { enabled: false, disabledSkills: ['b'] } }, 'x', 'a', true)
    expect(sel.x).toEqual({ enabled: true, disabledSkills: ['b'] })
  })

  /** Scenario: the helpers never change the selection they receive (React state). */
  it('does not mutate its input', () => {
    const before = { x: { enabled: true, disabledSkills: [] as string[] } }
    setSkillOn(before, 'x', 'a', false)
    expect(before.x.disabledSkills).toEqual([])
  })
})

describe('MCP servers and allowed tools in the selection', () => {
  const chosen = { x: { enabled: true, disabledSkills: ['b'], disabledServers: ['srv'], allowedTools: ['srv/wipe', 'other/read'] } }

  /** Scenario: a server is on unless listed in `disabledServers`, and only while its plugin is on. */
  it('reads server switches', () => {
    expect(isServerOn(chosen, 'x', 'srv')).toBe(false)
    expect(isServerOn(chosen, 'x', 'other')).toBe(true)
    expect(isServerOn({ x: { ...chosen.x, enabled: false } }, 'x', 'other')).toBe(false)
    expect(isServerOn(undefined, 'x', 'srv')).toBe(false)
  })

  /** Scenario: the skill and plugin switches keep the server choices and the "always allow" list (they used to rebuild the object). */
  it('keeps servers and allowed tools when skills or the plugin are switched', () => {
    const afterSkill = setSkillOn(chosen, 'x', 'c', false)
    expect(afterSkill.x.disabledServers).toEqual(['srv'])
    expect(afterSkill.x.allowedTools).toEqual(['srv/wipe', 'other/read'])
    const afterPlugin = setPluginOn(chosen, 'x', false)
    expect(afterPlugin.x.disabledServers).toEqual(['srv'])
    expect(afterPlugin.x.allowedTools).toEqual(['srv/wipe', 'other/read'])
  })

  /** Scenario: switching a server off lists it; switching all back on leaves no empty field, so the agent card stays as before. */
  it('stores only the servers that are off', () => {
    const off = setServerOn({ x: { enabled: true, disabledSkills: [] } }, 'x', 'srv', false)
    expect(off.x.disabledServers).toEqual(['srv'])
    const on = setServerOn(off, 'x', 'srv', true)
    expect(on.x).toEqual({ enabled: true, disabledSkills: [] })
    expect('disabledServers' in on.x).toBe(false)
  })

  /** Scenario: switching a server on in a plugin that is off turns the plugin on, like a skill. */
  it('turns the plugin on when one of its servers is switched on', () => {
    expect(setServerOn({ x: { enabled: false, disabledSkills: [] } }, 'x', 'srv', true).x.enabled).toBe(true)
  })

  /** Scenario: "ask again" withdraws one tool; the last one removes the field entirely. */
  it('revokes an allowed tool', () => {
    const one = revokeTool(chosen, 'x', 'srv/wipe')
    expect(allowedToolsOf(one, 'x')).toEqual(['other/read'])
    const none = revokeTool(one, 'x', 'other/read')
    expect('allowedTools' in none.x).toBe(false)
    expect(none.x.disabledServers).toEqual(['srv'])
    expect(allowedToolsOf(undefined, 'x')).toEqual([])
  })

  /** Scenario: the helpers never change the selection they receive (React state). */
  it('does not mutate its input', () => {
    const before = structuredClone(chosen)
    setServerOn(chosen, 'x', 'srv', true)
    revokeTool(chosen, 'x', 'srv/wipe')
    expect(chosen).toEqual(before)
  })
})
