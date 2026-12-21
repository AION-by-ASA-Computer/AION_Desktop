/**
 * Image renderer of the dock file preview (png, jpg, gif, webp, svg, …).
 *
 * Role: shows an image of the chat fitted to the dock width; a click toggles "actual size" so
 * small details can be inspected with scrolling. SVGs go through `<img>` on purpose: an SVG in an
 * `<img>` never runs its scripts or loads external resources, unlike inline SVG.
 * Used by: `dock/FilePreview.tsx`.
 */
import { useState } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/**
 * @param url object URL of the image bytes, typed with the image MIME (owned by `FilePreview`)
 * @param name file name, used as alt text
 */
export function ImagePreview({ url, name }: { url: string; name: string }) {
  const t = useT()
  const [actualSize, setActualSize] = useState(false)
  const [failed, setFailed] = useState(false)

  if (failed) {
    return <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
  }
  return (
    // Checkerboard background so transparent PNG/SVG areas stay readable in both themes.
    <div
      className={cn(
        'min-h-0 flex-1 overflow-auto p-4 bg-[length:16px_16px] bg-[conic-gradient(var(--color-muted)_25%,transparent_0_50%,var(--color-muted)_0_75%,transparent_0)]',
        actualSize ? '' : 'flex items-start justify-center',
      )}
    >
      <img
        src={url}
        alt={name}
        onError={() => setFailed(true)}
        onClick={() => setActualSize((v) => !v)}
        title={actualSize ? t('dock.file.fit_width') : t('dock.file.actual_size')}
        className={cn(
          'rounded-sm shadow-md',
          actualSize ? 'max-w-none cursor-zoom-out' : 'max-w-full h-auto cursor-zoom-in',
        )}
      />
    </div>
  )
}
