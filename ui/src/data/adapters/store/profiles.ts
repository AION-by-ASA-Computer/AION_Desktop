/**
 * Built-in agent profile of the desktop and the in-memory `profiles` port.
 *
 * Role: v1 has a single agent ("AION"); chat-ui needs at least one profile to send a message.
 * `LOCAL_PROFILE_SLUG` is also the profile every new conversation starts with
 * (`memory.ts`). The editable per-agent profiles (`agents/<slug>/`) come with a later phase and
 * will replace this adapter behind the same `ProfilesPort`.
 */
import type { ProfileRow } from '@/domain/entities'
import type { ProfilesPort } from '@/data/profiles'

/** Slug of the one built-in profile. */
export const LOCAL_PROFILE_SLUG = 'aion_std'

/** Create the `profiles` port serving the built-in profile. */
export function createStaticProfiles(): ProfilesPort {
  const profiles: ProfileRow[] = [{ name: 'AION', slug: LOCAL_PROFILE_SLUG, description: 'AION Desktop' }]
  return {
    async list() {
      return structuredClone(profiles)
    },
    async get(slug) {
      return structuredClone(profiles.find((p) => p.slug === slug) ?? null)
    },
  }
}
