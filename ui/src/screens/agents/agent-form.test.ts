/** Tests of the Agents screen helpers: when the editor may save or must warn, and the name of a copy. */
import { describe, expect, it } from 'vitest'
import { AGENT_LIMITS, ProfileError } from '@/data/profiles'
import type { AgentProfile } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { agentErrorText, canSave, copyOf, COUNTER_FROM, formOf, instructionsFit, isDirty, nameMatches, showCounter, stepsFor, stepWithProblem } from './agent-form'

const agent: AgentProfile = { slug: 'a-1', name: 'Writer', description: 'd', instructions: 'Write well.', builtin: false, updated_at: '', plugins: { aion: { enabled: true, disabledSkills: [] } } }

describe('agent form', () => {
  /** Scenario: closing an untouched editor must not ask for confirmation; closing an edited one must. */
  it('is dirty only when a field differs from what is stored', () => {
    expect(isDirty(formOf(agent), agent)).toBe(false)
    expect(isDirty({ ...formOf(agent), instructions: 'x' }, agent)).toBe(true)
    expect(isDirty(formOf(null), null)).toBe(false)
  })

  /** Scenario: changing a plugin or a skill switch makes the form dirty; reordering the same choice does not. */
  it('is dirty when the plugin choice changes, whatever the order of keys and skills', () => {
    const chosen: AgentProfile = {
      ...agent,
      plugins: { aion: { enabled: true, disabledSkills: ['a', 'b'] }, acme: { enabled: false, disabledSkills: [] } },
    }
    const reordered = { ...formOf(chosen), plugins: { acme: { enabled: false, disabledSkills: [] }, aion: { enabled: true, disabledSkills: ['b', 'a'] } } }
    expect(isDirty(reordered, chosen)).toBe(false)
    expect(isDirty({ ...reordered, plugins: { ...reordered.plugins, acme: { enabled: true, disabledSkills: [] } } }, chosen)).toBe(true)
    expect(isDirty({ ...formOf(chosen), plugins: { aion: { enabled: true, disabledSkills: ['a'] }, acme: reordered.plugins.acme } }, chosen)).toBe(true)
  })

  /** Scenario: the form owns its copy of the selection, so editing it never changes the agent it came from. */
  it('does not share the plugin choice with the agent', () => {
    const form = formOf(agent)
    form.plugins!.aion.disabledSkills.push('x')
    expect(agent.plugins.aion.disabledSkills).toEqual([])
  })

  /** Scenario: Save is enabled only with a real name and a prompt within the limit. */
  it('can be saved only with a name and a prompt that fits', () => {
    expect(canSave(formOf(agent))).toBe(true)
    expect(canSave({ ...formOf(agent), name: '   ' })).toBe(false)
    expect(canSave({ ...formOf(agent), instructions: 'x'.repeat(AGENT_LIMITS.instructions + 1) })).toBe(false)
  })

  /** Scenario: deleting asks to type the name; anything but the exact name (case and spaces included) is refused. */
  it('accepts only the exact name as delete confirmation', () => {
    expect(nameMatches('Le mie email', 'Le mie email')).toBe(true)
    for (const wrong of ['', 'Le mie', 'le mie email', 'Le mie  email', 'Le mie email ']) expect(nameMatches(wrong, 'Le mie email')).toBe(false)
  })

  /** Scenario: names holding characters a keyboard cannot produce (or that macOS rewrites) can still be confirmed. */
  it('ignores look-alike characters the user cannot control when typing the name', () => {
    expect(nameMatches("L'avvocato", 'L’avvocato')).toBe(true)
    expect(nameMatches('L’avvocato', "L'avvocato")).toBe(true)
    expect(nameMatches('Perch\u00e9 no', 'Perche\u0301\u00a0no')).toBe(true)
    expect(nameMatches('Conti - 2026', 'Conti – 2026')).toBe(true)
  })

  /** Scenario: duplicating an agent whose name already fills the limit must still produce a valid name. */
  it('shortens the name of a copy to fit the limit', () => {
    expect(copyOf(agent, t)).toEqual({ name: t('myProfilesPage.copy_name', { name: 'Writer' }), description: 'd', instructions: 'Write well.', plugins: agent.plugins, color: 'graphite', symbol: 'bot' })
    const long = copyOf({ ...agent, name: 'n'.repeat(AGENT_LIMITS.name) }, t)
    expect(long.name.length).toBe(AGENT_LIMITS.name)
  })

  /** Scenario: a known error code gets its own sentence, anything else shows the original text. */
  it('translates known errors and reports the others', () => {
    expect(agentErrorText(new ProfileError('profile_too_long'), t)).toBe(t('desktop.agents.errorTooLong'))
    expect(agentErrorText(new Error('disk full'), t)).toContain('disk full')
  })
})

describe('agent form plugins', () => {
  /** Scenario: a change of the plugin choice (even only of the order of keys) is detected only when it really differs. */
  it('is dirty when the plugin choice changes', () => {
    const withPlugins: AgentProfile = { ...agent, plugins: { aion: { enabled: true, disabledSkills: ['b', 'a'] } } }
    expect(isDirty(formOf(withPlugins), withPlugins)).toBe(false)
    expect(isDirty({ ...formOf(withPlugins), plugins: { aion: { enabled: true, disabledSkills: ['a', 'b'] } } }, withPlugins)).toBe(false)
    expect(isDirty({ ...formOf(withPlugins), plugins: { aion: { enabled: false, disabledSkills: [] } } }, withPlugins)).toBe(true)
  })

  /** Scenario: duplicating an agent keeps its plugin choice, without sharing the object with the original. */
  it('copies the plugin choice', () => {
    const withPlugins: AgentProfile = { ...agent, plugins: { x: { enabled: true, disabledSkills: [] } } }
    const copy = copyOf(withPlugins, t)
    expect(copy.plugins).toEqual(withPlugins.plugins)
    expect(copy.plugins).not.toBe(withPlugins.plugins)
  })

  /** Scenario: a blank new agent starts with the default look, so the poster is never empty. */
  it('starts a new agent with the default look', () => {
    expect(formOf(null)).toMatchObject({ color: 'graphite', symbol: 'bot' })
  })

  /** Scenario: changing only the colour or the symbol is an unsaved change. */
  it('is dirty when the look changes', () => {
    const withLook: AgentProfile = { ...agent, color: 'blue', symbol: 'mail' }
    expect(isDirty(formOf(withLook), withLook)).toBe(false)
    expect(isDirty({ ...formOf(withLook), color: 'red' }, withLook)).toBe(true)
    expect(isDirty({ ...formOf(withLook), symbol: 'leaf' }, withLook)).toBe(true)
  })

  /** Scenario: creating shows the Start step first; editing goes straight to the look. */
  it('lists the steps for creating and editing', () => {
    expect(stepsFor(true)).toEqual(['start', 'look', 'behavior', 'abilities'])
    expect(stepsFor(false)).toEqual(['look', 'behavior', 'abilities'])
  })

  /** Scenario: saving with a problem sends the user to the step that holds it (name first). */
  it('finds the step with a problem', () => {
    expect(stepWithProblem(formOf(agent))).toBeNull()
    expect(stepWithProblem({ ...formOf(agent), name: ' ' })).toBe('look')
    expect(stepWithProblem({ ...formOf(agent), instructions: 'x'.repeat(AGENT_LIMITS.instructions + 1) })).toBe('behavior')
  })

  /** Scenario: the character counter appears only near the limit. */
  it('shows the counter near the limit only', () => {
    expect(showCounter(0)).toBe(false)
    expect(showCounter(Math.ceil(AGENT_LIMITS.instructions * COUNTER_FROM))).toBe(true)
    expect(instructionsFit({ ...formOf(agent), instructions: 'x'.repeat(AGENT_LIMITS.instructions) })).toBe(true)
  })

  /** Scenario: a copy keeps the colour and symbol the original shows, including the ones derived for old agents. */
  it('copies the look of the original', () => {
    expect(copyOf({ ...agent, color: 'plum', symbol: 'leaf' }, t)).toMatchObject({ color: 'plum', symbol: 'leaf' })
  })
})
