/**
 * Cards, at the end of a turn, of the documents the agent created or changed with `apply_file`.
 *
 * Role: each card is one long button that says which file it is (type, name), where it is (its
 * folder) and, on click, opens it with its default app (`documents_open`; what cannot be opened is
 * shown in Finder / File Explorer). Under a replaced document, "Ripristina originale" puts back the
 * original the shell saved before replacing it (`documents_restore_backup`,
 * `src-tauri/src/documents/`).
 *
 * Only documents recorded by the shell can be opened: the card passes the id of the record, never a
 * path. Results written before the ids existed are listed without the action. Whether a backup was
 * already restored is kept only while the chat is open; restoring twice is harmless.
 * Used by: `TurnTimeline` (both tool views), after the segments of the turn.
 */
import { useState } from 'react'
import { ExternalLink, FolderOpen, RotateCcw } from 'lucide-react'

import { getFileMeta } from '@/chat/lib/file-meta'
import { appliedDocuments, type AppliedDocument } from '@/chat/lib/applied-documents'
import { visibleText } from '@/chat/lib/visible-text'
import { documentsOpen, documentsRestoreBackup, ShellCommandError } from '@/data/adapters/shell/ipc'
import type { TurnSegment } from '@/domain/sse/types'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** State of an action of a card (open or restore). */
type Action = { status: 'idle' } | { status: 'working' } | { status: 'done' } | { status: 'error'; key: string }

/** Error codes with their own message; any other falls back to `fallback`. */
const KNOWN_ERRORS = new Set(['file_locked', 'backup_missing', 'file_missing'])

/** Translation key of a failure. */
function errorKey(err: unknown, fallback: string): string {
  const code = err instanceof ShellCommandError ? err.code : ''
  return `desktop.documents.errors.${KNOWN_ERRORS.has(code) ? code : fallback}`
}

/** Name and folder of a path of any system. */
function splitPath(path: string): { name: string; folder: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return cut < 0 ? { name: path, folder: '' } : { name: path.slice(cut + 1), folder: path.slice(0, cut) }
}

/** One document: the card opens it ("Apri"), then the restore row when the original was saved. */
function DocumentCard({ conversationId, doc }: { conversationId?: string; doc: AppliedDocument }) {
  const t = useT()
  const [opening, setOpening] = useState<Action>({ status: 'idle' })
  const [restore, setRestore] = useState<Action>({ status: 'idle' })
  const { name, folder } = splitPath(doc.path)
  const meta = getFileMeta(name)
  const Icon = meta.icon
  const canOpen = Boolean(conversationId && doc.documentId)

  /** Opens the document (or shows it in Finder/Explorer when it cannot be opened). */
  const open = async () => {
    if (!conversationId || !doc.documentId) return
    setOpening({ status: 'working' })
    try {
      await documentsOpen(conversationId, doc.documentId)
      setOpening({ status: 'idle' })
    } catch (err) {
      setOpening({ status: 'error', key: errorKey(err, 'open') })
    }
  }

  /** Puts the original back; errors stay on the card so the user can retry. */
  const putBack = async () => {
    if (!conversationId || !doc.backupId) return
    setRestore({ status: 'working' })
    try {
      await documentsRestoreBackup(conversationId, doc.backupId)
      setRestore({ status: 'done' })
    } catch (err) {
      setRestore({ status: 'error', key: errorKey(err, 'generic') })
    }
  }

  return (
    <div className={cn('overflow-hidden rounded-2xl border shadow-2xs', meta.cardClass)}>
      <button
        type="button"
        disabled={!canOpen || opening.status === 'working'}
        onClick={() => void open()}
        title={canOpen ? doc.path : t('desktop.documents.noOpen')}
        className="focus-ring group flex w-full flex-wrap items-center gap-3.5 p-3.5 text-left transition-colors enabled:cursor-pointer disabled:cursor-default sm:p-4"
      >
        {/* `basis-48` keeps room for the name: on a narrow chat column the action pill wraps below. */}
        <span className="flex min-w-0 flex-1 basis-48 items-center gap-3.5">
          <span className={cn('flex size-11 shrink-0 items-center justify-center rounded-xl border sm:size-12', meta.badgeClass)} aria-hidden>
            <Icon className={cn('size-5 sm:size-6', meta.iconColor)} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold tracking-tight text-foreground">
              {visibleText(name)}
            </span>
            <span className="mt-0.5 block text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t(`desktop.documents.${doc.mode}`)} · {meta.category}
              {meta.ext ? ` · ${meta.ext}` : ''}
            </span>
            {folder ? (
              <span className="mt-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <FolderOpen className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{t('desktop.documents.in', { folder: visibleText(folder) })}</span>
              </span>
            ) : null}
          </span>
        </span>
        {canOpen ? (
          <span
            className={cn(
              'ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold shadow-2xs',
              meta.actionBtnClass,
            )}
          >
            <ExternalLink className="size-3.5" aria-hidden />
            {t('desktop.documents.open')}
          </span>
        ) : null}
      </button>

      {doc.summary || opening.status === 'error' || doc.backupId ? (
        <div className="space-y-1.5 border-t border-border/40 bg-background/40 px-4 py-2.5 text-xs">
          {doc.summary ? <p className="text-muted-foreground [overflow-wrap:anywhere]">{visibleText(doc.summary)}</p> : null}
          {opening.status === 'error' ? (
            <p role="alert" className="text-amber-800 dark:text-amber-300">
              {t(opening.key)}
            </p>
          ) : null}
          {doc.backupId && conversationId ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="focus-ring inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 hover:bg-muted disabled:opacity-60"
                disabled={restore.status === 'working' || restore.status === 'done'}
                onClick={() => void putBack()}
              >
                <RotateCcw className="size-3.5" aria-hidden />
                {t(
                  restore.status === 'working'
                    ? 'desktop.documents.restoring'
                    : restore.status === 'done'
                      ? 'desktop.documents.restored'
                      : 'desktop.documents.restore',
                )}
              </button>
              {restore.status === 'error' ? (
                <span role="alert" className="text-amber-800 dark:text-amber-300">
                  {t(restore.key)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** The cards of one turn, or nothing when the agent wrote no document in it. */
export function AppliedDocuments({ segments, conversationId }: { segments: readonly TurnSegment[]; conversationId?: string }) {
  const docs = appliedDocuments(segments)
  if (docs.length === 0) return null
  return (
    <div className="space-y-2.5">
      {docs.map((doc) => (
        <DocumentCard key={doc.id} conversationId={conversationId} doc={doc} />
      ))}
    </div>
  )
}
