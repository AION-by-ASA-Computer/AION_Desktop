/**
 * Port `files`: files of a chat (uploads and files written by the agent) and the tool ledger.
 *
 * Role: replaces the vendor session-file calls (`listSessionUploads`, `listSessionFilesSubdir`,
 * `uploadSessionFileWithProgress`, `sessionDownloadUrl`, `fetchKhubFileContent`,
 * `fetchToolLedger`). Feeds the composer's attachments and the dock's artifacts/preview panels.
 * Files live in `files/<conversation>/` managed by the Tauri shell (Phase 6).
 * Interfaces only: no behaviour here.
 */
import type { AttachmentRef, SessionFileRow, ToolLedgerEntry } from '@/domain/entities'

/** Port `files`. */
export interface FilesPort {
  /** Files the user uploaded to the chat. */
  listUploads(conversationId: string): Promise<AttachmentRef[]>
  /** Files under one sub-folder of the chat (for example the agent's `outputs/`). */
  listFiles(conversationId: string, subdir: string): Promise<SessionFileRow[]>
  /**
   * Upload one file to the chat.
   *
   * @param onProgress called with the fraction (0..1) sent so far
   * @returns the stored reference to attach to the turn
   */
  upload(conversationId: string, file: File, onProgress?: (fraction: number) => void): Promise<AttachmentRef>
  /** URL the WebView can use to download or preview a file of the chat. */
  downloadUrl(conversationId: string, relativePath: string): string
  /** Text content of a file of the chat (preview of text/markdown files). */
  readText(conversationId: string, relativePath: string): Promise<string>
  /** What the agent read/wrote during the chat, oldest first. */
  toolLedger(conversationId: string): Promise<ToolLedgerEntry[]>
}
