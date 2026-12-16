/**
 * `profiles` port on the Tauri shell (agent folders on disk, `src-tauri/src/profiles.rs`).
 *
 * Role: thin wrapper over `ipc.ts`. Limits and rules are enforced in Rust; failures arrive as
 * `ProfileError` thanks to the error mapping in `ipc.ts`. Used by the composition root in the app.
 */
import type { ProfilesPort } from '@/data/profiles'
import * as ipc from './ipc'

/** Create the shell-backed profiles port. */
export function createShellProfiles(): ProfilesPort {
  return {
    list: ipc.profileList,
    get: ipc.profileGet,
    create: ipc.profileCreate,
    update: ipc.profileUpdate,
    delete: ipc.profileDelete,
  }
}
