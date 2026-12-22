/**
 * Geometry of the continuous PDF view: where each page sits in the scrolled column.
 *
 * Role: pure calculations behind `PdfPreview.tsx`, which draws only the pages near the viewport
 * (each page is a full canvas) and therefore must know the position of all the others beforehand.
 */
import { PREVIEW_GUTTER } from './preview-ui'

/** Natural size of a page (PDF points; only the proportions matter here). */
export type PageSize = { width: number; height: number }

/** Column of pages at a given width; `tops`/`heights` are in CSS px, indexed from 0. */
export type PdfLayout = { tops: number[]; heights: number[]; total: number }

/** Vertical gap between two pages, in px: the same space the sheets keep from the canvas edges. */
export const PAGE_GAP = PREVIEW_GUTTER

/** Place the pages one below the other, every page as wide as `pageWidth`. */
export function layoutPages(sizes: PageSize[], pageWidth: number): PdfLayout {
  const tops: number[] = []
  const heights: number[] = []
  let y = 0
  for (const size of sizes) {
    const height = Math.round((pageWidth * size.height) / size.width)
    tops.push(y)
    heights.push(height)
    y += height + PAGE_GAP
  }
  return { tops, heights, total: Math.max(0, y - PAGE_GAP) }
}

/** Index of the page at height `y` (a gap belongs to the page above it). */
export function pageAt(layout: PdfLayout, y: number): number {
  let low = 0
  let high = Math.max(0, layout.tops.length - 1)
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if ((layout.tops[mid] as number) <= y) low = mid
    else high = mid - 1
  }
  return low
}

/** Pages to draw: those in the viewport plus one on each side, so slow scrolling never shows blanks. */
export function visiblePages(layout: PdfLayout, scrollTop: number, viewportHeight: number): number[] {
  if (layout.tops.length === 0) return []
  const first = Math.max(0, pageAt(layout, scrollTop) - 1)
  const last = Math.min(layout.tops.length - 1, pageAt(layout, scrollTop + viewportHeight) + 1)
  return Array.from({ length: last - first + 1 }, (_, i) => first + i)
}

/** Scroll position in `next` that shows the same point of the document as `scrollTop` in `prev`. */
export function keepPosition(prev: PdfLayout, next: PdfLayout, scrollTop: number): number {
  const page = pageAt(prev, scrollTop)
  const prevHeight = prev.heights[page]
  const nextTop = next.tops[page]
  if (!prevHeight || nextTop === undefined) return scrollTop
  const fraction = Math.min(1, (scrollTop - (prev.tops[page] as number)) / prevHeight)
  return nextTop + fraction * (next.heights[page] as number)
}

/**
 * Canvas pixels allowed per page. A page at 300% on a Retina screen would need over 100 MB, times
 * the pages drawn at once; WebKit also refuses to draw canvases that are too large.
 */
const MAX_CANVAS_PIXELS = 16_000_000

/** Pixel ratio for a page of this CSS size: the screen's, lowered when the canvas would be too big. */
export function canvasPixelRatio(width: number, height: number, screenRatio: number): number {
  if (width <= 0 || height <= 0) return screenRatio
  return Math.min(screenRatio, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)))
}
