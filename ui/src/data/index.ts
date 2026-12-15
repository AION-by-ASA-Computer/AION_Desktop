/**
 * Composition root of the data layer: the ONE place where adapters are instantiated.
 *
 * Role: the UI only ever sees the port interfaces in `@/data/*`; which implementation stands behind
 * them is decided here. Phase 3 wires the in-memory conversation/folder store, the static profile
 * list, the local identity and the pi `models` adapter (the Models screen lists what pi offers);
 * Phase 4 adds the pi `chat` adapter. Phase 6 swaps the memory store for the SQLite one — each a
 * change of this file only.
 * Used by `DataProvider` (app) and by tests, which build their own `AppData` from `createAppData()`.
 */
import type { ChatPort } from './chat'
import type { ConversationsPort } from './conversations'
import type { FilesPort } from './files'
import type { FoldersPort } from './folders'
import type { IdentityPort } from './identity'
import type { ModelsPort } from './models'
import type { ProfilesPort } from './profiles'
import { createMemoryStore } from './adapters/store/memory'
import { createMemoryFiles } from './adapters/store/files'
import { createStaticProfiles } from './adapters/store/profiles'
import { createLocalIdentity } from './adapters/store/identity'
import { piClient } from './adapters/pi/client'
import { createPiModels } from './adapters/pi/models'
import { createPiChat } from './adapters/pi/chat'

/** The ports the shell and the screens consume. */
export interface AppData {
  conversations: ConversationsPort
  folders: FoldersPort
  profiles: ProfilesPort
  identity: IdentityPort
  /** Models offered by the agent runtime (pi). */
  models: ModelsPort
  /** Chat turns (run, stop, answer an approval) executed by pi. */
  chat: ChatPort
  /** Chat files (uploads, agent-written files, tool ledger) backing the right dock (Phase 5). */
  files: FilesPort
}

/**
 * Build a fresh set of adapters. Each call gets its own empty store, so tests stay isolated and
 * the app creates exactly one (inside `DataProvider`).
 */
export function createAppData(): AppData {
  const store = createMemoryStore()
  const pi = piClient
  const models = createPiModels(pi)
  // Chat files: uploads live in memory (bytes) and the listings derive from the stored messages.
  const files = createMemoryFiles({ conversations: store.conversations })
  return {
    conversations: store.conversations,
    folders: store.folders,
    profiles: createStaticProfiles(),
    identity: createLocalIdentity(),
    models,
    files,
    // The chat adapter persists both sides of every turn through the conversations port, applies
    // the chosen model/thinking level through the models port and mirrors the turn's upload bytes
    // into the files adapter so the dock can list/preview them.
    chat: createPiChat({ client: pi, conversations: store.conversations, models, files }),
  }
}
