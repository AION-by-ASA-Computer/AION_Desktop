/**
 * Port `files`: files of a chat (uploads and files written by the agent) and the tool ledger.
 *
 * Role: replaces the vendor session-file calls (`listSessionUploads`, `listSessionFilesSubdir`,
 * `uploadSessionFileWithProgress`, `sessionDownloadUrl`, `fetchKhubFileContent`,
 * `fetchToolLedger`). Feeds the composer's attachments and the dock's artifacts/preview panels.
 * Implementations: Tauri shell (`adapters/shell/files.ts`, files in `files/<conversation>/` on
 * disk) and in-memory (`adapters/store/files.ts`, browser preview and tests).
 * Interfaces only: no behaviour here.
 */
import type { AttachmentRef, SessionFileRow, ToolLedgerEntry } from '@/domain/entities'

/** Port `files`. */
export interface FilesPort {
  /** Files the user uploaded to the chat. */
  listUploads(conversationId: string): Promise<AttachmentRef[]>
  /**
   * Files under one sub-folder of the chat. v1 supports `uploads/` (from the persisted user
   * attachments) and `workspace/` (shell: the files on disk; memory fallback: derived from the
   * agent's write-tool segments, since the path is only in the tool input).
   * Unknown subdirs return an empty list.
   */
  listFiles(conversationId: string, subdir: string): Promise<SessionFileRow[]>
  /**
   * Upload one file to the chat.
   *
   * @param onProgress called with the fraction (0..1) sent so far
   * @returns the stored reference to attach to the turn
   */
  upload(conversationId: string, file: File, onProgress?: (fraction: number) => void): Promise<AttachmentRef>
  /**
   * URL the WebView can use to download or preview a file of the chat, or null when the file is
   * not stored byte-wise (memory fallback: workspace files are listed from the tool ledger only).
   * Callers must handle null by disabling download/preview.
   */
  downloadUrl(conversationId: string, relativePath: string): string | null
  /** Text content of a file of the chat (preview of text/markdown files). */
  readText(conversationId: string, relativePath: string): Promise<string>
  /**
   * Raw bytes of a file of the chat (PDF preview), or null when no bytes are stored for that path.
   * v1 stores bytes for uploads only (docs/piano-fase-5-dock.md T2).
   */
  readBytes(conversationId: string, relativePath: string): Promise<Uint8Array | null>
  /**
   * What the agent read/wrote during the chat, oldest first. Derived from the persisted timeline
   * tool segments (no server table on the desktop). The memory adapter also builds
   * `listFiles('workspace/')` from it; the dock panel consumes it (docs/piano-fase-5-dock.md T2).
   */
  toolLedger(conversationId: string): Promise<ToolLedgerEntry[]>
}
