/**
 * Panel of a chat row's menu, with the layer behind it that closes it.
 *
 * Role: the same entries open in two ways. From the "..." button the panel hangs under the row, as in
 * AION_Agents; from a right-click it appears at the pointer. The second one is drawn in a portal with fixed
 * positioning, because the conversation list scrolls and would clip a panel placed inside it.
 * Used by: `ConversationRow`, which owns the open state and passes the entries as children.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/cn";

/** Viewport position (CSS pixels) of the right-click. */
export type MenuPoint = { x: number; y: number };

/** Minimum distance kept between the panel and the window edges. */
const EDGE_MARGIN = 8;

const PANEL =
  "z-50 w-52 rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl animate-in fade-in-0 zoom-in-95 duration-150";

/**
 * The menu panel.
 *
 * @param point where the user right-clicked; null = opened by the "..." button, under the row
 * @param onClose called on a click outside and on Escape
 */
export function RowMenu({
  point,
  onClose,
  children,
}: {
  point: MenuPoint | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: point?.x ?? 0, top: point?.y ?? 0 });

  // Near the right or bottom edge the panel moves back inside the window. Its size depends on the entries,
  // so it is measured, before the first paint. `offset*` ignores the zoom of the entrance animation.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!point || !panel) return;
    setPosition({
      left: Math.max(EDGE_MARGIN, Math.min(point.x, window.innerWidth - panel.offsetWidth - EDGE_MARGIN)),
      top: Math.max(EDGE_MARGIN, Math.min(point.y, window.innerHeight - panel.offsetHeight - EDGE_MARGIN)),
    });
  }, [point]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The "new folder" field of the submenu handles Escape itself and prevents the default.
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /**
   * Right-click outside: close, and hand the click to what lies under the layer, so that right-clicking
   * another chat opens the menu of that chat at once, as in any desktop app.
   */
  const passOn = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    onClose();
    const { clientX, clientY, currentTarget } = e;
    const below = document.elementsFromPoint(clientX, clientY).find((el) => el !== currentTarget);
    below?.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
  };

  const menu = (
    <>
      <div
        className="fixed inset-0 z-40"
        aria-hidden
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        onContextMenu={passOn}
      />
      <div
        ref={panelRef}
        style={point ? position : undefined}
        className={cn(PANEL, point ? "fixed" : "absolute right-0 top-full mt-1")}
        // A right-click on the menu itself neither moves it nor shows the WebView's menu.
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {children}
      </div>
    </>
  );
  return point ? createPortal(menu, document.body) : menu;
}
