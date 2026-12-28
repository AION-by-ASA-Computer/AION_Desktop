/**
 * `projects` port on the Tauri shell (`src-tauri/src/projects/`): the index rows in SQLite, the folder
 * on the user's disk.
 *
 * Role: thin wrapper over `ipc.ts`. Every rule (names, folder checks, the `.aion/` layout, the PDF
 * extraction queue) lives in Rust; failures arrive as {@link ProjectError} thanks to the error mapping
 * in `ipc.ts`. Mutations announce themselves with {@link notifyProjectsChanged} so the sidebar
 * and an open project page refresh at once.
 */
import { notifyProjectsChanged, type ProjectsPort } from '@/data/projects'
import * as ipc from './ipc'
import { createWriteQueue, type WriteQueue } from './write-queue'

/** Resolves `promise`, then announces the change (only on success). */
async function announced<T>(promise: Promise<T>): Promise<T> {
  const out = await promise
  notifyProjectsChanged()
  return out
}

/**
 * Create the shell-backed projects port. Pass the conversations adapter's queue: moving a chat must not
 * overtake that chat's pending message writes (same reason as `createShellFolders`).
 */
export function createShellProjects(queue: WriteQueue = createWriteQueue()): ProjectsPort {
  return {
    list: () => ipc.projectList(),
    get: (slug) => ipc.projectGet(slug),
    defaultLocation: (name) => ipc.projectDefaultLocation(name),
    pickFolder: async () => {
      const pick = await ipc.projectPickFolder()
      return pick ? { pickId: pick.pick_id, path: pick.path } : null
    },
    create: (input) => announced(ipc.projectCreate(input.name, input.description ?? null, input.pickId ?? null, input.color ?? null)),
    update: (slug, patch) => announced(ipc.projectUpdate(slug, patch.name ?? null, patch.description ?? null, patch.color ?? null)),
    relink: (slug, pickId) => announced(ipc.projectRelink(slug, pickId)),
    delete: (slug) => announced(ipc.projectDelete(slug)),
    getInstructions: (slug) => ipc.projectSoulGet(slug),
    saveInstructions: (slug, content) => announced(ipc.projectSoulPut(slug, content)),
    scan: (slug) => ipc.projectScan(slug),
    upload: (slug, name, bytes, dir) => ipc.projectFilesUpload(slug, name, bytes, dir),
    reveal: (slug, path) => ipc.projectReveal(slug, path ?? null),
    conversations: (slug, folderId) => ipc.projectConversations(slug, folderId ?? null),
    createConversation: (slug, id, profile) => ipc.projectConvCreate(slug, id, profile ?? null),
    folders: (slug) => ipc.projectFolderList(slug),
    createFolder: (slug, name) => ipc.projectFolderCreate(slug, name),
    // Renaming, deleting and moving reuse the classic folder commands: the shell keeps every folder in
    // its own scope (a project's folders and the sidebar's never mix), so `slug` is not needed there.
    updateFolder: (_slug, folderId, patch) => ipc.folderUpdate(folderId, patch),
    deleteFolder: (_slug, folderId) => ipc.folderDelete(folderId),
    moveConversation: (_slug, conversationId, folderId) => queue.run(conversationId, () => ipc.folderMove(conversationId, folderId)),
  }
}
