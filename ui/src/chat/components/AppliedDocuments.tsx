/**
 * Cards, at the end of a turn, of the documents the agent created or changed with `apply_file`.
 *
 * Role: the only card of such a document. It says which file it is (type, name) and where it is (its
 * folder); a click reads it in the dock, "Apri" opens the real file with its default app (`documents_open`;
 * what cannot be opened is shown in Finder / File Explorer), "Scarica" saves a copy elsewhere and, for a
 * replaced document, "Ripristina originale" puts back the original the shell saved before replacing it
 * (`documents_restore_backup`, `src-tauri/src/documents/`).
 *
 * Reading and saving go through a file of the chat, because the dock reads nothing else: usually the generated
 * file the document was copied from (`documentPreviews`, `chat/lib/turn-output-files.ts`). When there is none
 * (a turn still running, a file since deleted) the click opens the document as "Apri" does.
 *
 * Only documents recorded by the shell can be opened: the card passes the id of the record, never a
 * path. Results written before the ids existed are listed without the action. Whether a backup was
 * already restored is kept only while the chat is open; restoring twice is harmless.
 * Used by: `TurnTimeline` (both tool views), after the segments of the turn.
 */
import { useState } from 'react'
import { Download, ExternalLink, FolderOpen, RotateCcw } from 'lucide-react'

import { sessionSaveCopy } from '@/chat/api-shim'
import { getFileMeta } from '@/chat/lib/file-meta'
import { appliedDocuments, type AppliedDocument } from '@/chat/lib/applied-documents'
import type { DocumentPreview } from '@/chat/lib/chat-message'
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

/** Shared look of the secondary actions under the summary. */
const secondaryAction =
  'focus-ring inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 transition-colors hover:bg-muted disabled:opacity-60 disabled:hover:bg-background'

type CardProps = {
  conversationId?: string
  doc: AppliedDocument
  /** The chat file with the document's content; absent when there is none. */
  preview?: DocumentPreview
  /** Reads a chat file in the dock. */
  onOpenFile?: (conversationId: string, relativePath: string) => void
}

/** One document: a click reads it, then its actions. */
function DocumentCard({ conversationId, doc, preview, onOpenFile }: CardProps) {
  const t = useT()
  const [opening, setOpening] = useState<Action>({ status: 'idle' })
  const [restore, setRestore] = useState<Action>({ status: 'idle' })
  const { name, folder } = splitPath(doc.path)
  const meta = getFileMeta(name)
  const Icon = meta.icon
  const canOpen = Boolean(conversationId && doc.documentId)
  // Once the original is back, the generated file no longer shows what is in the document.
  const readable = preview && (preview.isDocument || restore.status !== 'done') ? preview.rp : undefined
  const read = conversationId && readable && onOpenFile ? () => onOpenFile(conversationId, readable) : undefined
  const saveCopy = conversationId && readable ? sessionSaveCopy(conversationId, readable) : null
  const canRestore = Boolean(doc.backupId && conversationId)
  const hasFooter = Boolean(doc.summary || opening.status === 'error' || canRestore || saveCopy)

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
    <div className={cn('rounded-2xl border shadow-2xs transition-colors', meta.cardClass)}>
      <div
        className="group relative flex flex-wrap items-center gap-3.5 p-3.5 sm:p-4"
        title={read || canOpen ? undefined : t('desktop.documents.noOpen')}
      >
        {/* `basis-48` keeps room for the name: on a narrow chat column the action wraps below. */}
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-3.5">
          <span className={cn('flex size-11 shrink-0 items-center justify-center rounded-xl border sm:size-12', meta.badgeClass)} aria-hidden>
            <Icon className={cn('size-5 sm:size-6', meta.iconColor)} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold tracking-tight text-foreground">{visibleText(name)}</p>
            <p className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t(`desktop.documents.${doc.mode}`)} · {meta.category}
              {meta.ext ? ` · ${meta.ext}` : ''}
            </p>
            {folder ? (
              <p className="mt-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <FolderOpen className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{t('desktop.documents.in', { folder: visibleText(folder) })}</span>
              </p>
            ) : null}
          </div>
        </div>

        {/* An overlay, not a wrapper: "Apri" cannot be nested inside another button. Without a preview it
            does what "Apri" does, so keyboard users are not offered the same action twice. */}
        {read || canOpen ? (
          <button
            type="button"
            className={cn('focus-ring absolute inset-0 cursor-pointer rounded-t-2xl', !hasFooter && 'rounded-b-2xl')}
            aria-label={read ? t('desktop.documents.preview', { name: visibleText(name) }) : undefined}
            aria-hidden={read ? undefined : true}
            tabIndex={read ? undefined : -1}
            title={visibleText(doc.path)}
            onClick={read ?? (() => void open())}
          />
        ) : null}

        {canOpen ? (
          <button
            type="button"
            disabled={opening.status === 'working'}
            onClick={() => void open()}
            className={cn(
              // `relative` lifts it above the overlay.
              'focus-ring relative ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold shadow-2xs transition-colors disabled:opacity-60',
              meta.actionBtnClass,
            )}
          >
            <ExternalLink className="size-3.5" aria-hidden />
            {t('desktop.documents.open')}
          </button>
        ) : null}
      </div>

      {hasFooter ? (
        <div className="space-y-2 rounded-b-2xl border-t border-border/40 bg-background/40 px-4 py-2.5 text-xs">
          {doc.summary ? <p className="text-muted-foreground [overflow-wrap:anywhere]">{visibleText(doc.summary)}</p> : null}
          {opening.status === 'error' ? (
            <p role="alert" className="text-amber-800 dark:text-amber-300">
              {t(opening.key)}
            </p>
          ) : null}
          {saveCopy || canRestore ? (
            <div className="flex flex-wrap items-center gap-2">
              {saveCopy ? (
                <button type="button" className={secondaryAction} onClick={saveCopy}>
                  <Download className="size-3.5" aria-hidden />
                  {t('desktop.documents.download')}
                </button>
              ) : null}
              {canRestore ? (
                <button
                  type="button"
                  className={secondaryAction}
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
              ) : null}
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
export function AppliedDocuments({
  segments,
  conversationId,
  previews,
  onOpenFile,
}: {
  segments: readonly TurnSegment[]
  /** By `AppliedDocument.id`. */
  previews?: Record<string, DocumentPreview>
} & Pick<CardProps, 'conversationId' | 'onOpenFile'>) {
  const docs = appliedDocuments(segments)
  if (docs.length === 0) return null
  return (
    // Same width as the cards of the other generated files.
    <div className="max-w-xl space-y-2.5">
      {docs.map((doc) => (
        <DocumentCard key={doc.id} conversationId={conversationId} doc={doc} preview={previews?.[doc.id]} onOpenFile={onOpenFile} />
      ))}
    </div>
  )
}
