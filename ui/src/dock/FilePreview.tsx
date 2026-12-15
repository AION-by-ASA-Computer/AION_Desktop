/**
 * The file tab of the right dock: PDF/text preview of a chat file (Phase 5, Traccia A / T4).
 *
 * Role: desktop port of the vendor `components/chat/KhubPdfViewer.tsx` (docs/ui-port-manifest.md):
 * same toolbar (page navigation + zoom, keyboard Ctrl +/−/0) with two changes:
 *  - the pdf.js worker is bundled locally (`?url` import) instead of the unpkg CDN — the desktop
 *    WebView must never reach the network for a shipped runtime dependency (CLAUDE.md licenses /
 *    offline constraints);
 *  - bytes come from the `files` port, not the AION HTTP API: the in-memory fallback has no bytes for
 *    workspace files (the shell adapter reads them from disk), so the preview then shows an explicit "not available" state instead of a broken loader
 *    (docs/piano-fase-5-dock.md risk table).
 * Rendered lazily by `DockShell` so pdf.js stays out of the main bundle.
 *
 * Hardcoded Italian strings of the vendor were replaced by the `khub_file.*` / `dock.*` keys.
 * Used by: `dock/DockShell.tsx` (file tab).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import { ChevronLeft, ChevronRight, DownloadIcon, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'

import { useData } from '@/data/data-context'
import { useT } from '@/i18n/use-t'

import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'

// The worker is served from the bundle (Vite `?url`), never from a CDN (offline desktop).
import pdfWorkerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc

// Zoom constants live outside the component so they are never recreated (vendor parity).
const ZOOM_MIN = 0.5
const ZOOM_MAX = 3.0
const ZOOM_STEP = 0.25
const ZOOM_DEFAULT = 1.0

/** Zoom buttons are identical apart from icon/handler/enabled state. */
type Props = {
  conversationId: string
  /** Workspace-relative path of the file to preview (e.g. `workspace/report.pdf`). */
  relativePath: string
  /** Display name shown in the header (basename). */
  name: string
}

type PreviewStatus = 'loading' | 'ready' | 'missing' | 'error'

/** True for the PDF rendering path; everything else takes the plain-text `<pre>` path. */
function isPdf(path: string): boolean {
  return /\.pdf$/i.test(path)
}

/** Preview of one chat file: PDF via react-pdf, text/markdown via a mono `<pre>`. */
export function FilePreview({ conversationId, relativePath, name }: Props) {
  const t = useT()
  const { files } = useData()
  const [status, setStatus] = useState<PreviewStatus>('loading')
  /** Object URL of the PDF bytes (revoked on change/unmount). */
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const urlRef = useRef<string | null>(null)

  const [numPages, setNumPages] = useState(0)
  const [pageNumber, setPageNumber] = useState(1)
  const [containerWidth, setContainerWidth] = useState(0)
  const [zoomScale, setZoomScale] = useState(ZOOM_DEFAULT)
  const containerRef = useRef<HTMLDivElement>(null)

  // Load the file whenever the target changes. PDFs need bytes (only uploads have them in v1);
  // text files stream through `readText` (workspace rows reject in the memory fallback → 'missing').
  // All state resets live inside the async body: setting them synchronously in the effect body
  // would trigger cascading renders (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false
    void (async () => {
      setStatus('loading')
      setPdfUrl(null)
      setText(null)
      setPageNumber(1)
      setNumPages(0)
      setZoomScale(ZOOM_DEFAULT)
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current)
        urlRef.current = null
      }
      try {
        if (isPdf(relativePath)) {
          const bytes = await files.readBytes(conversationId, relativePath)
          if (cancelled) return
          if (!bytes) {
            setStatus('missing')
            return
          }
          const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'application/pdf' })
          const url = URL.createObjectURL(blob)
          urlRef.current = url
          setPdfUrl(url)
          setStatus('ready')
        } else {
          const content = await files.readText(conversationId, relativePath)
          if (cancelled) return
          setText(content)
          setStatus('ready')
        }
      } catch {
        if (!cancelled) setStatus('error')
      }
    })()
    return () => {
      cancelled = true
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    }
  }, [files, conversationId, relativePath])

  // Dynamic page width from the dock column (vendor ResizeObserver, minus the 2×24px padding).
  // Re-runs on `status`: the scroll container only exists once the PDF area is rendered, so a
  // mount-time-only attach would observe nothing and leave the page width at 0 (vendor bug fixed).
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setContainerWidth(Math.max(0, entry.contentRect.width - 48))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [status])

  // New-document resets (page 1 / 100%) happen in the load effect above, together with the
  // target change — no separate [pdfUrl] effect needed.

  const onDocumentLoadSuccess = useCallback(({ numPages: n }: { numPages: number }) => {
    setNumPages(n)
    setPageNumber(1)
  }, [])

  const goToPrevPage = useCallback(() => setPageNumber((p) => Math.max(1, p - 1)), [])
  const goToNextPage = useCallback(() => setPageNumber((p) => Math.min(numPages, p + 1)), [numPages])
  const zoomIn = useCallback(() => setZoomScale((z) => Math.min(ZOOM_MAX, +(z + ZOOM_STEP).toFixed(2))), [])
  const zoomOut = useCallback(() => setZoomScale((z) => Math.max(ZOOM_MIN, +(z - ZOOM_STEP).toFixed(2))), [])
  const zoomReset = useCallback(() => setZoomScale(ZOOM_DEFAULT), [])

  // Keyboard shortcuts shared with the vendor viewer: Ctrl/Cmd + = / − / 0.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      if (e.key === '=' || e.key === '+') {
        e.preventDefault()
        zoomIn()
      } else if (e.key === '-') {
        e.preventDefault()
        zoomOut()
      } else if (e.key === '0') {
        e.preventDefault()
        zoomReset()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [zoomIn, zoomOut, zoomReset])

  const btn =
    'flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors'

  // Download link exists only when the bytes are actually in hand: PDF via the object URL,
  // text via a data: URL (both session-local; the dock never hits the network).
  const downloadHref = pdfUrl ?? (text !== null ? `data:text/plain;charset=utf-8,${encodeURIComponent(text)}` : null)

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* Header: file name + download (only when the port can actually serve the bytes). */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="min-w-0 truncate text-xs font-medium text-foreground" title={relativePath}>
          {name}
        </span>
        {downloadHref ? (
          <a
            href={downloadHref}
            download={name}
            className={`${btn} shrink-0`}
            aria-label={t('khub_file.download')}
            title={t('khub_file.download')}
          >
            <DownloadIcon size={14} />
          </a>
        ) : (
          <button type="button" disabled className={`${btn} shrink-0`} title={t('dock.file_unavailable')}>
            <DownloadIcon size={14} />
          </button>
        )}
      </div>

      {status === 'loading' ? (
        <p className="p-6 text-center text-xs font-medium text-muted-foreground animate-pulse">{t('khub_file.loading')}</p>
      ) : null}
      {status === 'error' ? (
        <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
      ) : null}
      {status === 'missing' ? (
        <p data-testid="file-unavailable" className="p-6 text-center text-xs text-muted-foreground">{t('dock.file_unavailable')}</p>
      ) : null}

      {/* Text files: plain mono block, wrapping long lines (like the artifact preview). */}
      {status === 'ready' && text !== null ? (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[0.786em] leading-relaxed text-foreground/90">
          {text}
        </pre>
      ) : null}

      {/* PDF: page toolbar + document area (vendor KhubPdfViewer layout). */}
      {status === 'ready' && pdfUrl ? (
        <>
          {numPages > 0 ? (
            <div className="shrink-0 flex items-center justify-center gap-2 border-t border-border bg-card/80 py-2 px-4 select-none">
              <button type="button" onClick={goToPrevPage} disabled={pageNumber <= 1} className={btn} aria-label={t('dock.file.prev_page')}>
                <ChevronLeft size={16} />
              </button>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="number"
                  min={1}
                  max={numPages}
                  value={pageNumber}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10)
                    if (!isNaN(v) && v >= 1 && v <= numPages) setPageNumber(v)
                  }}
                  className="w-10 rounded-md border border-border bg-background px-1.5 py-0.5 text-center text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  aria-label={t('dock.file.page_number')}
                />
                <span>/</span>
                <span className="font-medium text-foreground">{numPages}</span>
              </div>
              <button type="button" onClick={goToNextPage} disabled={pageNumber >= numPages} className={btn} aria-label={t('dock.file.next_page')}>
                <ChevronRight size={16} />
              </button>
              <div className="w-px h-5 bg-border mx-1" aria-hidden />
              <button type="button" onClick={zoomOut} disabled={zoomScale <= ZOOM_MIN} className={btn} aria-label={t('dock.file.zoom_out')} title={t('dock.file.zoom_out')}>
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                onClick={zoomReset}
                className="min-w-[3rem] rounded-md border border-border bg-background px-2 py-0.5 text-center text-xs text-foreground hover:bg-muted transition-colors"
                aria-label={t('dock.file.zoom_reset')}
                title={t('dock.file.zoom_reset')}
              >
                {Math.round(zoomScale * 100)}%
              </button>
              <button type="button" onClick={zoomIn} disabled={zoomScale >= ZOOM_MAX} className={btn} aria-label={t('dock.file.zoom_in')} title={t('dock.file.zoom_in')}>
                <ZoomIn size={14} />
              </button>
              <button type="button" onClick={zoomReset} disabled={zoomScale === ZOOM_DEFAULT} className={btn} aria-label={t('dock.file.zoom_reset')}>
                <RotateCcw size={13} />
              </button>
            </div>
          ) : null}
          <div ref={containerRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-auto flex justify-center bg-muted/10 px-6 py-4">
            <Document
              file={pdfUrl}
              onLoadSuccess={onDocumentLoadSuccess}
              loading={
                <div className="flex flex-col items-center justify-center gap-3 py-12 text-muted-foreground">
                  <span className="text-xs font-medium animate-pulse">{t('khub_file.loading')}</span>
                </div>
              }
              error={
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-destructive">
                  <span className="text-sm font-semibold">{t('khub_file.error')}</span>
                </div>
              }
              noData={
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-muted-foreground">
                  <span className="text-xs">{t('khub_file.empty')}</span>
                </div>
              }
            >
              {containerWidth > 0 && numPages > 0 ? (
                <Page
                  pageNumber={pageNumber}
                  width={containerWidth}
                  scale={zoomScale}
                  renderTextLayer
                  renderAnnotationLayer
                  className="shadow-md rounded-sm overflow-hidden"
                />
              ) : null}
            </Document>
          </div>
        </>
      ) : null}
    </div>
  )
}
