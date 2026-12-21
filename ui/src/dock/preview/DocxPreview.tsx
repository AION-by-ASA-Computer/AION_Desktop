/**
 * Word (.docx) renderer of the dock file preview, built on `docx-preview` (Apache-2.0).
 *
 * Role: renders the document's pages as HTML, scaled down to the dock width, read-only.
 * Isolation: the output goes into an iframe sandboxed WITHOUT `allow-scripts` — the desktop
 * WebView has no CSP (src-tauri/tauri.conf.json), and documents are untrusted input (uploads or
 * agent output), so even if the converter let markup through, nothing in it could run. The iframe
 * also keeps the document's CSS from leaking into the app (and the app's Tailwind out of the page).
 * `allow-same-origin` is needed only so this component can write into the frame's document.
 * Scrolling: the frame never scrolls itself. It is sized to the full height of the rendered document
 * and a regular `overflow-auto` container of the app scrolls it, like the other previews. Scrolling
 * inside the frame (with the CSS `zoom` used to fit the page) did not respond to the wheel in the
 * macOS WebView. The frame also ignores pointer events, so the wheel always reaches that container.
 * That also makes links inert (following one would navigate the frame or the WebView); the cost is
 * that text in the preview cannot be selected (the "open with system app" button covers that).
 * Loaded lazily by `dock/FilePreview.tsx` (docx-preview + JSZip stay out of the main bundle).
 */
import { useEffect, useRef, useState } from 'react'
import { renderAsync } from 'docx-preview'

import { useT } from '@/i18n/use-t'
import { DOCX_RENDER_OPTIONS } from './docx-options'

/** Base document of the frame: page-like look on a neutral background, tighter than the defaults. */
const FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: #f4f4f5; overflow: hidden; }
  .docx-wrapper { background: transparent !important; padding: 12px !important; align-items: center; }
  .docx-wrapper > section.docx { margin-bottom: 12px !important; box-shadow: 0 1px 4px rgba(0,0,0,.18) !important; }
  a { cursor: default; }
</style></head><body></body></html>`

/** Horizontal room kept around the page when fitting it to the dock (wrapper padding + scrollbar). */
const FIT_GUTTER = 40

/** @param bytes the .docx file content */
export function DocxPreview({ bytes }: { bytes: Uint8Array }) {
  const t = useT()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  // Render once per document (the parent remounts this component for another file).
  useEffect(() => {
    const frame = frameRef.current
    const doc = frame?.contentDocument
    if (!frame || !doc) return
    let cancelled = false
    doc.open()
    doc.write(FRAME_HTML)
    doc.close()

    // Size the frame to the document's full (zoomed) height: the outer container scrolls it.
    // Collapsing it first makes scrollHeight measure the content, not the current frame height,
    // so the frame can also shrink (smaller zoom). Both writes land in one task: observers only see
    // the final height.
    const syncHeight = () => {
      frame.style.height = '0px'
      frame.style.height = `${doc.documentElement.scrollHeight}px`
    }
    // Scale the pages so the widest one fits the dock; never enlarge above 100%.
    const fit = () => {
      const page = doc.querySelector<HTMLElement>('section.docx')
      if (!page || !doc.body) return
      const zoom = Math.min(1, Math.max(0.2, (frame.clientWidth - FIT_GUTTER) / page.offsetWidth))
      doc.body.style.zoom = String(zoom)
      syncHeight()
    }

    // Refit when the dock is resized (the frame's own height changes re-run it harmlessly).
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    observer?.observe(frame)
    const bodyObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncHeight)

    void renderAsync(bytes, doc.body, doc.head, DOCX_RENDER_OPTIONS)
      .then(() => {
        if (cancelled) return
        fit()
        // Late layout changes (web fonts, images) change the height without a width change.
        bodyObserver?.observe(doc.body)
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })

    return () => {
      cancelled = true
      observer?.disconnect()
      bodyObserver?.disconnect()
    }
  }, [bytes])

  return (
    // Stable scrollbar gutter: a scrollbar appearing must not narrow the frame, which would refit the
    // zoom, change the height and could toggle the scrollbar again.
    <div className="relative min-h-0 flex-1 overflow-auto bg-[#f4f4f5] [scrollbar-gutter:stable]">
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
        className="pointer-events-none block w-full border-0"
        style={{ visibility: status === 'ready' ? 'visible' : 'hidden' }}
        data-testid="docx-frame"
      />
    </div>
  )
}
