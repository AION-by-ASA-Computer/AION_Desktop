/**
 * Composition root of the data layer: the ONE place where adapters are instantiated.
 *
 * Role: the UI only ever sees the port interfaces in `@/data/*`; which implementation stands behind
 * them is decided here: the Tauri shell adapters (SQLite index + files on disk, Phase 6) when the
 * app runs in the shell, the in-memory ones in a plain browser and in tests. Identity, the pi
 * `models` adapter and the pi `chat` adapter are the same in both.
 * Used by `DataProvider` (app) and by tests, which build their own `AppData` from `createAppData()`.
 */
import type { AgentWriterPort } from './agent-writer'
import type { ChatPort } from './chat'
import type { ConversationsPort } from './conversations'
import type { FilesPort } from './files'
import type { FoldersPort } from './folders'
import type { IdentityPort } from './identity'
import type { ModelsPort } from './models'
import type { PermissionsPort } from './permissions'
import type { PluginsPort } from './plugins'
import type { ProfilesPort } from './profiles'
import type { ProjectsPort } from './projects'
import type { SchedulesPort } from './schedules'
import type { SideThreadsPort } from './sideThreads'
import { isTauri } from '@tauri-apps/api/core'
import { createMemoryStore } from './adapters/store/memory'
import { createMemoryFiles } from './adapters/store/files'
import { createMemoryProfiles } from './adapters/store/profiles'
import { createMemoryPlugins } from './adapters/store/plugins'
import { createMemoryPermissions } from './adapters/store/permissions'
import { createUnavailableAgentWriter } from './adapters/store/agent-writer'
import { createLocalIdentity } from './adapters/store/identity'
import { createMemoryProjects } from './adapters/store/projects'
import { createMemorySchedules } from './adapters/store/schedules'
import { createShellConversations } from './adapters/shell/conversations'
import { createShellFolders } from './adapters/shell/folders'
import { createShellFiles } from './adapters/shell/files'
import { createShellProfiles } from './adapters/shell/profiles'
import { createShellPlugins } from './adapters/shell/plugins'
import { createShellPermissions } from './adapters/shell/permissions'
import { createShellAgentWriter } from './adapters/shell/agent-writer'
import { createShellProjects } from './adapters/shell/projects'
import { createShellSchedules } from './adapters/shell/schedules'
import { createShellSideThreads } from './adapters/shell/side-threads'
import { createWriteQueue } from './adapters/shell/write-queue'
import { PiClient, piClient, type PiLane } from './adapters/pi/client'
import { createPiModels } from './adapters/pi/models'
import { createPiChat } from './adapters/pi/chat'
import { createLaneChat } from './adapters/pi/lanes'
import { createSessionSync, createShellSessionStore } from './adapters/pi/session-sync'

/** The ports the shell and the screens consume. */
export interface AppData {
  conversations: ConversationsPort
  folders: FoldersPort
  profiles: ProfilesPort
  /** Rewrites an agent's instructions with a model (agent editor). */
  agentWriter: AgentWriterPort
  /** Installed plugins and the user's own skills. */
  plugins: PluginsPort
  /** What the agent may do in each chat without asking. */
  permissions: PermissionsPort
  identity: IdentityPort
  /** Models offered by the agent runtime (pi). */
  models: ModelsPort
  /** Chat turns (run, stop, answer an approval) executed by pi. */
  chat: ChatPort
  /** Chat files (uploads, agent-written files, tool ledger) backing the right dock (Phase 5). */
  files: FilesPort
  /** Project workspaces, each backed by a real folder on the user's computer. */
  projects: ProjectsPort
  /** Automations (scheduled prompts run by the shell with no window open). */
  schedules: SchedulesPort
  /** Threads opened from a passage of an answer; they answer through `chat` like any chat. */
  sideThreads: SideThreadsPort
}

/**
 * Build a fresh set of adapters. In memory mode each call gets its own empty store, so tests stay
 * isolated; the app creates exactly one (inside `DataProvider`).
 */
export function createAppData(): AppData {
  const pi = piClient
  const models = createPiModels(pi)
  // Inside the Tauri shell conversations, folders, agents and files persist through the SQLite index
  // and the chat and agent folders on disk (Phase 6). Outside it (browser preview with `vite`, vitest) there is
  // no shell to call, so the in-memory adapters stand in: same ports, nothing survives a reload.
  if (isTauri()) {
    // One queue for both adapters: moving a chat must not overtake that chat's pending writes.
    const queue = createWriteQueue()
    const conversations = createShellConversations(queue)
    // Up to four pi processes ("lanes"), shared by chats and side threads: `main`, always there, and
    // three side ones started on demand (`lanes.ts` picks one per turn). Each lane has its own
    // client, model selection and session sync, because each pi has its own open session.
    // No `files` dep: upload bytes are already on disk, nothing to mirror for the dock.
    // `session`: one pi session file per chat, switched and realigned before every prompt.
    const chatOn = (lane: PiLane, client = new PiClient(lane)) =>
      createPiChat({
        client,
        conversations,
        models: lane === 'main' ? models : createPiModels(client),
        session: createSessionSync({ client, store: createShellSessionStore(lane) }),
      })
    return {
      conversations,
      folders: createShellFolders(queue),
      profiles: createShellProfiles(),
      agentWriter: createShellAgentWriter(),
      plugins: createShellPlugins(),
      permissions: createShellPermissions(),
      identity: createLocalIdentity(),
      models,
      files: createShellFiles({ conversations }),
      projects: createShellProjects(queue),
      schedules: createShellSchedules(),
      sideThreads: createShellSideThreads(queue),
      chat: createLaneChat({ main: chatOn('main', pi), createSide: (lane) => chatOn(lane), conversations }),
    }
  }
  const store = createMemoryStore()
  const files = createMemoryFiles({ conversations: store.conversations })
  const projects = createMemoryProjects({ conversations: store.conversations })
  // The chat adapter persists both sides of every turn through the conversations port, applies
  // the chosen model/thinking level through the models port and mirrors the turn's upload bytes
  // into the memory files adapter so the dock can list/preview them.
  const chatOn = (client: PiClient, laneModels: ModelsPort) =>
    createPiChat({ client, conversations: store.conversations, models: laneModels, files })
  return {
    conversations: store.conversations,
    folders: store.folders,
    profiles: createMemoryProfiles(),
    agentWriter: createUnavailableAgentWriter(),
    plugins: createMemoryPlugins(),
    permissions: createMemoryPermissions(),
    identity: createLocalIdentity(),
    models,
    files,
    projects,
    schedules: createMemorySchedules({ projects, conversations: store.conversations }),
    sideThreads: store.sideThreads,
    chat: createLaneChat({
      main: chatOn(pi, models),
      createSide: (lane) => {
        const client = new PiClient(lane)
        return chatOn(client, createPiModels(client))
      },
      conversations: store.conversations,
    }),
  }
}
