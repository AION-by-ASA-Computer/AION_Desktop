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
 * Used by: `AppliedDocuments` (the cards), `turn-output-files.ts` and `TurnTimeline` (which leave out the
 * separate card of the generated file: it is the same document).
 */
import { pathKey } from '@/chat/lib/workspace-path'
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
  /** The generated file in the working folder that was put there, as the agent named it; '' when unknown. */
  source: string
  /** `created` (a new file), `replaced` (after a backup) or `copy` (`Name (1).ext`, original untouched). */
  mode: 'created' | 'replaced' | 'copy'
  /** Id for the download card; absent in results written before it existed. */
  documentId?: string
  /** What the agent says it changed. */
  summary: string
  /** Set when the original was replaced and saved; absent for a copy saved next to it. */
  backupId?: string
}

/**
 * One document applied twice in a turn (the agent corrected its own work) is still one document for the user:
 * the later call says what is on disk now, the first one what was there before the turn.
 */
function mergeRepeated(first: AppliedDocument, later: AppliedDocument): AppliedDocument {
  const { backupId: laterBackup, ...rest } = later
  // Created in this turn: the later backup only holds the agent's earlier version, not an original.
  if (first.mode === 'created') return { ...rest, mode: 'created' }
  const backupId = first.backupId ?? laterBackup
  return { ...rest, ...(backupId ? { backupId } : {}) }
}

/**
 * The documents written by the successful `apply_file` calls of `segments`, one entry per file, in order.
 * Failed or running calls are left out.
 */
export function appliedDocuments(segments: readonly TurnSegment[]): AppliedDocument[] {
  const out: AppliedDocument[] = []
  for (const seg of segments) {
    if (seg.kind !== 'tool' || seg.name !== APPLY_TOOL || seg.status !== 'done' || seg.isError) continue
    const input = (seg.input ?? {}) as { source?: unknown; destination?: unknown; summary?: unknown }
    if (typeof input.destination !== 'string') continue
    const text = seg.output ?? ''
    const backupId = BACKUP_LINE.exec(text)?.[1]
    const documentId = DOCUMENT_LINE.exec(text)?.[1]
    const copyPath = COPY_LINE.exec(text)?.[1]
    const doc: AppliedDocument = {
      id: seg.id,
      path: copyPath ?? input.destination,
      source: typeof input.source === 'string' ? input.source : '',
      mode: copyPath !== undefined ? 'copy' : backupId || !CREATED_LINE.test(text) ? 'replaced' : 'created',
      summary: typeof input.summary === 'string' ? input.summary : '',
      ...(documentId ? { documentId } : {}),
      ...(backupId ? { backupId } : {}),
    }
    const known = out.findIndex((d) => pathKey(d.path) === pathKey(doc.path))
    if (known < 0) out.push(doc)
    else out[known] = mergeRepeated(out[known], doc)
  }
  return out
}
