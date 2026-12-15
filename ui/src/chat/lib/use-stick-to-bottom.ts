/**
 * Keeps a scrolling chat pinned to the newest content while the user has not scrolled away.
 *
 * Role: the vendor `ChatWorkspace` inlines this behaviour (distance thresholds + ResizeObserver).
 * Auto-scroll turns OFF when the user scrolls more than `LEAVE_PX` above the bottom and back ON
 * when they return within `RETURN_PX` — the gap between the two (hysteresis) prevents the stream's
 * own growth from flipping the state; only upward scrolls can unpin. Used by: `MessageList`.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react'

/** Distance from the bottom (px) beyond which the user is considered to have scrolled away. */
const LEAVE_PX = 120
/** Distance from the bottom (px) within which auto-scroll resumes. */
const RETURN_PX = 80

/** Pure decision used by the scroll handler (exported for tests). */
export function nextStick(prev: boolean, distanceFromBottom: number): boolean {
  if (distanceFromBottom > LEAVE_PX) return false
  if (distanceFromBottom <= RETURN_PX) return true
  return prev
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
    const onScroll = () => {
      const top = scroller.scrollTop
      const movedUp = top < lastTopRef.current - 1
      lastTopRef.current = top
      // While sticking, only an upward scroll can unpin; downward/neutral moves are ours or the browser's.
      if (stickRef.current && !movedUp) return
      stickRef.current = nextStick(stickRef.current, scroller.scrollHeight - top - scroller.clientHeight)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    // Content growth (streamed tokens, expanding tool cards) re-pins when sticking.
    const ro = typeof ResizeObserver !== 'undefined' && content ? new ResizeObserver(() => scrollToBottom()) : null
    if (ro && content) ro.observe(content)
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      ro?.disconnect()
    }
  }, [scrollRef, contentRef, scrollToBottom])

  return scrollToBottom
}
