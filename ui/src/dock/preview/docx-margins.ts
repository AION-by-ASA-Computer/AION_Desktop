/**
 * Page-margin trimming of the Word preview.
 *
 * Role: a Word page spends about a quarter of its width on white margins, which in a narrow dock
 * makes the text tiny. The page is made smaller by exactly what is taken from its margins, so the
 * text column keeps its width and every line breaks where it does in Word.
 * Used by: `DocxPreview.tsx`, once per document after docx-preview has rendered it.
 */

/** Margin left on each side of the page, in page px: the text must breathe inside its sheet. */
export const KEPT_MARGIN = 28

/**
 * How much of one margin can be removed.
 *
 * @param padding the page's margin on that side
 * @param overhang how far content (images, tables) reaches into that margin; it must stay visible,
 *   because the page clips what falls outside of it
 */
export function trimmable(padding: number, overhang: number): number {
  return Math.max(0, padding - Math.max(KEPT_MARGIN, overhang))
}

/** Trim the margins of one rendered page (`section.docx`) in place. Call it before any zoom. */
export function trimPageMargins(page: HTMLElement) {
  const win = page.ownerDocument.defaultView
  if (!win) return
  const style = win.getComputedStyle(page)
  const padding = {
    left: parseFloat(style.paddingLeft) || 0,
    right: parseFloat(style.paddingRight) || 0,
    top: parseFloat(style.paddingTop) || 0,
    bottom: parseFloat(style.paddingBottom) || 0,
  }
  const box = page.getBoundingClientRect()

  // Letterheads, wide tables and floating pictures may sit in the margins: measure how far they go.
  const overhang = { left: 0, right: 0, top: 0, bottom: 0 }
  for (const el of page.querySelectorAll('img, svg, table')) {
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    overhang.left = Math.max(overhang.left, box.left + padding.left - rect.left)
    overhang.right = Math.max(overhang.right, rect.right - (box.right - padding.right))
    // Vertically only out-of-flow content counts: a header's own picture moves with the header.
    if (!el.closest('header, footer')) {
      overhang.top = Math.max(overhang.top, box.top + padding.top - rect.top)
      overhang.bottom = Math.max(overhang.bottom, rect.bottom - (box.bottom - padding.bottom))
    }
  }

  const cut = {
    left: trimmable(padding.left, overhang.left),
    right: trimmable(padding.right, overhang.right),
    top: trimmable(padding.top, overhang.top),
    bottom: trimmable(padding.bottom, overhang.bottom),
  }
  const minHeight = parseFloat(style.minHeight) || 0
  page.style.width = `${box.width - cut.left - cut.right}px`
  page.style.minHeight = `${Math.max(0, minHeight - cut.top - cut.bottom)}px`
  page.style.paddingLeft = `${padding.left - cut.left}px`
  page.style.paddingRight = `${padding.right - cut.right}px`
  page.style.paddingTop = `${padding.top - cut.top}px`
  page.style.paddingBottom = `${padding.bottom - cut.bottom}px`

  // docx-preview pulls header and footer INTO the margins with a negative margin: with the margins
  // gone that would push them off the page, so they become normal content at the top and bottom.
  for (const el of page.querySelectorAll<HTMLElement>(':scope > header, :scope > footer')) {
    el.style.margin = '0'
    el.style.minHeight = '0'
  }
}
