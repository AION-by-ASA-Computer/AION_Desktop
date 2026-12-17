/**
 * Port `permissions`: the permission mode of a chat and what is enabled in it.
 *
 * Role: the UI side of `src-tauri/src/permissions/commands.rs`. Every operation resolves with the new state,
 * so callers never have to guess it. The questions raised while the agent works do not pass here: they are
 * cards of the running turn (`chat` port). Used by `useChatPermissions`.
 */
import type { ChatPermissions, PathAccess, PermissionMode } from '@/domain/permissions'

/** Error code carried by {@link PermissionError}; the same codes as `src-tauri/src/permissions/`. */
export type PermissionErrorCode =
  /** The picked place always asks (app data, credentials, `.env`…), so it cannot be enabled. */
  | 'protected_path'
  /** pi did not load the extension that asks before running tools: no message may be sent. */
  | 'permissions_unavailable'

/** Failure the UI can explain. */
export class PermissionError extends Error {
  readonly code: PermissionErrorCode
  constructor(code: PermissionErrorCode) {
    super(code)
    this.name = 'PermissionError'
    this.code = code
  }
}

/** Port `permissions`. */
export interface PermissionsPort {
  get(conversationId: string): Promise<ChatPermissions>
  /** It also counts for a turn in progress, from the next tool call. */
  setMode(conversationId: string, mode: PermissionMode): Promise<ChatPermissions>
  /**
   * Let the user pick a folder or a file with the system's dialog and enable it. The UI never passes a path.
   *
   * @returns null when the dialog was closed without choosing
   * @throws PermissionError `protected_path`
   */
  addPath(conversationId: string, directory: boolean, access: PathAccess): Promise<ChatPermissions | null>
  revoke(conversationId: string, grantId: string): Promise<ChatPermissions>
  /**
   * Be told when a chat changes from elsewhere (an answer on a card, an uninstalled plugin).
   *
   * @returns the function that stops it
   */
  subscribe(onChange: (conversationId: string) => void): () => void
}
