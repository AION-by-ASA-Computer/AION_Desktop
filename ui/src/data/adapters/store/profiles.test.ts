/** Tests of the in-memory `profiles` port; the same rules are tested in Rust (`profiles.rs`). */
import { describe, expect, it } from 'vitest'
import { AGENT_LIMITS, ProfileError } from '@/data/profiles'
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

  /** Scenario: an agent that never chose, and the built-in one, have only the `aion` plugin on. */
  it('defaults to the built-in plugin', async () => {
    const port = createMemoryProfiles()
    const created = await port.create(input('Uno'))
    const aion = { aion: { enabled: true, disabledSkills: [] } }
    expect(created.plugins).toEqual(aion)
    expect((await port.list())[0].plugins).toEqual(aion)
  })

  /** Scenario: an update without `plugins` keeps the stored choice, one with it replaces it (as in Rust). */
  it('keeps the plugin choice when an update omits it and replaces it when given', async () => {
    const port = createMemoryProfiles()
    const chosen = { acme: { enabled: true, disabledSkills: ['x'] } }
    const created = await port.create({ ...input('Uno'), plugins: chosen })
    expect((await port.update(created.slug, input('Due'))).plugins).toEqual(chosen)
    const other = { aion: { enabled: false, disabledSkills: [] } }
    expect((await port.update(created.slug, { ...input('Due'), plugins: other })).plugins).toEqual(other)
  })

  /** Scenario: a returned selection is a copy; mutating it does not change the store. */
  it('returns copies of the plugin choice', async () => {
    const port = createMemoryProfiles()
    const created = await port.create({ ...input('Uno'), plugins: { acme: { enabled: true, disabledSkills: [] } } })
    created.plugins.acme.disabledSkills.push('x')
    expect((await port.get(created.slug)).plugins.acme.disabledSkills).toEqual([])
  })

  /** Scenario: agents created without a look have none stored (the UI derives one); valid ones round-trip. */
  it('stores colour and symbol, and omitting them keeps the stored ones', async () => {
    const port = createMemoryProfiles()
    const plain = await port.create(input('Plain'))
    expect(plain.color).toBeUndefined()
    expect(plain.symbol).toBeUndefined()
    const { slug } = await port.create({ ...input('Styled'), color: 'plum', symbol: 'leaf' })
    expect(await port.get(slug)).toMatchObject({ color: 'plum', symbol: 'leaf' })
    expect(await port.update(slug, input('Renamed'))).toMatchObject({ name: 'Renamed', color: 'plum', symbol: 'leaf' })
    expect(await port.update(slug, { ...input('Renamed'), color: 'red' })).toMatchObject({ color: 'red', symbol: 'leaf' })
  })

  /** Scenario: an id outside the closed lists is refused with `profile_invalid_look`, on create and on update. */
  it('refuses unknown colours and symbols', async () => {
    const port = createMemoryProfiles()
    await expect(port.create({ ...input('A'), color: 'pink' })).rejects.toMatchObject({ code: 'profile_invalid_look' })
    const { slug } = await port.create(input('B'))
    await expect(port.update(slug, { ...input('B'), symbol: 'nope' })).rejects.toBeInstanceOf(ProfileError)
  })
})
