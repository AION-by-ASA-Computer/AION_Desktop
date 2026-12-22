/**
 * Compatibility surface for the components ported from the AION web chat-ui.
 *
 * Role: the vendor components import a handful of types/constants/helpers from the web app's HTTP
 * client (`lib/api/aion`). The desktop has no HTTP client (everything goes through the ports in
 * `@/data/*`), so this module re-exports the equivalent domain types and provides the few runtime
 * helpers the components still call, keeping the copied files unchanged apart from one import path.
 * Used by: the copied chat components under `chat/components` and `chat/lib`.
 */
import type {
  ChatHistoryArtifact,
  ChatHistoryMessage,
  ChatHistoryStep,
  MessageBranchInfo,
  ProfileRow,
} from '@/domain/entities'

export type { ChatHistoryArtifact, ChatHistoryMessage, ChatHistoryStep, MessageBranchInfo, ProfileRow }

/** Slug meaning "no explicit model: let the agent runtime pick its default". */
export const DEFAULT_LLM_PROVIDER = '__default__'

/** Result of re-reading a conversation's history (the shape the transcript merge expects). */
export type ConversationHistoryResult =
  | { ok: true; messages: ChatHistoryMessage[] }
  | { ok: false; status: number; error: string }

/** Resolver installed by the chat view from `FilesPort.downloadUrl` (null = no files adapter). */
type DownloadUrlResolver = (conversationId: string, relativePath: string) => string | null

let downloadUrlResolver: DownloadUrlResolver | null = null

/**
 * Install (or clear) the function that turns a generated file's relative path into a URL. Called
 * once by the chat view with the files port; until then (or when no adapter exists) links resolve
 * to `#` so the cards render but do not navigate.
 */
export function setSessionDownloadUrlResolver(resolver: DownloadUrlResolver | null): void {
  downloadUrlResolver = resolver
}

/**
 * URL to download/preview a file produced in a conversation's workspace, or null when the file has
 * no retrievable bytes (shell adapter: chat not primed yet; memory fallback: no storage).
 * The third argument (auth token in the web app) is accepted and ignored: the desktop has no tokens.
 */
export function sessionDownloadUrl(sessionId: string, relativePath: string, _token?: string | null): string | null {
  return downloadUrlResolver?.(sessionId, relativePath) ?? null
}

/** Native "save a copy" installed by the chat view from `FilesPort.saveCopy` (null = not available). */
type SaveCopyHandler = (conversationId: string, relativePath: string) => Promise<string | null>

let saveCopyHandler: SaveCopyHandler | null = null

/**
 * Install (or clear) the native save used by the "Scarica" buttons of the chat (code artifact
 * blocks). Desktop addition: the WebView ignores `<a download>` / `target="_blank"` on file URLs,
 * so those buttons do nothing unless they go through the shell's save dialog.
 */
export function setSessionSaveCopyHandler(handler: SaveCopyHandler | null): void {
  saveCopyHandler = handler
}

/**
 * Save handler for one file of a conversation, or null when there is no native save (browser
 * preview: callers keep their plain link). Errors are swallowed: the dialog is the only feedback.
 */
export function sessionSaveCopy(conversationId: string, relativePath: string): (() => void) | null {
  const handler = saveCopyHandler
  if (!handler) return null
  return () => void handler(conversationId, relativePath).catch(() => {})
}

/** Native "open the file" installed by the chat view from `FilesPort.openExternal` (null = not available). */
type OpenFileHandler = (conversationId: string, relativePath: string) => Promise<void>

let openFileHandler: OpenFileHandler | null = null

/** Install (or clear) the opener used by the "Apri" button of the chat's file cards. */
export function setSessionOpenFileHandler(handler: OpenFileHandler | null): void {
  openFileHandler = handler
}

/**
 * "Apri" action for one file of a conversation, or null when there is no native open (browser
 * preview: the card keeps a plain download link). Rejects when the file cannot be found or shown.
 */
export function sessionOpenFile(conversationId: string, relativePath: string): (() => Promise<void>) | null {
  const handler = openFileHandler
  if (!handler) return null
  return () => handler(conversationId, relativePath)
}
