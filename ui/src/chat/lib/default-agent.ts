/**
 * The default agent: the one new chats start with, picked with the star of the composer's agent menu.
 *
 * Role: desktop counterpart of the "favorite profile" helpers of AION_Agents chat-ui
 * (`lib/api/user-preferences.ts`). It is a device preference kept in localStorage only: the desktop has
 * no account to sync it with. Pure apart from the storage access.
 * Used by: `useChatAgent`.
 */
import { readStored, writeStored } from '@/chat/lib/composer-settings'
import { LOCAL_PROFILE_SLUG } from '@/data/adapters/store/profiles'

/** Same key as the web app, like the other composer preferences. */
export const DEFAULT_AGENT_KEY = 'aion_default_profile_slug'

/**
 * Slug of the agent a new chat starts with. A stored agent that no longer exists (deleted) counts as not
 * set, so new chats never start with a missing agent.
 */
export function resolveDefaultAgent(agents: ReadonlyArray<{ slug: string }>): string {
  const stored = readStored(DEFAULT_AGENT_KEY)
  return stored && agents.some((a) => a.slug === stored) ? stored : LOCAL_PROFILE_SLUG
}

/** Remember the agent new chats start with. */
export function rememberDefaultAgent(slug: string): void {
  writeStored(DEFAULT_AGENT_KEY, slug)
}
