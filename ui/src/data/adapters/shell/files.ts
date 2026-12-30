/**
 * `files` port on the Tauri shell: chat files stored on disk by `src-tauri/src/files.rs`.
 *
 * Role: uploads, listings and reads go through `ipc.ts`; previews/downloads use the asset protocol
 * (`convertFileSrc` on `<data dir>/sessions/<session_dir>/<relative path>`, where the path starts with
 * `uploads/` or `workspace/`; scope `$APPDATA/sessions/*\/uploads/**` and `.../workspace/**`, so the
 * WebView never reaches the `.pi/` JSONL contexts),
 * which needs no IPC round trip and therefore fits the synchronous `downloadUrl` of the port.
 * `toolLedger` stays derived from the stored transcript (shared with the memory adapter).
 *
 * `session_dir`: branches share the folder of their ROOT chat (`sessions/<root>/`), so the folder
 * name is the root conversation id, not the id of the chat being viewed. It is read once per conversation
 * from the index (`conv_get`) and cached; async methods prime the cache, so by the time the UI
 * calls the synchronous `downloadUrl` (after listing the files) the folder is known. The data dir
 * is read once from `app_paths` at the same moment.
 *
 * Project chats: their `workspace/` is the project folder on the user's disk (`project_root` of
 * the summary, cached with the session folder), so `workspace/<rest>` previews point at
 * `<project_root>/<rest>`. The shell adds each project folder to the asset-protocol scope at
 * runtime (`projects::commands::allow_preview`), never its `.aion/` metadata.
 */
import { convertFileSrc } from '@tauri-apps/api/core'
import type { AttachmentRef } from '@/domain/entities'
import type { ConversationsPort } from '@/data/conversations'
import type { FilesPort } from '@/data/files'
import { buildToolLedger } from '../shared/tool-ledger'
import * as ipc from './ipc'

/** Dependencies of {@link createShellFiles}. */
export interface ShellFilesDeps {
  /** History source for the tool ledger. */
  conversations: Pick<ConversationsPort, 'history'>
}

/** Create the shell-backed files port. */
export function createShellFiles(deps: ShellFilesDeps): FilesPort {
  let dataDir: string | null = null
  const sessionDirs = new Map<string, string>()
  /** Project folder of a chat of a project (absent for ordinary chats). */
  const projectRoots = new Map<string, string>()

  /** Load (once) the data dir and the `session_dir` of the conversation so `downloadUrl` can work. */
  async function prime(conversationId: string): Promise<void> {
    if (dataDir === null) dataDir = (await ipc.appPaths()).data_dir
    if (!sessionDirs.has(conversationId)) {
      const summary = await ipc.convGet(conversationId)
      // A chat with no row yet (upload before the first message) uses its own id, as the shell does.
      sessionDirs.set(conversationId, summary?.root_conversation_id ?? conversationId)
      if (summary?.project_root) projectRoots.set(conversationId, summary.project_root)
    }
  }

  /** Prime without ever failing the caller: a missing URL only disables preview/download. */
  const primeQuietly = (conversationId: string) => prime(conversationId).catch(() => {})

  return {
    async listUploads(conversationId) {
      await primeQuietly(conversationId)
      const rows = await ipc.filesList(conversationId, 'uploads')
      return rows.map((r): AttachmentRef => ({ relative_path: r.relative_path ?? '', original_name: r.name, mime: r.mime }))
    },

    async listFiles(conversationId, subdir) {
      await primeQuietly(conversationId)
      return ipc.filesList(conversationId, subdir)
    },

    async upload(conversationId, file, onProgress) {
      onProgress?.(0)
      const bytes = new Uint8Array(await file.arrayBuffer())
      // `invoke` gives no progress events: the whole file is one IPC call, so progress is 0 → 1.
      const ref = await ipc.filesUpload(conversationId, file.name, file.type, bytes)
      onProgress?.(1)
      await primeQuietly(conversationId)
      return ref
    },

    downloadUrl(conversationId, relativePath) {
      const dir = sessionDirs.get(conversationId)
      // Not primed yet (nothing listed/uploaded for this chat in this session): disable the action.
      if (dataDir === null || !dir) return null
      // A project chat's files written by the agent live in the project folder, not in `sessions/`.
      const projectRoot = projectRoots.get(conversationId)
      if (projectRoot && relativePath.startsWith('workspace/')) {
        return convertFileSrc(`${projectRoot}/${relativePath.slice('workspace/'.length)}`)
      }
      return convertFileSrc(`${dataDir}/sessions/${dir}/${relativePath}`)
    },

    async readText(conversationId, relativePath) {
      return new TextDecoder().decode(await ipc.filesRead(conversationId, relativePath))
    },

    async readBytes(conversationId, relativePath) {
      try {
        return await ipc.filesRead(conversationId, relativePath)
      } catch (err) {
        // A missing file is a normal answer of the port ("no bytes"); other failures are real.
        if (err instanceof ipc.ShellCommandError && err.code === 'not_found') return null
        throw err
      }
    },

    // The shell resolves and checks the path itself (same boundary as `files_read`).
    openExternal: (conversationId, relativePath) => ipc.filesOpenExternal(conversationId, relativePath),

    localPaths: { resolve: ipc.localPathsResolve, reveal: ipc.localPathReveal },

    // Native save dialog: the WebView ignores `<a download>` (same path checks as `files_read`).
    saveCopy: (conversationId, relativePath) => ipc.filesSaveCopy(conversationId, relativePath),
    savePdf: (name, bytes) => ipc.filesSavePdf(name, bytes),

    async toolLedger(conversationId) {
      return buildToolLedger(await deps.conversations.history(conversationId))
    },
  }
}
