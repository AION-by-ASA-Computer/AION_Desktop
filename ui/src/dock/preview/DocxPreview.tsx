/**
 * Word (.docx) renderer of the dock file preview, built on `docx-preview` (Apache-2.0).
 *
 * Role: renders the document's pages as HTML sheets on the preview canvas, fitted to the dock width
 * times the toolbar zoom, read-only. The white page margins are trimmed (`docx-margins.ts`) so the text stays readable in a
 * narrow dock; text search runs on the frame's DOM (`useDomSearch.ts`).
 * Isolation: the output goes into an iframe sandboxed WITHOUT `allow-scripts` — the desktop
 * WebView has no CSP (src-tauri/tauri.conf.json), and documents are untrusted input (uploads or
 * agent output), so even if the converter let markup through, nothing in it could run. The iframe
 * also keeps the document's CSS from leaking into the app (and the app's Tailwind out of the page).
 * `allow-same-origin` is needed only so this component can write into the frame's document.
 * Scrolling: the frame never scrolls itself. It is sized to the full (zoomed) rendered document and
 * a regular `overflow-auto` container of the app scrolls it, like the other previews. Scrolling
 * inside the frame (with the CSS `zoom` used to fit the page) did not respond to the wheel in the
 * macOS WebView. The frame also ignores pointer events, so the wheel always reaches that container.
 * That also makes links inert (following one would navigate the frame or the WebView); the cost is
 * that text in the preview cannot be selected (the "open with system app" button covers that).
 * Loaded lazily by `dock/FilePreview.tsx` (docx-preview + JSZip stay out of the main bundle).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { renderAsync } from 'docx-preview'

import { useT } from '@/i18n/use-t'
import { trimPageMargins } from './docx-margins'
import { DOCX_RENDER_OPTIONS } from './docx-options'
import { PREVIEW_GUTTER } from './preview-ui'
import { useDomSearch } from './useDomSearch'
import type { PreviewControls } from './usePreviewControls'

/** Empty base document of the frame; docx-preview fills its head and body. */
const FRAME_HTML = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'

/**
 * Our styles for the frame: docx-preview's own gray backdrop is removed so the app's canvas shows
 * through, and each page becomes a sheet on it. The gutter around them is inside the frame (their
 * shadows would be clipped outside of it) and comes from `--gutter`, set by `fit` so that it keeps
 * the same size on screen at every zoom.
 * Sheet shadow and search colours repeat those of `styles/desktop.css`, which does not reach into
 * the frame.
 */
const FRAME_CSS = `
  html, body { margin: 0; background: transparent; overflow: hidden; }
  body { padding: var(--gutter); }
  .docx-wrapper { background: transparent !important; padding: 0 !important; align-items: center; }
  .docx-wrapper > section.docx { margin-bottom: var(--gutter) !important; border-radius: 3px;
    box-shadow: 0 1px 2px rgb(24 24 27 / 0.12), 0 6px 20px -6px rgb(24 24 27 / 0.28) !important; }
  .docx-wrapper > section.docx:last-of-type { margin-bottom: 0 !important; }
  a { cursor: default; }
  ::highlight(aion-find) { background-color: rgb(250 204 21 / 0.4); }
  ::highlight(aion-find-active) { background-color: rgb(249 115 22 / 0.6); }
`

/**
 * Add `FRAME_CSS` to the frame. Call it only AFTER `renderAsync`, which empties the head it is given
 * before writing its own styles: anything put there earlier is lost.
 */
function addFrameStyles(doc: Document) {
  const style = doc.createElement('style')
  style.textContent = FRAME_CSS
  doc.head.appendChild(style)
}

/**
 * Scale the whole frame document with CSS `zoom`: unlike a transform, it also changes the layout
 * size. The gutter is divided by the scale so it is not scaled with the pages.
 */
function zoomBody(doc: Document, scale: number) {
  doc.body.style.zoom = String(scale)
  doc.body.style.setProperty('--gutter', `${PREVIEW_GUTTER / scale}px`)
}

type Props = {
  /** The .docx file content. */
  bytes: Uint8Array
  controls: PreviewControls
}

export function DocxPreview({ bytes, controls }: Props) {
  const t = useT()
  const { zoom, reportFailure } = controls
  const scrollRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  /** Width of the widest page at its real size, after trimming: what "fit to width" refers to. */
  const [pageWidth, setPageWidth] = useState(0)

  // Render once per document (the parent remounts this component for another file).
  useEffect(() => {
    const doc = frameRef.current?.contentDocument
    if (!doc) return
    let cancelled = false
    doc.open()
    doc.write(FRAME_HTML)
    doc.close()

    void renderAsync(bytes, doc.body, doc.head, DOCX_RENDER_OPTIONS)
      .then(() => {
        if (cancelled) return
        // Before measuring the pages: the styles change the layout.
        addFrameStyles(doc)
        const pages = [...doc.querySelectorAll<HTMLElement>('section.docx')]
        pages.forEach(trimPageMargins)
        setPageWidth(pages.reduce((widest, page) => Math.max(widest, page.offsetWidth), 0))
        setStatus('ready')
      })
      .catch(() => {
        if (cancelled) return
        setStatus('error')
        reportFailure()
      })

    return () => {
      cancelled = true
    }
  }, [bytes, reportFailure])

  // Fit the pages to the dock, times the zoom; again whenever either changes.
  useEffect(() => {
    const scroller = scrollRef.current
    const frame = frameRef.current
    const doc = frame?.contentDocument
    if (status !== 'ready' || !scroller || !frame || !doc?.body) return

    // Size the frame to the document's full (zoomed) height: the outer container scrolls it.
    // Collapsing it first makes scrollHeight measure the content, not the current frame height,
    // so the frame can also shrink (smaller zoom). Both writes land in one task: observers only see
    // the final height, and the scroll position is put back in case the browser clamped it.
    const syncHeight = () => {
      const top = scroller.scrollTop
      frame.style.height = '0px'
      frame.style.height = `${doc.documentElement.scrollHeight}px`
      scroller.scrollTop = top
    }
    const fit = () => {
      const available = scroller.clientWidth
      if (available === 0) return
      const before = {
        top: scroller.scrollTop / Math.max(1, scroller.scrollHeight),
        centre: (scroller.scrollLeft + available / 2) / Math.max(1, scroller.scrollWidth),
      }
      // Width of a page on screen. No page found (empty document): just apply the zoom.
      const width = Math.max(1, available - 2 * PREVIEW_GUTTER) * zoom
      zoomBody(doc, pageWidth > 0 ? width / pageWidth : zoom)
      frame.style.width = `${Math.max(available, Math.round(width + 2 * PREVIEW_GUTTER))}px`
      syncHeight()
      // Keep the same point of the document in view.
      scroller.scrollTop = before.top * scroller.scrollHeight
      scroller.scrollLeft = before.centre * scroller.scrollWidth - available / 2
    }

    fit()
    if (typeof ResizeObserver === 'undefined') return
    // The container, not the frame: the frame's own size is what `fit` changes.
    const observer = new ResizeObserver(fit)
    observer.observe(scroller)
    // Late layout changes (web fonts, images) change the height without a width change.
    const bodyObserver = new ResizeObserver(syncHeight)
    bodyObserver.observe(doc.body)
    return () => {
      observer.disconnect()
      bodyObserver.disconnect()
    }
  }, [status, zoom, pageWidth])

  const ready = status === 'ready'
  const getArea = useCallback(() => {
    const frame = frameRef.current
    const content = frame?.contentDocument?.body
    // The frame wraps the zoomed body exactly, so it gives the scale of positions inside of it.
    return ready && frame && content && scrollRef.current ? { content, scroller: scrollRef.current, wrapper: frame } : null
  }, [ready])
  useDomSearch(controls, getArea)

  return (
    // Stable scrollbar gutter: a scrollbar appearing must not narrow the pages, which would refit
    // them, change the height and could toggle the scrollbar again.
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto pb-12 [scrollbar-gutter:stable]">
      {status === 'loading' ? (
        <p className="absolute inset-x-0 top-0 p-6 text-center text-xs font-medium text-muted-foreground animate-pulse">
          {t('khub_file.loading')}
        </p>
      ) : null}
      {status === 'error' ? (
        <p className="absolute inset-x-0 top-0 p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
      ) : null}
      <iframe
        ref={frameRef}
        title={t('dock.tab_file')}
        // No allow-scripts / allow-popups / allow-top-navigation: see the module header.
        sandbox="allow-same-origin"
        scrolling="no"
        className="pointer-events-none block border-0"
        // The frame's document is light: with a different scheme on the element (dark theme) the
        // engine would paint it an opaque white backdrop instead of letting the canvas through.
        style={{ visibility: status === 'ready' ? 'visible' : 'hidden', colorScheme: 'light' }}
        data-testid="docx-frame"
      />
    </div>
  )
}
