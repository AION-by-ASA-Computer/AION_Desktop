/**
 * Text search for the previews whose whole content is in the DOM (Word, Markdown, plain text).
 *
 * Role: finds the toolbar's query in the rendered document, colours the matches, scrolls to the
 * active one and reports the count. It re-indexes when the content changes, because Markdown keeps
 * rendering after mount (code highlighting, diagrams).
 */
import { useEffect, useRef, useState } from 'react'

import { clearHighlights, paintHighlights, scrollToTarget } from './highlight'
import { findRanges } from './text-search'
import type { PreviewControls, SearchTarget } from './usePreviewControls'

/** Where to search and what to scroll. */
export type DomSearchArea = {
  /** Element holding the whole document. */
  content: HTMLElement
  /** The scroll container around it. */
  scroller: HTMLElement
  /** Unzoomed element wrapping `content` exactly, when `content` is CSS-zoomed or in a frame. */
  wrapper?: HTMLElement
}

/** Quiet time before re-indexing after a change, so a burst of async renders costs one pass. */
const REINDEX_MS = 200

/**
 * @param getArea returns the elements to search, or null while not rendered; must be stable
 *   (`useCallback`), and change when the content is replaced as a whole
 */
export function useDomSearch(controls: PreviewControls, getArea: () => DomSearchArea | null) {
  const { query, target, reportResult } = controls
  // Ranges are kept with their query: for a moment after typing they still belong to the old one.
  const [found, setFound] = useState<{ query: string; ranges: Range[] }>({ query: '', ranges: [] })
  const scrolledTo = useRef<SearchTarget>(null)

  // Search, now and after every change of the content.
  useEffect(() => {
    const content = getArea()?.content
    if (!content || !query) return
    const run = () => {
      const ranges = findRanges(content, query)
      setFound({ query, ranges })
      reportResult({ total: ranges.length })
    }
    let timer = setTimeout(run, 0)
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(run, REINDEX_MS)
    })
    observer.observe(content, { childList: true, characterData: true, subtree: true })
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      reportResult({ total: 0 })
    }
  }, [getArea, query, reportResult])

  // Colour the matches and bring the active one into view.
  useEffect(() => {
    const area = getArea()
    const win = area?.content.ownerDocument.defaultView
    if (!area || !win || !query || found.query !== query) return
    const active = found.ranges[Math.min(target.index, found.ranges.length - 1)] ?? null
    paintHighlights(win, found.ranges, active)
    // Scroll once per request: a re-index must not pull the reader back to the match.
    if (active && scrolledTo.current !== target) {
      scrolledTo.current = target
      revealInside(active, area.content)
      scrollToTarget(active, area.scroller, area.wrapper && { content: area.content, wrapper: area.wrapper })
    }
    return () => clearHighlights(win)
  }, [getArea, query, found, target])
}

/**
 * Scroll the boxes with their own horizontal scrollbar (code blocks, wide tables) up to `content`.
 * Box and range share the same zoom, so an approximate offset is enough to uncover the match.
 */
function revealInside(range: Range, content: HTMLElement) {
  for (let el = range.startContainer.parentElement; el && el !== content; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth || el.clientWidth === 0) continue
    const overflow = el.ownerDocument.defaultView?.getComputedStyle(el).overflowX
    if (overflow === 'auto' || overflow === 'scroll') scrollToTarget(range, el)
  }
}
