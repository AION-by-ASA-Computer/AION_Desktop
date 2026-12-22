/**
 * Image renderer of the dock file preview (png, jpg, gif, webp, svg, …).
 *
 * Role: shows an image of the chat centred on the preview canvas (never enlarged at 100%); the toolbar
 * zooms it and a click toggles "actual size", so small details can be inspected with scrolling.
 * SVGs go through `<img>` on purpose: an SVG in an `<img>` never runs its scripts or loads external
 * resources, unlike inline SVG.
 * Used by: `dock/FilePreview.tsx`.
 */
import { useRef, useState } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { PREVIEW_GUTTER } from './preview-ui'
import type { PreviewControls } from './usePreviewControls'

/** Zoom of a click on an image already at its real size (smaller than the dock). */
const SMALL_IMAGE_ZOOM = 2

type Props = {
  /** Object URL of the image bytes, typed with the image MIME (owned by `FilePreview`). */
  url: string
  /** File name, used as alt text. */
  name: string
  controls: PreviewControls
}

export function ImagePreview({ url, name, controls }: Props) {
  const t = useT()
  const { zoom, setZoom, zoomReset, reportFailure } = controls
  const scrollRef = useRef<HTMLDivElement>(null)
  // 0 until loaded, and for SVGs without an intrinsic size: those simply fill the width.
  const [naturalWidth, setNaturalWidth] = useState(0)
  const [failed, setFailed] = useState(false)

  if (failed) {
    return <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
  }

  const zoomed = zoom !== 1
  /** Click: back to fitted, or to one image pixel per CSS pixel. */
  const toggle = () => {
    if (zoomed) return zoomReset()
    const available = (scrollRef.current?.clientWidth ?? 0) - 2 * PREVIEW_GUTTER
    setZoom(available > 0 && naturalWidth > available ? naturalWidth / available : SMALL_IMAGE_ZOOM)
  }

  return (
    <div ref={scrollRef} className="flex min-h-0 flex-1 overflow-auto p-4 pb-16">
      <img
        src={url}
        alt={name}
        onLoad={(e) => setNaturalWidth(e.currentTarget.naturalWidth)}
        onError={() => {
          setFailed(true)
          reportFailure()
        }}
        onClick={toggle}
        title={t(zoomed ? 'dock.file.fit_width' : 'dock.file.actual_size')}
        // Checkerboard under the image only, so transparent PNG/SVG areas stay readable in both
        // themes. `m-auto` centres it and, unlike alignment, keeps every edge scrollable when zoomed.
        className={cn(
          'preview-sheet m-auto block h-auto max-w-none shrink-0 bg-card bg-[length:16px_16px] bg-[conic-gradient(var(--color-muted)_25%,transparent_0_50%,var(--color-muted)_0_75%,transparent_0)]',
          zoomed ? 'cursor-zoom-out' : 'cursor-zoom-in',
        )}
        style={{ width: `calc(${naturalWidth > 0 ? `min(100%, ${naturalWidth}px)` : '100%'} * ${zoom})` }}
      />
    </div>
  )
}
