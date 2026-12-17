/**
 * Keeps a scrolling chat pinned to the newest content while the user has not scrolled away.
 *
 * Role: the vendor `ChatWorkspace` inlines this behaviour (distance thresholds + ResizeObserver).
 * Auto-scroll turns OFF when the user scrolls more than `LEAVE_PX` above the bottom and back ON
 * when they return within `RETURN_PX` — the gap between the two (hysteresis) prevents the stream's
 * own growth from flipping the state; only upward scrolls can unpin.
 *
 * Not every upward scroll is the user's. WebKit, the engine of the macOS app, clamps `scrollTop` as
 * soon as a layout leaves less to scroll, and never restores it. That happens for an instant when
 * React swaps a block (live turn → stored message, plain → highlighted code: laid out between removal
 * and insertion) and at every keystroke of a multi-line draft (the composer collapses its textarea to
 * measure it). Those jumps are told apart by `isLayoutJump` and undone. Used by: `MessageList`.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react'

/** Distance from the bottom (px) beyond which the user is considered to have scrolled away. */
const LEAVE_PX = 120
/** Distance from the bottom (px) within which auto-scroll resumes. */
const RETURN_PX = 80
/**
 * Frames after a DOM change in which an upward scroll may still be its side effect: the layout runs in
 * one frame and its scroll event in the next, plus one of margin. Frames and not milliseconds,
 * because a long task (syntax highlighting) can delay both.
 */
const LAYOUT_SETTLE_FRAMES = 3
/** How long (ms) after an upward gesture the scrolling it started still belongs to the user. */
const GESTURE_WINDOW_MS = 500
/** Keys that scroll a page up (Space does so only with Shift). */
const SCROLL_UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

/** Pure decision used by the scroll handler (exported for tests). */
export function nextStick(prev: boolean, distanceFromBottom: number): boolean {
  if (distanceFromBottom > LEAVE_PX) return false
  if (distanceFromBottom <= RETURN_PX) return true
  return prev
}

/**
 * True when an upward scroll was caused by the layout and not by the user: the chat's DOM has just
 * changed and no gesture explains the move. Without a recent DOM change the scroll is trusted even
 * with no gesture seen (assistive technology scrolls without input events). Exported for tests.
 *
 * @param layoutSettling the DOM changed within the last `LAYOUT_SETTLE_FRAMES` frames
 * @param sinceGesture ms since the user's last scroll gesture
 */
export function isLayoutJump(layoutSettling: boolean, sinceGesture: number): boolean {
  return layoutSettling && sinceGesture > GESTURE_WINDOW_MS
}

/**
 * @param scrollRef the scrolling element
 * @param contentRef the element whose size changes as messages/stream grow
 * @returns `scrollToBottom(force)`; with `force` it also re-enables sticking (user sent a message)
 */
export function useStickToBottom(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
): (force?: boolean) => void {
  const stickRef = useRef(true)
  // Previous scrollTop: lets the handler tell an upward user scroll from a downward/neutral move
  // caused by our own pin or by browser scroll-anchoring after a late layout jump (highlighted
  // code, mermaid, images), which must never count as the user leaving.
  const lastTopRef = useRef(0)

  const scrollToBottom = useCallback(
    (force = false) => {
      const el = scrollRef.current
      if (!el) return
      if (force) stickRef.current = true
      if (!stickRef.current) return
      el.scrollTop = el.scrollHeight
      lastTopRef.current = el.scrollTop
    },
    [scrollRef],
  )

  useEffect(() => {
    const scroller = scrollRef.current
    const content = contentRef.current
    if (!scroller) return
    // Frames left before the last DOM change counts as settled (see `isLayoutJump`).
    let settleFrames = 0
    let settleRaf = 0
    const countFrame = () => {
      settleFrames -= 1
      settleRaf = settleFrames > 0 ? requestAnimationFrame(countFrame) : 0
    }
    const onMutation = () => {
      settleFrames = LAYOUT_SETTLE_FRAMES
      if (!settleRaf) settleRaf = requestAnimationFrame(countFrame)
    }

    // Time of the last user gesture that can scroll the transcript up.
    let gestureAt = -Infinity
    const onGesture = () => {
      gestureAt = performance.now()
    }
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) onGesture()
    }
    // A pressed pointer covers dragging the scrollbar, autoscroll while selecting text and links that
    // scroll to a citation; moves count only while a button is held.
    const onPointerMove = (e: PointerEvent) => {
      if (e.buttons !== 0) onGesture()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      // In a text field (the composer) these keys move the caret, not the transcript.
      if (e.target instanceof HTMLElement && e.target.matches('textarea, input, [contenteditable="true"]')) return
      if (SCROLL_UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) onGesture()
    }

    const onScroll = () => {
      const top = scroller.scrollTop
      const movedUp = top < lastTopRef.current - 1
      if (movedUp && isLayoutJump(settleFrames > 0, performance.now() - gestureAt)) {
        // Scroll events run before paint, so undoing the jump here is invisible. A reader who had
        // scrolled away goes back to where they were, everyone else to the bottom.
        if (stickRef.current) scrollToBottom()
        else {
          scroller.scrollTop = lastTopRef.current
          lastTopRef.current = scroller.scrollTop
        }
        return
      }
      lastTopRef.current = top
      // While sticking, only an upward scroll can unpin; downward/neutral moves are ours or the browser's.
      if (stickRef.current && !movedUp) return
      stickRef.current = nextStick(stickRef.current, scroller.scrollHeight - top - scroller.clientHeight)
    }

    // `cleanup` removes every listener below at once.
    const cleanup = new AbortController()
    const passive = { passive: true, signal: cleanup.signal }
    scroller.addEventListener('scroll', onScroll, passive)
    scroller.addEventListener('wheel', onWheel, passive)
    scroller.addEventListener('touchmove', onGesture, passive)
    scroller.addEventListener('pointerdown', onGesture, passive)
    // On window: a drag may leave the scroller, and keys go to whatever has the focus.
    window.addEventListener('pointermove', onPointerMove, passive)
    window.addEventListener('keydown', onKeyDown, passive)

    // The parent also holds the composer, whose inline height and classes resize this viewport.
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(onMutation) : null
    mo?.observe(scroller.parentElement ?? scroller, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    })

    // Re-pin when sticking: on content growth (streamed tokens, expanding tool cards) and when the
    // viewport itself resizes (the composer grows with a multi-line draft and would hide the end).
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => scrollToBottom()) : null
    if (ro) {
      ro.observe(scroller)
      if (content) ro.observe(content)
    }
    return () => {
      cleanup.abort()
      cancelAnimationFrame(settleRaf)
      mo?.disconnect()
      ro?.disconnect()
    }
  }, [scrollRef, contentRef, scrollToBottom])

  return scrollToBottom
}
