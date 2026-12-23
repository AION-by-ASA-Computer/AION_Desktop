/**
 * Gives a callback one identity for the whole life of the component that owns it.
 *
 * Role: the chat hands event handlers to memoised message rows. Those handlers are rebuilt at every
 * render of the view (several times a second while a turn streams), and a new function would make
 * `memo` render every stored message again. The returned function never changes and always calls
 * the handler of the latest render, so it cannot act on stale state.
 * Only for event handlers: calling it while rendering would run the handler of the previous render.
 * Used by: `chat/components/MessageList.tsx`.
 */
import { useCallback, useLayoutEffect, useRef } from 'react'

/** @param callback handler of the current render; its arguments and result pass through unchanged */
export function useStableCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(callback)
  // Layout effect: updated before the user can click on what this render painted.
  useLayoutEffect(() => {
    latest.current = callback
  })
  return useCallback((...args: Args) => latest.current(...args), [])
}
