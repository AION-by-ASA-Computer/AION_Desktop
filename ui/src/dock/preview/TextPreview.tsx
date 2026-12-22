/**
 * Plain-text renderer of the dock file preview (code, json, logs, …): a mono `<pre>` on a sheet that
 * wraps long lines, like the artifact preview. Zoom changes the font size, so lines wrap again at the
 * dock width. Used by `dock/FilePreview.tsx` and `MarkdownPreview` (source view).
 */
import { useCallback, useRef } from 'react'

import { useDomSearch } from './useDomSearch'
import type { PreviewControls } from './usePreviewControls'

/** Font size at 100% zoom, relative to the app's (same as the code blocks of the chat). */
const FONT_SIZE_EM = 0.786

export function TextPreview({ text, controls }: { text: string; controls: PreviewControls }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const preRef = useRef<HTMLPreElement>(null)
  const getArea = useCallback(
    () => (preRef.current && scrollRef.current ? { content: preRef.current, scroller: scrollRef.current } : null),
    [],
  )
  useDomSearch(controls, getArea)

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto p-4 pb-16">
      {/* At least as tall as the view, so a short file is still a page and not a strip. */}
      <div className="preview-sheet min-h-full bg-card p-4">
        <pre
          ref={preRef}
          className="whitespace-pre-wrap break-words font-mono leading-relaxed text-foreground/90"
          style={{ fontSize: `${FONT_SIZE_EM * controls.zoom}em` }}
        >
          {text}
        </pre>
      </div>
    </div>
  )
}
