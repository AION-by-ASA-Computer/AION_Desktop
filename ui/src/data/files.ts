/**
 * Port `files`: files of a chat (uploads and files written by the agent) and the tool ledger.
 *
 * Role: replaces the vendor session-file calls (`listSessionUploads`, `listSessionFilesSubdir`,
 * `uploadSessionFileWithProgress`, `sessionDownloadUrl`, `fetchKhubFileContent`,
 * `fetchToolLedger`). Feeds the composer's attachments and the dock's artifacts/preview panels.
 * Implementations: Tauri shell (`adapters/shell/files.ts`, files in `sessions/<root>/` on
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
   * Open a file of the chat with the OS default application ("Apri": chat file card and dock
   * preview), so it can be edited in Word/Excel/PowerPoint/Preview. A file that cannot be opened is
   * shown selected in Finder / File Explorer instead; executables and scripts are never run
   * (src-tauri/src/files.rs `OPEN_EXTERNAL_EXT`).
   * Null when the adapter cannot open files (memory fallback: nothing on disk), so the UI hides
   * the action.
   */
  openExternal: ((conversationId: string, relativePath: string) => Promise<void>) | null
  /**
   * File system paths written in chat messages (the agent often quotes full paths): find which ones
   * exist and show them in Finder / File Explorer. Not limited to the chat's files, because showing
   * an item never opens or runs it (src-tauri/src/files.rs `local_path_reveal`).
   * Null when the adapter has no file system (memory fallback): paths then stay plain text.
   */
  localPaths: {
    /** For each text starting like a path, its longest existing prefix, or null. */
    resolve(candidates: string[]): Promise<(string | null)[]>
    /** Show the file or folder selected in its parent. Rejects when it no longer exists. */
    reveal(path: string): Promise<void>
  } | null
  /**
   * Save a copy of a file of the chat where the user picks (native save dialog, dock "Scarica").
   * Needed because the desktop WebView ignores `<a download>` links. Resolves to the chosen path,
   * or null when the user closed the dialog.
   * Null when the adapter has no native dialog (memory fallback / browser preview): the UI then
   * falls back to a plain `<a download>` link on `downloadUrl`, which a real browser honours.
   */
  saveCopy: ((conversationId: string, relativePath: string) => Promise<string | null>) | null
  /**
   * Save a PDF made by the app (exported chat) where the user picks, through the same native dialog as
   * `saveCopy`. Resolves to the chosen path, or null when the user closed the dialog.
   * Null when the adapter has no native dialog: the UI then uses a plain `<a download>` link.
   */
  savePdf: ((name: string, bytes: Uint8Array) => Promise<string | null>) | null
  /**
   * What the agent read/wrote during the chat, oldest first. Derived from the persisted timeline
   * tool segments (no server table on the desktop). The memory adapter also builds
   * `listFiles('workspace/')` from it; the dock panel consumes it (docs/piano-fase-5-dock.md T2).
   */
  toolLedger(conversationId: string): Promise<ToolLedgerEntry[]>
}
