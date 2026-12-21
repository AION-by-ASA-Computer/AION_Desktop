/**
 * The file tab of the right dock: read-only preview of one chat file (Phase 5, Traccia A / T4).
 *
 * Role: the frame around every preview — header (name, "open with system app", download) and the
 * loading / missing / too-large / error states. It reads the file's bytes ONCE through the `files`
 * port, builds the object URL used for download (and by the PDF/image renderers), then hands the
 * bytes to the renderer chosen by `previewKind` (`dock/preview/file-kind.ts`):
 *   pdf → PdfPreview · image → ImagePreview · markdown → MarkdownPreview · docx → DocxPreview ·
 *   pptx → PptxPreview · sheet (xlsx/xls/ods/csv) → SheetPreview · text → TextPreview ·
 *   unsupported → a notice (download / open with system app only).
 * The heavy renderers (pdf.js, docx-preview, pptx-renderer, SheetJS) are `React.lazy` chunks, so
 * none of them enters the main bundle; `DockShell` also loads this module lazily.
 * The memory fallback has no bytes for workspace files (the shell adapter reads them from disk),
 * so the preview then shows an explicit "not available" state (docs/piano-fase-5-dock.md risks).
 * Used by: `dock/DockShell.tsx` (file tab).
 */
import { Suspense, lazy, useEffect, useMemo, useState } from 'react'

import { useData } from '@/data/data-context'
import { FileActionButtons } from './FileActionButtons'
import { useT } from '@/i18n/use-t'
import { imageMime, previewKind, type PreviewKind } from './preview/file-kind'
import { ImagePreview } from './preview/ImagePreview'
import { MarkdownPreview } from './preview/MarkdownPreview'
import { PREVIEW_ICON_BUTTON as btn } from './preview/preview-ui'
import { TextPreview } from './preview/TextPreview'

const PdfPreview = lazy(() => import('./preview/PdfPreview').then((m) => ({ default: m.PdfPreview })))
const DocxPreview = lazy(() => import('./preview/DocxPreview').then((m) => ({ default: m.DocxPreview })))
const PptxPreview = lazy(() => import('./preview/PptxPreview').then((m) => ({ default: m.PptxPreview })))
const SheetPreview = lazy(() => import('./preview/SheetPreview').then((m) => ({ default: m.SheetPreview })))

/**
 * Files above this size are not rendered (download / open with system app still work): the whole
 * file crosses the IPC bridge and every renderer holds it in memory, often several times over.
 */
export const MAX_PREVIEW_BYTES = 50 * 1024 * 1024

type Props = {
  conversationId: string
  /** Workspace-relative path of the file to preview (e.g. `workspace/report.pdf`). */
  relativePath: string
  /** Display name shown in the header (basename). */
  name: string
}

type Loaded =
  | { status: 'loading' }
  | { status: 'missing' | 'error' }
  | { status: 'ready'; bytes: Uint8Array; url: string }

/** MIME of the download/preview Blob: images need theirs to decode, the rest is a plain download. */
function blobMime(kind: PreviewKind, path: string): string {
  if (kind === 'image') return imageMime(path)
  if (kind === 'pdf') return 'application/pdf'
  if (kind === 'text' || kind === 'markdown') return 'text/plain;charset=utf-8'
  return 'application/octet-stream'
}

/** Preview of one chat file: shared frame + the renderer for its kind. */
export function FilePreview({ conversationId, relativePath, name }: Props) {
  const t = useT()
  const { files } = useData()
  const kind = previewKind(relativePath)
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })

  // Load the bytes whenever the target changes; the object URL is revoked on change/unmount.
  // State resets live inside the async body: setting them synchronously in the effect body would
  // trigger cascading renders (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false
    let url: string | null = null
    void (async () => {
      setLoaded({ status: 'loading' })
      try {
        const bytes = await files.readBytes(conversationId, relativePath)
        if (cancelled) return
        if (!bytes) {
          setLoaded({ status: 'missing' })
          return
        }
        url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: blobMime(kind, relativePath) }))
        setLoaded({ status: 'ready', bytes, url })
      } catch {
        if (!cancelled) setLoaded({ status: 'error' })
      }
    })()
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [files, conversationId, relativePath, kind])

  // Text-based kinds are decoded once here (UTF-8), not by each render of their renderer.
  const text = useMemo(
    () => (loaded.status === 'ready' && (kind === 'text' || kind === 'markdown') ? new TextDecoder().decode(loaded.bytes) : null),
    [loaded, kind],
  )

  const tooLarge = loaded.status === 'ready' && loaded.bytes.byteLength > MAX_PREVIEW_BYTES

  const loadingLine = <p className="p-6 text-center text-xs font-medium text-muted-foreground animate-pulse">{t('khub_file.loading')}</p>

  /** The renderer for the loaded file; `key` remounts it per file so its internal state starts fresh. */
  function renderBody(bytes: Uint8Array, url: string) {
    switch (kind) {
      case 'pdf':
        return <PdfPreview key={url} url={url} />
      case 'image':
        return <ImagePreview key={url} url={url} name={name} />
      case 'markdown':
        return <MarkdownPreview key={url} text={text ?? ''} />
      case 'docx':
        return <DocxPreview key={url} bytes={bytes} />
      case 'pptx':
        return <PptxPreview key={url} bytes={bytes} />
      case 'sheet':
        return <SheetPreview key={url} bytes={bytes} delimited={/\.(csv|tsv)$/i.test(relativePath)} />
      case 'text':
        return <TextPreview text={text ?? ''} />
      default:
        return (
          <p data-testid="file-unsupported" className="p-6 text-center text-xs text-muted-foreground">
            {t('dock.file.unsupported')}
          </p>
        )
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* Header: file name + open with system app + download (`FileActionButtons`). */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="min-w-0 truncate text-xs font-medium text-foreground" title={relativePath}>
          {name}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {/* Download works without the bytes (native save); the fallback link needs them in hand. */}
          <FileActionButtons
            conversationId={conversationId}
            relativePath={relativePath}
            name={name}
            fallbackUrl={loaded.status === 'ready' ? loaded.url : undefined}
            buttonClassName={btn}
            unavailableTitle={t('dock.file_unavailable')}
          />
        </div>
      </div>

      {loaded.status === 'loading' ? loadingLine : null}
      {loaded.status === 'error' ? (
        <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
      ) : null}
      {loaded.status === 'missing' ? (
        <p data-testid="file-unavailable" className="p-6 text-center text-xs text-muted-foreground">{t('dock.file_unavailable')}</p>
      ) : null}
      {tooLarge ? (
        <p data-testid="file-too-large" className="p-6 text-center text-xs text-muted-foreground">
          {t('dock.file.too_large', { mb: MAX_PREVIEW_BYTES / (1024 * 1024) })}
        </p>
      ) : null}

      {loaded.status === 'ready' && !tooLarge ? <Suspense fallback={loadingLine}>{renderBody(loaded.bytes, loaded.url)}</Suspense> : null}
    </div>
  )
}
