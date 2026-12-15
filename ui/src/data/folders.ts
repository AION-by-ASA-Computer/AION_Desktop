/**
 * Port `folders`: sidebar folders and moving chats between them.
 *
 * Role: replaces the vendor calls `listChatFolders`, `createChatFolder`, `updateChatFolder`,
 * `deleteChatFolder` and `moveConversationToFolder`. Used by the sidebar (`use-chat-folders`,
 * Phase 3). Folders are purely organisational and live in the same index as the conversations.
 * Interfaces only: no behaviour here.
 */
import type { ChatFolder } from '@/domain/entities'

/** Error code carried by {@link FolderError} (same codes the vendor UI maps to messages). */
export type FolderErrorCode = 'folder_name_taken' | 'folder_name_required' | 'folder_name_too_long' | 'folder_limit_reached' | 'folder_not_found'

/** Failure of a folder mutation. */
export class FolderError extends Error {
  /** Machine-readable reason, so the UI can show a translated message. */
  readonly code: FolderErrorCode
  constructor(code: FolderErrorCode) {
    super(code)
    this.name = 'FolderError'
    this.code = code
  }
}

/** Port `folders`. */
export interface FoldersPort {
  /** All folders in sidebar order. */
  list(): Promise<ChatFolder[]>
  /** @throws FolderError when the name is empty or already used */
  create(name: string): Promise<ChatFolder>
  /**
   * Rename and/or reorder a folder.
   *
   * @throws FolderError when the folder is unknown or the new name is empty/used
   */
  update(folderId: string, patch: { name?: string; position?: number }): Promise<ChatFolder>
  /** Delete a folder; its chats go back to "Recent" (they are never deleted). */
  delete(folderId: string): Promise<void>
  /** Move a chat into a folder, or out of any folder with `null`. */
  moveConversation(conversationId: string, folderId: string | null): Promise<void>
}
