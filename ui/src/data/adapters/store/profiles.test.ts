/** Tests of the in-memory `profiles` port; the same rules are tested in Rust (`profiles.rs`). */
import { describe, expect, it } from 'vitest'
import { AGENT_LIMITS } from '@/data/profiles'
import { createMemoryProfiles, LOCAL_PROFILE_SLUG } from './profiles'

const input = (name: string, instructions = '') => ({ name, description: ' d ', instructions })

describe('createMemoryProfiles', () => {
  /** Scenario: the built-in agent is always first, the user's follow by name with normalized fields. */
  it('lists the built-in agent first, then the created ones by name', async () => {
    const port = createMemoryProfiles()
    await port.create(input('zeta'))
    const alfa = await port.create(input('  Alfa \n Uno ', 'rhyme'))
    expect(alfa).toMatchObject({ name: 'Alfa Uno', description: 'd', instructions: 'rhyme', builtin: false })
    expect((await port.list()).map((p) => p.name)).toEqual(['AION', 'Alfa Uno', 'zeta'])
  })

  /** Scenario: renaming keeps the slug, which is what chats remember. */
  it('updates an agent without changing its slug', async () => {
    const port = createMemoryProfiles()
    const { slug } = await port.create(input('Uno'))
    expect(await port.update(slug, input('Due', 'x'))).toMatchObject({ slug, name: 'Due', instructions: 'x' })
    expect(await port.get(slug)).toMatchObject({ name: 'Due' })
  })

  /** Scenario: the built-in agent can be edited but not deleted; a deleted agent is gone. */
  it('deletes only the agents of the user', async () => {
    const port = createMemoryProfiles()
    await port.update(LOCAL_PROFILE_SLUG, input('Mio'))
    await expect(port.delete(LOCAL_PROFILE_SLUG)).rejects.toMatchObject({ code: 'profile_builtin' })
    const { slug } = await port.create(input('Uno'))
    await port.delete(slug)
    await expect(port.get(slug)).rejects.toMatchObject({ code: 'profile_not_found' })
    await expect(port.delete(slug)).rejects.toMatchObject({ code: 'profile_not_found' })
  })

  /** Scenario: a blank name and texts over the limits are refused; the limit itself is accepted. */
  it('enforces the limits', async () => {
    const port = createMemoryProfiles()
    await expect(port.create(input(' \n '))).rejects.toMatchObject({ code: 'profile_name_required' })
    await expect(port.create(input('a', 'x'.repeat(AGENT_LIMITS.instructions)))).resolves.toBeTruthy()
    await expect(port.create(input('a', 'x'.repeat(AGENT_LIMITS.instructions + 1)))).rejects.toMatchObject({ code: 'profile_too_long' })
    await expect(port.create(input('x'.repeat(AGENT_LIMITS.name + 1)))).rejects.toMatchObject({ code: 'profile_too_long' })
  })
})
