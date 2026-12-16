/** Tests of the Agents screen helpers: when the editor may save or must warn, and the name of a copy. */
import { describe, expect, it } from 'vitest'
import { AGENT_LIMITS, ProfileError } from '@/data/profiles'
import type { AgentProfile } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { agentErrorText, canSave, copyOf, formOf, isDirty } from './agent-form'

const agent: AgentProfile = { slug: 'a-1', name: 'Writer', description: 'd', instructions: 'Write well.', builtin: false, updated_at: '' }

describe('agent form', () => {
  /** Scenario: closing an untouched editor must not ask for confirmation; closing an edited one must. */
  it('is dirty only when a field differs from what is stored', () => {
    expect(isDirty(formOf(agent), agent)).toBe(false)
    expect(isDirty({ ...formOf(agent), instructions: 'x' }, agent)).toBe(true)
    expect(isDirty(formOf(null), null)).toBe(false)
  })

  /** Scenario: Save is enabled only with a real name and a prompt within the limit. */
  it('can be saved only with a name and a prompt that fits', () => {
    expect(canSave(formOf(agent))).toBe(true)
    expect(canSave({ ...formOf(agent), name: '   ' })).toBe(false)
    expect(canSave({ ...formOf(agent), instructions: 'x'.repeat(AGENT_LIMITS.instructions + 1) })).toBe(false)
  })

  /** Scenario: duplicating an agent whose name already fills the limit must still produce a valid name. */
  it('shortens the name of a copy to fit the limit', () => {
    expect(copyOf(agent, t)).toEqual({ name: t('myProfilesPage.copy_name', { name: 'Writer' }), description: 'd', instructions: 'Write well.' })
    const long = copyOf({ ...agent, name: 'n'.repeat(AGENT_LIMITS.name) }, t)
    expect(long.name.length).toBe(AGENT_LIMITS.name)
  })

  /** Scenario: a known error code gets its own sentence, anything else shows the original text. */
  it('translates known errors and reports the others', () => {
    expect(agentErrorText(new ProfileError('profile_too_long'), t)).toBe(t('desktop.agents.errorTooLong'))
    expect(agentErrorText(new Error('disk full'), t)).toContain('disk full')
  })
})
