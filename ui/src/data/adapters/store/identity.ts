/**
 * The fixed local user and the `identity` port.
 *
 * Role: the desktop has no accounts. Without a user, the copied chat components would behave as
 * if logged out, so the port always answers with the same constant user (no roles, no admin).
 * No call leaves the app.
 */
import type { LocalUser } from '@/domain/entities'
import type { IdentityPort } from '@/data/identity'

/** The one local user. */
const LOCAL_USER: LocalUser = { user_id: 'local', identifier: 'local', display_name: 'AION' }

/** Create the `identity` port. */
export function createLocalIdentity(): IdentityPort {
  return { currentUser: () => ({ ...LOCAL_USER }) }
}
