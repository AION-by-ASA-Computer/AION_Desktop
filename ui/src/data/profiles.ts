/**
 * Port `profiles`: the agents (profiles) the user can chat with.
 *
 * Role: replaces the vendor `GET /profiles`. v1 of the desktop has a single built-in agent; the
 * editor and per-agent folders (`agents/<slug>/`) come in a later phase.
 * Used by the composer's profile selector and by the sidebar. Interfaces only.
 */
import type { ProfileRow } from '@/domain/entities'

/** Port `profiles`. */
export interface ProfilesPort {
  /** All selectable profiles (at least one). */
  list(): Promise<ProfileRow[]>
  /** One profile by slug, or null when unknown. */
  get(slug: string): Promise<ProfileRow | null>
}
