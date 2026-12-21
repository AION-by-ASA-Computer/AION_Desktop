/**
 * PDF renderer of the dock file preview: page navigation, zoom and Ctrl/Cmd +/−/0 shortcuts.
 *
 * Role: desktop port of the vendor `components/chat/KhubPdfViewer.tsx` (docs/ui-port-manifest.md),
 * moved out of `FilePreview` when the preview became multi-format. The pdf.js worker is bundled
 * locally (`?url` import) instead of the unpkg CDN — the desktop WebView must never reach the
 * network for a shipped runtime dependency (CLAUDE.md licenses / offline constraints).
 * Loaded lazily by `dock/FilePreview.tsx` so pdf.js stays out of the main bundle.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import { ChevronLeft, ChevronRight, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { PREVIEW_ICON_BUTTON as btn } from './preview-ui'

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

/**
 * Shows one PDF. The parent remounts it (`key`) when the file changes, so page and zoom start
 * fresh for every document without reset effects.
 *
 * @param url object URL of the PDF bytes (owned and revoked by `FilePreview`)
 */
export function PdfPreview({ url }: { url: string }) {
  const t = useT()
  const [numPages, setNumPages] = useState(0)
  const [pageNumber, setPageNumber] = useState(1)
  const [containerWidth, setContainerWidth] = useState(0)
  const [zoomScale, setZoomScale] = useState(ZOOM_DEFAULT)
  const containerRef = useRef<HTMLDivElement>(null)

  // Dynamic page width from the dock column (vendor ResizeObserver, minus the 2×24px padding).
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setContainerWidth(Math.max(0, entry.contentRect.width - 48))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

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

  return (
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
          file={url}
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
  )
}
