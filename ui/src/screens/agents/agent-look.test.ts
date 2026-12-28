/** Tests of the default colour and symbol of agents that never chose one. */
import { describe, expect, it } from 'vitest'
import { AGENT_COLORS, AGENT_SYMBOLS } from '@/data/profiles'
import { colorFor, COLOR_HSL, isAgentColor, lookOf, PICKABLE_SYMBOLS, SYMBOL_ICON } from './agent-look'

describe('lookOf', () => {
  /** Scenario: the built-in agent is always red with sparkles, whatever is stored. */
  it('gives the built-in agent its fixed look', () => {
    expect(lookOf({ slug: 'aion_std', builtin: true })).toEqual({ color: 'red', symbol: 'sparkles' })
  })

  /** Scenario: an old agent without a look gets the same colour on every visit and the robot symbol. */
  it('derives a stable colour from the slug', () => {
    const a = lookOf({ slug: 'my-agent', builtin: false })
    expect(lookOf({ slug: 'my-agent', builtin: false })).toEqual(a)
    expect(a.symbol).toBe('bot')
    expect(isAgentColor(a.color)).toBe(true)
  })

  /** Scenario: stored valid values win; stored unknown values (an older or newer app) fall back to the default. */
  it('keeps valid stored values and ignores unknown ones', () => {
    expect(lookOf({ slug: 'x', builtin: false, color: 'plum', symbol: 'leaf' })).toEqual({ color: 'plum', symbol: 'leaf' })
    expect(lookOf({ slug: 'x', builtin: false, color: 'pink', symbol: 'nope' }).symbol).toBe('bot')
  })

  /** Scenario: every id has a shade and an icon, and the picker offers every symbol but the built-in's. */
  it('covers every id', () => {
    for (const c of AGENT_COLORS) expect(COLOR_HSL[c]).toBeTruthy()
    for (const s of AGENT_SYMBOLS) expect(SYMBOL_ICON[s]).toBeTruthy()
    expect(PICKABLE_SYMBOLS).not.toContain('sparkles')
    expect(PICKABLE_SYMBOLS).toHaveLength(AGENT_SYMBOLS.length - 1)
  })

  // Scenario: an automation or a project stores no colour → it gets a stable one, never the grey, spread over the palette.
  it('derives a stable colour from a key', () => {
    expect(colorFor(' Morning Briefing ')).toBe(colorFor('morning briefing'))
    const seen = new Set(Array.from({ length: 60 }, (_, i) => colorFor(`project-${i}`)))
    expect(seen.has('graphite')).toBe(false)
    expect(seen.size).toBe(8)
  })
})
