/**
 * Typed wrappers for the Tauri commands of the shell that are not pi RPC: pi lifecycle and
 * provider keys in the OS keychain.
 *
 * Role: the only place (besides `client.ts`) that calls `invoke`, so the UI never spells a
 * command name or payload shape twice. No function here ever returns a key: the shell
 * exposes only a configured/not-configured flag (src-tauri/src/secrets.rs).
 */
import { invoke } from '@tauri-apps/api/core'

/** Shell view of the pi process (`pi_status`). */
export interface PiStatus {
  /** The OS process is alive. */
  running: boolean
  /** An agent run is in progress. */
  busy: boolean
  /** Why pi could not be started, if that is the case. */
  error: string | null
}

/** One provider and whether the keychain holds a key for it. */
export interface ProviderKeyStatus {
  id: string
  configured: boolean
}

/** Result of a key change: false means a turn is running and pi was not restarted. */
export interface KeyChange {
  restarted: boolean
}

/** Read whether pi is running and busy. */
export const piStatus = (): Promise<PiStatus> => invoke<PiStatus>('pi_status')

/** Stop pi and start it again (picks up the keys now in the keychain). */
export const piRestart = (): Promise<void> => invoke<void>('pi_restart')

/** List the known providers with their configured flag. */
export const providerKeysStatus = (): Promise<ProviderKeyStatus[]> =>
  invoke<ProviderKeyStatus[]>('provider_keys_status')

/** Store a provider key in the keychain; pi restarts if idle. */
export const providerKeySet = (provider: string, key: string): Promise<KeyChange> =>
  invoke<KeyChange>('provider_key_set', { provider, key })

/** Delete a provider key from the keychain; pi restarts if idle. */
export const providerKeyDelete = (provider: string): Promise<KeyChange> =>
  invoke<KeyChange>('provider_key_delete', { provider })
