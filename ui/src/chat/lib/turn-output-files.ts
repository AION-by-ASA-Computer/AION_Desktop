/**
 * Attaches to each assistant message the output files its turn produced, so the chat shows a
 * file card (`GeneratedFileCard`) under the answer.
 *
 * Why: the card used to appear only for files the agent wrote with its own `write`/`edit` tools
 * (artifact segments). A Word/Excel/PDF made by a script the agent runs (`bash` →
 * `python make_docx.py`) has no tool call naming it, so it got no card. Nothing records which turn
 * created such a file, so the turn is inferred from the file's modification time: a file belongs to
 * the assistant message whose turn window (previous message → message stored at turn end)
 * contains its mtime. A file modified again in a later turn moves to that turn (the card follows
 * the latest version).
 *
 * A document put in place with `apply_file` has its own card (`AppliedDocuments`): the generated file it came
 * from gets none, and is attached to that card instead (`documentPreviews`) so it can be read in the dock.
 *
 * Used by: `chat/ChatView.tsx`, on the stored messages before they reach `MessageList`, which
 * renders `generatedFiles` in `AssistantMessage`.
 */
import { appliedDocuments, type AppliedDocument } from '@/chat/lib/applied-documents'
import type { ChatMessage, DocumentPreview } from '@/chat/lib/chat-message'
import { displaySegments } from '@/chat/lib/chat-message'
import { findWorkspaceFile, isOutsidePath, pathKey, samePath } from '@/chat/lib/workspace-path'
import type { SessionFileRow } from '@/domain/entities'
import { sessionFileKind } from '@/lib/session-file-paths'

/**
 * Slack after the stored time of the assistant message: the message is written when the turn
 * settles, a few ms after the last tool finished, but file systems may round mtimes up (e.g. to the
 * second on some volumes).
 */
const END_SLACK_MS = 5_000

/** Parses an ISO timestamp, NaN when missing or invalid. */
function timeOf(iso?: string): number {
  return iso ? Date.parse(iso) : Number.NaN
}

/**
 * The chat file that shows the content of an applied document in the dock, if there is one. The document
 * itself is preferred, but it is a chat file only in a project; otherwise the generated file, which has the
 * same content. An absolute destination is not looked up: a user's `Desktop/a.docx` would be mistaken for the
 * `a.docx` of the working folder.
 */
function previewOf(doc: AppliedDocument, listed: readonly string[]): DocumentPreview | undefined {
  const own = isOutsidePath(doc.path) ? undefined : findWorkspaceFile(doc.path, listed)
  if (own) return { rp: own, isDocument: true }
  const source = doc.source ? findWorkspaceFile(doc.source, listed) : undefined
  return source ? { rp: source, isDocument: false } : undefined
}

/**
 * Returns `messages` with `generatedFiles` filled on the assistant messages whose turn produced an
 * output file of the chat workspace, and `documentPreviews` on those that applied a document (see the
 * module header). Messages without either are
 * returned unchanged (same object), so memoized rows do not re-render.
 *
 * @param messages the chat feed, oldest first
 * @param files the chat's session files; only `workspace/` rows with `modified_ms` are considered
 *   (uploads are the user's, and the in-memory adapter has no mtimes)
 */
export function attachTurnOutputFiles(messages: ChatMessage[], files: SessionFileRow[]): ChatMessage[] {
  // Outputs the agent wrote, with a known mtime (scripts and data files stay in the "Script" folder).
  const outputs = files.filter(
    (f): f is SessionFileRow & { relative_path: string; modified_ms: number } =>
      typeof f.modified_ms === 'number' &&
      Boolean(f.relative_path?.startsWith('workspace/')) &&
      sessionFileKind(f.relative_path || '') === 'output',
  )
  const listed = files.flatMap((f) => (f.relative_path?.startsWith('workspace/') ? [f.relative_path] : []))
  if (listed.length === 0) return messages
  let changed = false

  const result = messages.map((stored, i) => {
    if (stored.role !== 'assistant' || i === 0) return stored
    const segments = displaySegments(stored)
    const documents = appliedDocuments(segments)
    const previews = documents.flatMap((d) => {
      const preview = previewOf(d, listed)
      return preview ? [[d.id, preview] as const] : []
    })
    const m = previews.length > 0 ? { ...stored, documentPreviews: Object.fromEntries(previews) } : stored
    changed ||= m !== stored
    // Turn window: from the message before (the user's prompt) to when this answer was stored.
    const start = timeOf(messages[i - 1].createdAt)
    const end = timeOf(m.completedAt ?? m.createdAt)
    if (Number.isNaN(start) || Number.isNaN(end)) return m

    // Files that already have a card in this message: its artifact segments, its applied documents (both the
    // file they came from and, in a project, the document itself) and earlier entries.
    const shown = [
      ...documents.flatMap((d) => [d.path, d.source].filter(Boolean).map(pathKey)),
      ...segments.flatMap((s) => (s.kind === 'artifact' && s.savedPath ? [pathKey(s.savedPath)] : [])),
      ...(m.generatedFiles ?? []).map((f) => pathKey(f.rp)),
    ]
    const added = outputs
      .filter((f) => f.modified_ms > start && f.modified_ms <= end + END_SLACK_MS)
      .filter((f) => !shown.some((k) => samePath(k, pathKey(f.relative_path))))
      .map((f) => ({ rp: f.relative_path, label: f.name || f.relative_path.split('/').pop() || f.relative_path }))
    if (added.length === 0) return m
    changed = true
    return { ...m, generatedFiles: [...(m.generatedFiles ?? []), ...added] }
  })
  return changed ? result : messages
}
