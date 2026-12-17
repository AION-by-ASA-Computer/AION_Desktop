/**
 * Port `permissions`: the permission mode of a chat and what is enabled in it.
 *
 * Role: the UI side of `src-tauri/src/permissions/commands.rs`: the mode of the chat and the folders the user
 * attaches to it. Every operation resolves with the new state, so callers never have to guess it. The questions raised while the agent works do not pass here: they are
 * cards of the running turn (`chat` port). Used by `useChatPermissions`.
 */
import type { ChatPermissions, PermissionMode } from '@/domain/permissions'

/** Error code carried by {@link PermissionError}; the same codes as `src-tauri/src/permissions/`. */
export type PermissionErrorCode =
  /** The picked place always asks (app data, credentials, `.env`…), so it cannot be attached. */
  | 'protected_path'
  /** The home or the root of a disk: attached, it would open almost the whole computer in Auto. */
  | 'folder_too_wide'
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
   * Let the user pick a folder with the system's dialog and attach it to the chat: the agent works on the
   * original, may read it, and writes in it according to the mode. The UI never passes a path.
   *
   * @returns null when the dialog was closed without choosing
   * @throws PermissionError `protected_path`, `folder_too_wide`
   */
  attachFolder(conversationId: string): Promise<ChatPermissions | null>
  /** Take an attached folder back (the grant `id` of its chip), with the card answers about what is inside it. */
  detachFolder(conversationId: string, grantId: string): Promise<ChatPermissions>
  /**
   * Be told when a chat changes from elsewhere (an answer on a card, an uninstalled plugin).
   *
   * @returns the function that stops it
   */
  subscribe(onChange: (conversationId: string) => void): () => void
}
