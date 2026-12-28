/**
 * `permissions` port on the Tauri shell (`src-tauri/src/permissions/commands.rs`).
 *
 * Role: thin wrapper over `ipc.ts`, plus the event the shell sends at every change. Used by the composition
 * root.
 */
import { listen } from '@tauri-apps/api/event'

import type { PermissionsPort } from '@/data/permissions'
import * as ipc from './ipc'
import { streamWriterText } from './writer-stream'

/** Event sent by the shell after any change; its payload is the id of the chat (`CHANGED_EVENT` in Rust). */
const CHANGED_EVENT = 'permissions://changed'

/** Create the shell-backed permissions port. */
export function createShellPermissions(): PermissionsPort {
  return {
    get: ipc.permissionsGet,
    setMode: ipc.permissionsSetMode,
    attachFolder: ipc.permissionsAttachFolder,
    detachFolder: ipc.permissionsDetachFolder,
    explainCommand: (input, options) =>
      streamWriterText((id, events) => ipc.permissionExplain(id, input, events), ipc.permissionExplainCancel, options),
    subscribe(onChange) {
      // `listen` is asynchronous: a caller that stops before it is ready must still end up unsubscribed.
      const unlisten = listen<string>(CHANGED_EVENT, ({ payload }) => onChange(payload))
      return () => void unlisten.then((stop) => stop()).catch(() => {})
    },
  }
}
