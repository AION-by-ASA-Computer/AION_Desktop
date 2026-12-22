/**
 * Painting of search matches in the dock file preview, and scrolling to the active one.
 *
 * Role: uses the CSS Custom Highlight API, which colours DOM ranges WITHOUT changing the DOM: the
 * previews are owned by React, by third-party renderers or live in a script-less iframe, and
 * wrapping matches in `<mark>` would break all of them. Colours: `::highlight(aion-find*)` in
 * `styles/desktop.css` (and in the Word frame's own stylesheet).
 * WebViews without the API (WebKit before 17.2) still count and scroll to matches, uncoloured.
 * Used by: `useDomSearch.ts` and the PDF, PowerPoint and spreadsheet renderers.
 */

const ALL = 'aion-find'
const ACTIVE = 'aion-find-active'

/** A window with its constructors: the Word frame has its own `CSS` and `Highlight`. */
type HighlightWindow = Window & typeof globalThis

/** Colour `ranges`, and `active` on top of them. Replaces what was painted before in `win`. */
export function paintHighlights(win: HighlightWindow, ranges: Range[], active: Range | null) {
  const registry = win.CSS?.highlights
  if (!registry || typeof win.Highlight === 'undefined') return
  registry.set(ALL, new win.Highlight(...ranges))
  const top = new win.Highlight(...(active ? [active] : []))
  top.priority = 1
  registry.set(ACTIVE, top)
}

/** Remove every match colour from `win` (search closed, preview unmounted). */
export function clearHighlights(win: HighlightWindow) {
  win.CSS?.highlights?.delete(ALL)
  win.CSS?.highlights?.delete(ACTIVE)
}

/** Room kept around the active match, so it never lands under a sticky header or the very edge. */
const SCROLL_MARGIN = 48
/** More at the bottom, where the preview's floating view bar lies over the document. */
const SCROLL_MARGIN_BOTTOM = 64

/**
 * Content drawn at a CSS `zoom`, and the element outside of the zoom that wraps it exactly (for
 * Word, the iframe itself). Comparing the two gives the real scale and origin of the content.
 */
export type ZoomedContent = { content: Element; wrapper: HTMLElement }

/**
 * Scroll `scroller` so that `target` is visible; does nothing when it already is.
 *
 * @param zoomed needed when `target` is inside zoomed content or in the Word frame. Engines disagree
 *   on whether rects inside a zoomed element are zoomed too, and rects in a frame start at the
 *   frame's corner: positions are therefore measured against the content and rescaled to the wrapper.
 */
export function scrollToTarget(target: Range | Element, scroller: HTMLElement, zoomed?: ZoomedContent) {
  const rect = target.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  let { top, left, width, height } = rect
  if (zoomed) {
    const box = zoomed.content.getBoundingClientRect()
    const origin = zoomed.wrapper.getBoundingClientRect()
    const scaleX = box.width > 0 ? origin.width / box.width : 1
    const scaleY = box.height > 0 ? origin.height / box.height : 1
    top = origin.top + (top - box.top) * scaleY
    left = origin.left + (left - box.left) * scaleX
    width *= scaleX
    height *= scaleY
  }
  // From here on, positions are relative to the visible area of the scroller.
  top -= view.top
  left -= view.left
  if (top < SCROLL_MARGIN || top + height > scroller.clientHeight - SCROLL_MARGIN_BOTTOM) {
    scroller.scrollTop += top - scroller.clientHeight / 2
  }
  if (left < SCROLL_MARGIN || left + width > scroller.clientWidth - SCROLL_MARGIN) {
    scroller.scrollLeft += left - scroller.clientWidth / 2
  }
}
