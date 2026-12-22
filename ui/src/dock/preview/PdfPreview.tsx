/**
 * PDF renderer of the dock file preview: all the pages in one continuous column.
 *
 * Role: draws the pages near the viewport (positions from `pdf-layout.ts`), fits them to the dock
 * width times the toolbar zoom, shows the page number in the floating view bar and searches the text of
 * the WHOLE document, including pages not drawn yet.
 * Started as a port of the vendor `components/chat/KhubPdfViewer.tsx` (docs/ui-port-manifest.md),
 * which showed one page at a time. The pdf.js worker is bundled locally (`?url` import) instead of
 * the unpkg CDN — the desktop WebView must never reach the network for a shipped runtime dependency
 * (CLAUDE.md licenses / offline constraints).
 * Loaded lazily by `dock/FilePreview.tsx` so pdf.js stays out of the main bundle.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Document, Page, pdfjs } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'

import { useT } from '@/i18n/use-t'
import { clearHighlights, paintHighlights, scrollToTarget } from './highlight'
import { canvasPixelRatio, keepPosition, layoutPages, pageAt, visiblePages, type PageSize, type PdfLayout } from './pdf-layout'
import { findMatches, findRanges, foldText, MAX_MATCHES, type FoldedText } from './text-search'
import type { PreviewControls, SearchTarget } from './usePreviewControls'

import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'

// The worker is served from the bundle (Vite `?url`), never from a CDN (offline desktop).
import pdfWorkerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc

/** Pages read per step while searching: matches of a long PDF appear progressively. */
const TEXT_BATCH = 20

type LoadedPdf = { pdf: PDFDocumentProxy; sizes: PageSize[] }

/** Text of the document read so far; `done` once every page is in. */
type PdfText = { pages: FoldedText[]; done: boolean }

/** Searchable text of one page, joined exactly like the text layer (`<br>` at line ends = space). */
async function readPageText(pdf: PDFDocumentProxy, pageNumber: number): Promise<FoldedText> {
  const page = await pdf.getPage(pageNumber)
  const { items } = await page.getTextContent()
  return foldText(items.map((item) => ('str' in item ? item.str + (item.hasEOL ? ' ' : '') : '')).join(''))
}

type Props = {
  /** Object URL of the PDF bytes (owned and revoked by `FilePreview`). */
  url: string
  controls: PreviewControls
}

/** Shows one PDF. The parent remounts it (`key`) when the file changes. */
export function PdfPreview({ url, controls }: Props) {
  const t = useT()
  const { zoom, query, target, reportResult, reportFailure, headerSlot } = controls
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [scrollTop, setScrollTop] = useState(0)
  const [loaded, setLoaded] = useState<LoadedPdf | null>(null)

  // Follow the size of the dock column.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) setViewport({ width: Math.floor(rect.width), height: rect.height || 0 })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The size of every page is needed before showing any: they decide the scroll height.
  const onLoadSuccess = useCallback(
    (pdf: PDFDocumentProxy) => {
      void Promise.all(
        Array.from({ length: pdf.numPages }, async (_, i) => {
          const { width, height } = (await pdf.getPage(i + 1)).getViewport({ scale: 1 })
          return { width, height }
        }),
      )
        .then((sizes) => setLoaded({ pdf, sizes }))
        // Destroyed while loading (file closed): nothing to show, and nobody to tell.
        .catch(() => undefined)
    },
    [],
  )

  const pageWidth = Math.floor(viewport.width * zoom)
  const layout = useMemo(() => (loaded && pageWidth > 0 ? layoutPages(loaded.sizes, pageWidth) : null), [loaded, pageWidth])

  // Zoom or dock resize: keep the same point of the document at the top (and the same centre).
  const previous = useRef<{ layout: PdfLayout; pageWidth: number; scrollTop: number } | null>(null)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !layout) return
    const prev = previous.current
    if (prev && prev.layout !== layout) {
      // The last known position, not el.scrollTop: the browser already clamped that to the new height.
      const top = keepPosition(prev.layout, layout, prev.scrollTop)
      const centre = (el.scrollLeft + el.clientWidth / 2) / Math.max(prev.pageWidth, el.clientWidth)
      el.scrollTop = top
      el.scrollLeft = centre * Math.max(pageWidth, el.clientWidth) - el.clientWidth / 2
      previous.current = { layout, pageWidth, scrollTop: top }
    } else {
      previous.current = { layout, pageWidth, scrollTop: el.scrollTop }
    }
  }, [layout, pageWidth])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    if (previous.current) previous.current.scrollTop = el.scrollTop
    setScrollTop(el.scrollTop)
  }, [])

  const goToPage = useCallback(
    (page: number) => {
      const top = layout?.tops[page]
      if (scrollRef.current && top !== undefined) scrollRef.current.scrollTop = top
    },
    [layout],
  )

  const pages = layout ? visiblePages(layout, scrollTop, viewport.height) : []
  // The page crossing the upper third is "the current one", as in most PDF readers.
  const currentPage = layout ? pageAt(layout, scrollTop + viewport.height / 3) : 0

  // --- Search -------------------------------------------------------------------------------------

  // The text is read at the first search, then kept: most previews are never searched.
  const [text, setText] = useState<PdfText | null>(null)
  const searching = query !== ''
  const pdf = loaded?.pdf
  const textDone = text?.done ?? false
  useEffect(() => {
    if (!searching || !pdf || textDone) return
    let cancelled = false
    void (async () => {
      const read: FoldedText[] = []
      while (read.length < pdf.numPages && !cancelled) {
        const from = read.length
        const count = Math.min(TEXT_BATCH, pdf.numPages - from)
        // An unreadable page counts as empty: the others can still be searched.
        const batch = await Promise.all(
          Array.from({ length: count }, (_, i) => readPageText(pdf, from + i + 1).catch(() => foldText(''))),
        )
        read.push(...batch)
        if (!cancelled) setText({ pages: [...read], done: read.length >= pdf.numPages })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [searching, pdf, textDone])

  /** Every match as (page, position among the matches of that page). */
  const matches = useMemo(() => {
    const all: { page: number; nth: number }[] = []
    if (!query || !text) return all
    text.pages.forEach((pageText, page) => {
      findMatches(pageText, query, MAX_MATCHES - all.length).forEach((_, nth) => all.push({ page, nth }))
    })
    return all
  }, [query, text])

  useEffect(() => {
    if (!searching) return
    reportResult({
      total: matches.length,
      pending: !textDone,
      noText: textDone && text !== null && text.pages.every((p) => p.folded.trim() === ''),
    })
    return () => reportResult({ total: 0 })
  }, [searching, matches, textDone, text, reportResult])

  // Text layers are filled asynchronously and rebuilt at each zoom: this counts those events.
  const [textLayers, setTextLayers] = useState(0)
  const onTextLayer = useCallback(() => setTextLayers((n) => n + 1), [])

  // Colour the matches of the drawn pages and bring the active one into view. When its page is not
  // drawn yet, jump there first: the effect runs again once its text layer is ready.
  const scrolledTo = useRef<SearchTarget>(null)
  const drawn = pages.join()
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !query || matches.length === 0) return
    const active = matches[Math.min(target.index, matches.length - 1)]
    const ranges: Range[] = []
    let activeRange: Range | null = null
    let activeReady = false
    for (const layer of el.querySelectorAll('.react-pdf__Page__textContent')) {
      if (!layer.hasChildNodes()) continue
      const page = Number(layer.closest('[data-page-index]')?.getAttribute('data-page-index'))
      const found = findRanges(layer, query)
      ranges.push(...found)
      if (page === active?.page) {
        activeReady = true
        activeRange = found[active.nth] ?? null
      }
    }
    paintHighlights(window, ranges, activeRange)
    if (active && scrolledTo.current !== target) {
      if (activeRange) scrollToTarget(activeRange, el)
      else if (!drawn.split(',').includes(String(active.page))) goToPage(active.page)
      // Done also when the layer has no such range: a page-level jump is the best we can do.
      if (activeReady) scrolledTo.current = target
    }
    return () => clearHighlights(window)
  }, [query, matches, target, textLayers, drawn, goToPage])

  const message = (className: string, key: string) => <p className={`p-6 text-center text-xs ${className}`}>{t(key)}</p>
  const screenRatio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1

  return (
    <>
      {loaded && headerSlot
        ? createPortal(<PageIndicator current={currentPage + 1} total={loaded.sizes.length} onGo={(n) => goToPage(n - 1)} />, headerSlot)
        : null}
      {/* Stable gutter: a scrollbar that appears must not narrow the pages, which would redraw them. */}
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto p-4 pb-16 [scrollbar-gutter:stable]">
        <Document
          file={url}
          // By default react-pdf 11 throws load errors to the nearest error boundary, so a damaged PDF
          // would unmount the whole app. Without Suspense it reports them here and shows `error`.
          suspense={false}
          onLoadSuccess={onLoadSuccess}
          onLoadError={reportFailure}
          // Links inside the document (table of contents) scroll to their page.
          onItemClick={({ pageIndex }) => goToPage(pageIndex)}
          loading={message('font-medium text-muted-foreground animate-pulse', 'khub_file.loading')}
          error={message('font-semibold text-destructive', 'khub_file.error')}
          noData={message('text-muted-foreground', 'khub_file.empty')}
        >
          {layout ? (
            // Full-height column with only the visible pages in it, each at its own position.
            <div className="relative mx-auto" style={{ width: pageWidth, height: layout.total }}>
              {pages.map((i) => {
                const height = layout.heights[i] as number
                return (
                  <div key={i} data-page-index={i} className="preview-sheet absolute inset-x-0 overflow-hidden bg-white" style={{ top: layout.tops[i], height }}>
                    <Page
                      pageIndex={i}
                      width={pageWidth}
                      devicePixelRatio={canvasPixelRatio(pageWidth, height, screenRatio)}
                      loading=""
                      renderTextLayer
                      renderAnnotationLayer
                      onRenderTextLayerSuccess={onTextLayer}
                    />
                  </div>
                )
              })}
            </div>
          ) : (
            message('font-medium text-muted-foreground animate-pulse', 'khub_file.loading')
          )}
        </Document>
      </div>
    </>
  )
}

/** "3 / 12" in the view bar: follows the scroll; typing a number and pressing Enter goes there. */
function PageIndicator({ current, total, onGo }: { current: number; total: number; onGo: (page: number) => void }) {
  const t = useT()
  // Null while not editing, so the field shows the page being read.
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    const page = parseInt(draft ?? '', 10)
    if (!isNaN(page)) onGo(Math.min(total, Math.max(1, page)))
    setDraft(null)
  }
  return (
    <div className="flex items-center gap-1 px-1 text-xs tabular-nums text-muted-foreground">
      <input
        type="text"
        inputMode="numeric"
        value={draft ?? String(current)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          else if (e.key === 'Escape') setDraft(null)
        }}
        className="h-7 w-9 rounded-md border border-border bg-background px-1 text-center text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
        aria-label={t('dock.file.page_number')}
      />
      <span className="whitespace-nowrap">/ {total}</span>
    </div>
  )
}
