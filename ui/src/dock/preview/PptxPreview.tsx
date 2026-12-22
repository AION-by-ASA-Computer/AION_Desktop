/**
 * PowerPoint (.pptx) renderer of the dock file preview, built on `@aiden0z/pptx-renderer`
 * (Apache-2.0; bundles mtx-decompressor, MPL-2.0, unmodified — see THIRD_PARTY_NOTICES).
 *
 * Role: renders every slide as HTML/SVG in a vertical list fitted to the dock width times the
 * toolbar zoom, read-only. Search uses the library's text index, because only the slides near the
 * viewport are in the DOM: matching words are coloured, and the text box of the active match (the
 * library locates boxes, not words) gets a frame.
 * The library is built for untrusted decks: ZIP limits against zip bombs, external media blocked
 * (`externalMedia: 'block'` — the desktop must not fetch URLs embedded in a document), and the
 * EMF/SmartArt PDF fallback uses the pdf.js already bundled for the PDF viewer (no CDN).
 * Fidelity is good but not PowerPoint's, so a notice suggests "open with system app" for edits.
 * Loaded lazily by `dock/FilePreview.tsx` (the renderer + ECharts stay out of the main bundle).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildTextIndex, PptxViewer, RECOMMENDED_ZIP_LIMITS, type TextSearchResult } from '@aiden0z/pptx-renderer'

import { useT } from '@/i18n/use-t'
import { clearHighlights, paintHighlights, scrollToTarget } from './highlight'
import { PREVIEW_NOTICE } from './preview-ui'
import { findMatches, findRanges, foldText, MAX_MATCHES } from './text-search'
import type { PreviewControls, SearchTarget } from './usePreviewControls'

// Bundled pdf.js (Vite `?url`), used only for EMF previews that embed a PDF (e.g. SmartArt).
import pdfModuleUrl from 'pdfjs-dist/build/pdf.min.mjs?url'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** Frame around the text box of the active match (same orange as `::highlight(aion-find-active)`). */
const ACTIVE_BOX = {
  scrollIntoView: false,
  borderColor: 'rgb(249 115 22 / 0.9)',
  backgroundColor: 'rgb(249 115 22 / 0.12)',
  boxShadow: 'none',
  padding: 4,
}

/** Searchable text of every slide; empty if a damaged slide cannot be read. */
function readSlideTexts(viewer: PptxViewer) {
  try {
    const deck = viewer.presentationData
    return deck ? buildTextIndex(deck).map((entry) => ({ entry, text: foldText(entry.text) })) : []
  } catch {
    return []
  }
}

type Props = {
  /** The .pptx file content. */
  bytes: Uint8Array
  controls: PreviewControls
}

export function PptxPreview({ bytes, controls }: Props) {
  const t = useT()
  const { zoom, query, target, reportResult, reportFailure } = controls
  const scrollRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [viewer, setViewer] = useState<PptxViewer | null>(null)
  // Slides are mounted while scrolling and rebuilt on zoom: this counts those events, to repaint.
  const [drawn, setDrawn] = useState(0)

  // Build the viewer once per deck (the parent remounts this component for another file).
  useEffect(() => {
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!container || !scroll) return
    let cancelled = false
    let opened: PptxViewer | null = null

    // Hyperlinks in slides are inert: following them would navigate the app's WebView.
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('a')) e.preventDefault()
    }
    container.addEventListener('click', onClick)

    void PptxViewer.open(bytes, container, {
      fitMode: 'contain',
      zipLimits: RECOMMENDED_ZIP_LIMITS,
      externalMedia: 'block',
      pdfjs: { moduleUrl: pdfModuleUrl, workerUrl: pdfWorkerUrl },
      // Large decks: parse slides/media on demand and mount only what is near the viewport.
      lazySlides: true,
      lazyMedia: true,
      scrollContainer: scroll,
      listOptions: { windowed: true, initialSlides: 3, batchSize: 3, showSlideLabels: true },
    })
      .then((v) => {
        if (cancelled) {
          v.destroy()
          return
        }
        opened = v
        setViewer(v)
        setStatus('ready')
      })
      .catch(() => {
        if (cancelled) return
        setStatus('error')
        reportFailure()
      })

    return () => {
      cancelled = true
      container.removeEventListener('click', onClick)
      opened?.destroy()
    }
  }, [bytes, reportFailure])

  // Every render of the library (zoom, dock resize) empties the list, which resets the scroll:
  // remember the reading position as a fraction of the list and put it back afterwards.
  useEffect(() => {
    const scroll = scrollRef.current
    if (!viewer || !scroll) return
    let rendering = false
    let position = { top: 0, centre: 0.5 }
    const remember = () => {
      // Scroll events during a render come from the emptied list, not from the reader.
      if (rendering) return
      position = {
        top: scroll.scrollTop / Math.max(1, scroll.scrollHeight),
        centre: (scroll.scrollLeft + scroll.clientWidth / 2) / Math.max(1, scroll.scrollWidth),
      }
    }
    const onStart = () => {
      rendering = true
    }
    const onComplete = () => {
      rendering = false
      scroll.scrollTop = position.top * scroll.scrollHeight
      scroll.scrollLeft = position.centre * scroll.scrollWidth - scroll.clientWidth / 2
      setDrawn((n) => n + 1)
    }
    const onSlide = () => setDrawn((n) => n + 1)
    scroll.addEventListener('scroll', remember, { passive: true })
    viewer.on('renderstart', onStart).on('rendercomplete', onComplete).on('sliderendered', onSlide)
    return () => {
      scroll.removeEventListener('scroll', remember)
      viewer.off('renderstart', onStart).off('rendercomplete', onComplete).off('sliderendered', onSlide)
    }
  }, [viewer])

  useEffect(() => {
    // No-op in the library when the zoom is unchanged (first run).
    void viewer?.setZoom(zoom * 100)
  }, [viewer, zoom])

  // --- Search -------------------------------------------------------------------------------------

  const searching = query !== ''
  // Reading the text parses every slide, so it waits for the first search.
  const texts = useMemo(() => (viewer && searching ? readSlideTexts(viewer) : []), [viewer, searching])
  const matches = useMemo(() => {
    const all: TextSearchResult[] = []
    if (!query) return all
    for (const { entry, text } of texts) {
      for (const { start, end } of findMatches(text, query, MAX_MATCHES - all.length)) {
        all.push({ ...entry, matchStart: start, matchEnd: end, snippet: '' })
      }
    }
    return all
  }, [query, texts])
  useEffect(() => reportResult({ total: matches.length }), [matches, reportResult])

  // Colour the words on the mounted slides, frame the active box and bring it into view.
  const scrolledTo = useRef<SearchTarget>(null)
  useEffect(() => {
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!viewer || !container || !scroll || matches.length === 0) return
    let cancelled = false
    // Only the slide itself: the "Slide N" label below it is not part of the deck.
    const slides = container.querySelectorAll('[data-slide-index] > :first-child')
    paintHighlights(window, [...slides].flatMap((slide) => findRanges(slide, query)), null)
    const active = matches[Math.min(target.index, matches.length - 1)] as TextSearchResult
    // Mounts the slide when needed; that fires `sliderendered`, and this effect runs again.
    void viewer
      .highlightSearchResult(active, ACTIVE_BOX)
      .then((box) => {
        if (cancelled) return box?.dispose()
        if (!box || scrolledTo.current === target) return
        scrolledTo.current = target
        scrollToTarget(box.element, scroll)
      })
      // A slide that fails to render has no box; the counter still works.
      .catch(() => undefined)
    return () => {
      cancelled = true
      viewer.clearSearchHighlights()
      clearHighlights(window)
    }
  }, [viewer, query, matches, target, drawn])

  return (
    <>
      <p className={PREVIEW_NOTICE}>{t('dock.file.approximate_preview')}</p>
      {status === 'loading' ? (
        <p className="p-6 text-center text-xs font-medium text-muted-foreground animate-pulse">{t('khub_file.loading')}</p>
      ) : null}
      {status === 'error' ? (
        <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
      ) : null}
      {/* Stable gutter: a scrollbar that appears must not change the width and redraw every slide. */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto p-4 pb-16 [scrollbar-gutter:stable]">
        {/* The library sets a 20px margin between slides inline, hence the `!`. */}
        <div
          ref={containerRef}
          className="[&>[data-slide-index]]:mb-4! [&>[data-slide-index]>:first-child]:rounded-[3px] [&>[data-slide-index]>:first-child]:[box-shadow:var(--preview-sheet-shadow)]!"
          data-testid="pptx-container"
        />
      </div>
    </>
  )
}
