/** Tests of the continuous PDF geometry (`pdf-layout.ts`): positions, drawn pages, zoom, canvas cap. */
import { describe, expect, it } from 'vitest'

import { canvasPixelRatio, keepPosition, layoutPages, PAGE_GAP, pageAt, visiblePages } from './pdf-layout'

/** Ten square pages, 100px each at width 100. */
const square = Array.from({ length: 10 }, () => ({ width: 50, height: 50 }))
const layout = layoutPages(square, 100)

describe('layoutPages', () => {
  /** Mixed orientations share the width and keep their own proportions; no gap after the last page. */
  it('stacks pages of different shapes', () => {
    const mixed = layoutPages([{ width: 100, height: 200 }, { width: 200, height: 100 }], 100)
    expect(mixed).toEqual({ tops: [0, 200 + PAGE_GAP], heights: [200, 50], total: 250 + PAGE_GAP })
  })

  /** A PDF without pages has no height instead of a negative one. */
  it('handles an empty document', () => {
    expect(layoutPages([], 100).total).toBe(0)
    expect(visiblePages(layoutPages([], 100), 0, 500)).toEqual([])
  })
})

describe('scrolling', () => {
  /** The page number follows the scroll and stays valid past both ends. */
  it('finds the page at a position', () => {
    expect(pageAt(layout, -10)).toBe(0)
    expect(pageAt(layout, 107)).toBe(0) // the gap belongs to the page above
    expect(pageAt(layout, 100 + PAGE_GAP)).toBe(1)
    expect(pageAt(layout, 99999)).toBe(9)
  })

  /** Only the viewport and one page on each side are drawn, however long the document is. */
  it('draws the visible pages and their neighbours', () => {
    expect(visiblePages(layout, 0, 50)).toEqual([0, 1])
    expect(visiblePages(layout, 5 * (100 + PAGE_GAP), 50)).toEqual([4, 5, 6])
    expect(visiblePages(layout, 99999, 50)).toEqual([8, 9])
  })

  /** Zooming in while halfway through page 3 stays halfway through page 3. */
  it('keeps the reading position across zoom', () => {
    const zoomed = layoutPages(square, 200)
    expect(keepPosition(layout, zoomed, 2 * (100 + PAGE_GAP) + 50)).toBe(2 * (200 + PAGE_GAP) + 100)
  })
})

describe('canvasPixelRatio', () => {
  /** Normal pages use the screen's ratio; huge ones are drawn coarser to stay under the cap. */
  it('caps the canvas size', () => {
    expect(canvasPixelRatio(600, 850, 2)).toBe(2)
    const ratio = canvasPixelRatio(4000, 6000, 2)
    expect(4000 * ratio * 6000 * ratio).toBeLessThanOrEqual(16_000_001)
  })
})
