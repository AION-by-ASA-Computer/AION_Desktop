/**
 * The file tab of the right dock: read-only preview of one chat file (Phase 5, Traccia A / T4).
 *
 * Role: the frame around every preview — header (type icon, name, size; search, "open with system
 * app", download), the canvas the document lies on, the floating view bar (page, zoom) and the
 * loading / missing / too-large / error states. Zoom and search live in one shared
 * state (`preview/usePreviewControls.ts`) that every renderer applies its own way. It reads the file's bytes ONCE through the `files`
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

import { getFileMeta } from '@/chat/lib/file-meta'
import { useData } from '@/data/data-context'
import { FileActionButtons } from './FileActionButtons'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { formatSize } from '@/screens/projects/project-ui'
import { imageMime, previewKind, type PreviewKind } from './preview/file-kind'
import { ImagePreview } from './preview/ImagePreview'
import { MarkdownPreview } from './preview/MarkdownPreview'
import { PREVIEW_ICON_BUTTON as btn } from './preview/preview-ui'
import { PreviewSearchBar, PreviewSearchButton, PreviewViewBar } from './preview/PreviewToolbar'
import { TextPreview } from './preview/TextPreview'
import { usePreviewControls, ZOOM_MAX } from './preview/usePreviewControls'

const PdfPreview = lazy(() => import('./preview/PdfPreview').then((m) => ({ default: m.PdfPreview })))
const DocxPreview = lazy(() => import('./preview/DocxPreview').then((m) => ({ default: m.DocxPreview })))
const PptxPreview = lazy(() => import('./preview/PptxPreview').then((m) => ({ default: m.PptxPreview })))
const SheetPreview = lazy(() => import('./preview/SheetPreview').then((m) => ({ default: m.SheetPreview })))

/**
 * Files above this size are not rendered (download / open with system app still work): the whole
 * file crosses the IPC bridge and every renderer holds it in memory, often several times over.
 */
export const MAX_PREVIEW_BYTES = 50 * 1024 * 1024

/** Images zoom further than documents: a large photo fitted to the dock is far below its real size. */
const IMAGE_ZOOM_MAX = 10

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

/** Preview of one chat file. Remounted per file, so zoom, search and scroll start fresh. */
export function FilePreview(props: Props) {
  return <FilePreviewFrame key={`${props.conversationId}:${props.relativePath}`} {...props} />
}

/** Shared frame + the renderer for the file's kind. */
function FilePreviewFrame({ conversationId, relativePath, name }: Props) {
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

  const canZoom = loaded.status === 'ready' && !tooLarge && kind !== 'unsupported'
  const canSearch = canZoom && kind !== 'image'
  const controls = usePreviewControls({ canZoom, canSearch, maxZoom: kind === 'image' ? IMAGE_ZOOM_MAX : ZOOM_MAX })
  const { failed, searchOpen } = controls
  const showControls = canZoom && !failed
  // Same icon and colour as the file's card in the chat, so the two read as the same thing.
  const meta = getFileMeta(name)
  const Icon = meta.icon

  const loadingLine = <p className="m-auto p-6 text-center text-xs font-medium text-muted-foreground animate-pulse">{t('khub_file.loading')}</p>

  /** The renderer for the loaded file; `key` remounts it per file so its internal state starts fresh. */
  function renderBody(bytes: Uint8Array, url: string) {
    switch (kind) {
      case 'pdf':
        return <PdfPreview key={url} url={url} controls={controls} />
      case 'image':
        return <ImagePreview key={url} url={url} name={name} controls={controls} />
      case 'markdown':
        return <MarkdownPreview key={url} text={text ?? ''} controls={controls} />
      case 'docx':
        return <DocxPreview key={url} bytes={bytes} controls={controls} />
      case 'pptx':
        return <PptxPreview key={url} bytes={bytes} controls={controls} />
      case 'sheet':
        return <SheetPreview key={url} bytes={bytes} delimited={/\.(csv|tsv)$/i.test(relativePath)} controls={controls} />
      case 'text':
        return <TextPreview text={text ?? ''} controls={controls} />
      default:
        return (
          <p data-testid="file-unsupported" className="m-auto p-6 text-center text-xs text-muted-foreground">
            {t('dock.file.unsupported')}
          </p>
        )
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* Header: what the file is, then what can be done with it. */}
      <div className="flex shrink-0 items-center gap-2.5 border-b border-border/60 bg-card px-3 py-2.5">
        <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg border', meta.badgeClass)} aria-hidden="true">
          <Icon className={cn('size-4', meta.iconColor)} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold leading-tight text-foreground" title={relativePath}>
            {name}
          </p>
          {/* Extension and size need no translation; the size appears once the bytes are in. */}
          <p className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground tabular-nums">
            {loaded.status === 'ready' ? `${meta.ext} · ${formatSize(loaded.bytes.byteLength)}` : meta.ext}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {showControls && canSearch ? <PreviewSearchButton controls={controls} /> : null}
          {/* Download works without the bytes (native save); the fallback link needs them in hand. */}
          <FileActionButtons
            conversationId={conversationId}
            relativePath={relativePath}
            name={name}
            fallbackUrl={loaded.status === 'ready' ? loaded.url : undefined}
            buttonClassName={btn}
            iconSize={16}
            unavailableTitle={t('dock.file_unavailable')}
          />
        </div>
      </div>

      {showControls && canSearch && searchOpen ? <PreviewSearchBar controls={controls} /> : null}

      {/* The canvas: every state and renderer sits on it; the view bar floats over its bottom. */}
      <div className="preview-canvas relative flex min-h-0 flex-1 flex-col">
        {loaded.status === 'loading' ? loadingLine : null}
        {loaded.status === 'error' ? (
          <p className="m-auto p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
        ) : null}
        {loaded.status === 'missing' ? (
          <p data-testid="file-unavailable" className="m-auto p-6 text-center text-xs text-muted-foreground">{t('dock.file_unavailable')}</p>
        ) : null}
        {tooLarge ? (
          <p data-testid="file-too-large" className="m-auto p-6 text-center text-xs text-muted-foreground">
            {t('dock.file.too_large', { mb: MAX_PREVIEW_BYTES / (1024 * 1024) })}
          </p>
        ) : null}

        {loaded.status === 'ready' && !tooLarge ? <Suspense fallback={loadingLine}>{renderBody(loaded.bytes, loaded.url)}</Suspense> : null}
        {showControls ? <PreviewViewBar controls={controls} /> : null}
      </div>
    </div>
  )
}
