/**
 * Placement of the menus that open from the composer (agent, permissions).
 *
 * Role: the composer sits at the bottom of the pane in a chat and in the middle of it when the chat is
 * empty, the window can be small and the right dock narrows the pane, which clips what overflows it. So the
 * side, the size and the horizontal position are computed from the free space when a menu opens.
 * Used by: `ProfileSelectorDropdown`, `PermissionModeMenu`.
 */
import type { CSSProperties } from 'react'

/** Space in px kept between a menu and the edges of the chat pane. */
const MENU_MARGIN = 12

export type MenuPlacement = {
  /** Open below the trigger instead of above it. */
  below: boolean
  /** Size and position, for an absolutely positioned menu inside the trigger's `relative` wrapper. */
  style: CSSProperties
}

/**
 * Opens above the trigger, or below it when there is more room there, and moves left as much as needed to
 * stay inside the pane.
 *
 * @param width full width of the menu in px
 * @param height full height in px, before it is limited to the free space
 */
export function placeMenu(trigger: HTMLElement, width: number, height: number): MenuPlacement {
  const rect = trigger.getBoundingClientRect()
  // The chat pane, or any other page marking its own bounds with `data-menu-bounds` (the project page:
  // its main column is narrower than the window because the side panel sits beside it and its scroll
  // container clips whatever overflows it).
  const pane = (trigger.closest('#chat-pane, [data-menu-bounds]') ?? document.documentElement).getBoundingClientRect()
  const above = rect.top - pane.top
  const under = pane.bottom - rect.bottom
  const below = above < height && under > above
  const fitting = Math.min(width, pane.width - MENU_MARGIN * 2)
  return {
    below,
    style: {
      width: fitting,
      left: Math.min(0, pane.right - MENU_MARGIN - fitting - rect.left),
      maxHeight: Math.min(height, (below ? under : above) - MENU_MARGIN * 2),
    },
  }
}
