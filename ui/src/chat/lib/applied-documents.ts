/**
 * Finds, in the segments of a turn, the documents the agent wrote with `apply_file`
 * (`pi/extensions/aion-permissions.ts`), so the chat can show a card to download each one and, for a
 * replaced file, "Ripristina originale".
 *
 * The ids travel in the text of the tool result, the lines `Document id: <32 hex>` and
 * `Backup id: <32 hex>` written by the extension (`DOCUMENT_LINE`, `BACKUP_LINE` there: keep them in
 * step). They are not secrets: the shell serves a document or a backup only to the chat that made it
 * (`documents/commands.rs`). Results written before the ids existed still list the document, with
 * no download.
 *
 * Used by: `AppliedDocuments`.
 */
import type { TurnSegment } from '@/domain/sse/types'

/** Name of the tool, as pi reports it. */
export const APPLY_TOOL = 'apply_file'

/** The id the shell gives a backup: a UUID without dashes. */
const BACKUP_LINE = /^Backup id: ([0-9a-f]{32})$/m
const DOCUMENT_LINE = /^Document id: ([0-9a-f]{32})$/m
/** First line of a new file's result: "Created <path> (it did not exist before)." */
const CREATED_LINE = /^Created .+ \(it did not exist before\)\.$/m
/** First line of the result when the user chose "Salva come copia": names the copy written. */
const COPY_LINE = /^Saved as a copy: (.+)\. The original was left unchanged\.$/m

/** One document the agent changed in this turn. */
export interface AppliedDocument {
  /** Id of the tool call, a stable React key. */
  id: string
  /** The user's file, as the agent named it, or the copy written next to it. */
  path: string
  /** `created` (a new file), `replaced` (after a backup) or `copy` (`Name (1).ext`, original untouched). */
  mode: 'created' | 'replaced' | 'copy'
  /** Id for the download card; absent in results written before it existed. */
  documentId?: string
  /** What the agent says it changed. */
  summary: string
  /** Set when the original was replaced and saved; absent for a copy saved next to it. */
  backupId?: string
}

/** The successful `apply_file` calls of `segments`, in order. Failed or running ones are left out. */
export function appliedDocuments(segments: readonly TurnSegment[]): AppliedDocument[] {
  const out: AppliedDocument[] = []
  for (const seg of segments) {
    if (seg.kind !== 'tool' || seg.name !== APPLY_TOOL || seg.status !== 'done' || seg.isError) continue
    const input = (seg.input ?? {}) as { destination?: unknown; summary?: unknown }
    if (typeof input.destination !== 'string') continue
    const text = seg.output ?? ''
    const backupId = BACKUP_LINE.exec(text)?.[1]
    const documentId = DOCUMENT_LINE.exec(text)?.[1]
    const copyPath = COPY_LINE.exec(text)?.[1]
    out.push({
      id: seg.id,
      path: copyPath ?? input.destination,
      mode: copyPath !== undefined ? 'copy' : backupId || !CREATED_LINE.test(text) ? 'replaced' : 'created',
      summary: typeof input.summary === 'string' ? input.summary : '',
      ...(documentId ? { documentId } : {}),
      ...(backupId ? { backupId } : {}),
    })
  }
  return out
}
