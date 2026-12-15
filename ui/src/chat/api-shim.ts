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
 * no retrievable bytes (workspace files listed from the tool ledger, no storage until Phase 6).
 * The third argument (auth token in the web app) is accepted and ignored: the desktop has no tokens.
 */
export function sessionDownloadUrl(sessionId: string, relativePath: string, _token?: string | null): string | null {
  return downloadUrlResolver?.(sessionId, relativePath) ?? null
}
