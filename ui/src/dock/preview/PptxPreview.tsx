/**
 * PowerPoint (.pptx) renderer of the dock file preview, built on `@aiden0z/pptx-renderer`
 * (Apache-2.0; bundles mtx-decompressor, MPL-2.0, unmodified — see THIRD_PARTY_NOTICES).
 *
 * Role: renders every slide as HTML/SVG in a vertical list fitted to the dock width, read-only.
 * The library is built for untrusted decks: ZIP limits against zip bombs, external media blocked
 * (`externalMedia: 'block'` — the desktop must not fetch URLs embedded in a document), and the
 * EMF/SmartArt PDF fallback uses the pdf.js already bundled for the PDF viewer (no CDN).
 * Fidelity is good but not PowerPoint's, so a notice suggests "open with system app" for edits.
 * Loaded lazily by `dock/FilePreview.tsx` (the renderer + ECharts stay out of the main bundle).
 */
import { useEffect, useRef, useState } from 'react'
import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer'

import { useT } from '@/i18n/use-t'
import { PREVIEW_NOTICE } from './preview-ui'

// Bundled pdf.js (Vite `?url`), used only for EMF previews that embed a PDF (e.g. SmartArt).
import pdfModuleUrl from 'pdfjs-dist/build/pdf.min.mjs?url'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** @param bytes the .pptx file content */
export function PptxPreview({ bytes }: { bytes: Uint8Array }) {
  const t = useT()
  const scrollRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  // Build the viewer once per deck (the parent remounts this component for another file).
  useEffect(() => {
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!container || !scroll) return
    let cancelled = false
    let viewer: PptxViewer | null = null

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
        viewer = v
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })

    return () => {
      cancelled = true
      container.removeEventListener('click', onClick)
      viewer?.destroy()
    }
  }, [bytes])

  return (
    <>
      <p className={PREVIEW_NOTICE}>{t('dock.file.approximate_preview')}</p>
      {status === 'loading' ? (
        <p className="p-6 text-center text-xs font-medium text-muted-foreground animate-pulse">{t('khub_file.loading')}</p>
      ) : null}
      {status === 'error' ? (
        <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
      ) : null}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-muted/10 p-3">
        <div ref={containerRef} data-testid="pptx-container" />
      </div>
    </>
  )
}
