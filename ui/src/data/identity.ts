/**
 * Port `identity`: who the current user is.
 *
 * Role: replaces the vendor `GET /auth/me`. The desktop has no accounts, so the answer is a
 * constant and no call ever leaves the app; the port exists so the copied components keep one
 * place to ask. Interfaces only: the constant lives in `data/adapters/store/identity.ts`.
 */
import type { LocalUser } from '@/domain/entities'

/** Port `identity`. */
export interface IdentityPort {
  /** The fixed local user. */
  currentUser(): LocalUser
}
