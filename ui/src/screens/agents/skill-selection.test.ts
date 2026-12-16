/** Tests of the plugin selection helpers: the defaults of an agent that never chose, and the switches. */
import { describe, expect, it } from 'vitest'
import { isPluginOn, isSkillOn, setPluginOn, setSkillOn } from './skill-selection'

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
