/**
 * Contract of the "export chat as PDF" feature, kept separate from its dialog.
 *
 * Role: the web chat built the PDF on the AION server (`GET /conversations/{id}/export.pdf`). The
 * desktop has no server and PDF engines such as pymupdf are off-limits (AGPL, see CLAUDE.md), so
 * the exporter is injected: `ExportChatDialog` calls whatever `ChatExporter` the shell provides and
 * the export entry points (chat header button, row menu) are hidden while none is provided.
 * Used by `ExportChatDialog`, `ChatHeader` and `Sidebar`.
 */

/** What the user chose in the dialog, plus locale info the document needs. */
export interface ChatExportOptions {
  /** Include the model reasoning. */
  includeReasoning: boolean
  /** Include the tool calls. */
  includeTools: boolean
  /** UI language (`it` | `en`). */
  lang: string
  /** IANA time zone used to print message times. */
  timeZone: string
}

/** Builds the document of one chat. @throws {@link ChatExportEmptyError} when the chat has no messages. */
export type ChatExporter = (conversationId: string, options: ChatExportOptions, signal: AbortSignal) => Promise<Blob>

/** The chat has nothing to export; the dialog shows a dedicated message instead of a generic error. */
export class ChatExportEmptyError extends Error {
  constructor() {
    super('chat_export_empty')
    this.name = 'ChatExportEmptyError'
  }
}
