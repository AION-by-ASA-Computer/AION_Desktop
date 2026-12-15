/**
 * Folder submenu of a chat's "..." menu: pick a folder, remove from folder, or create one inline.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changes: extracted into its own file; folder error mapping uses the `FolderError` of the folders port.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Folder, FolderMinus, FolderPlus } from "lucide-react";

import type { ChatFolder } from "@/domain/entities";
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { folderErrorMessage } from "./helpers";

/** Width of the folder submenu (Tailwind `w-56`), used to flip it to the left. */
const MOVE_SUBMENU_WIDTH = 224;
/** Minimum distance kept between the submenu and the viewport edges. */
const MOVE_SUBMENU_MARGIN = 8;

/**
 * Folder submenu shown beside the "Cartella" item of a chat's "⋯" menu: the
 * folders of the chat's scope (current one checked), "Rimuovi dalla cartella"
 * when it is in one and, at the bottom, "Crea cartella", an inline field that
 * creates the folder and files the chat in it in one step.
 *
 * Rendered in a portal with fixed positioning: the conversation list scrolls
 * (`overflow-y-auto`) and the menu is animated with a transform, so a submenu
 * positioned inside them would be clipped. It opens to the right of `anchor`
 * (the item's rect), flips to the left when there is no room and is kept inside
 * the viewport vertically. Closes itself on resize/scroll (the anchor rect
 * would go stale). `onPick(null)` removes the chat from its folder.
 */
export function FolderSubmenu({
  anchor,
  folders,
  currentFolderId,
  onPick,
  onCreate,
  onDismiss,
}: {
  anchor: DOMRect;
  folders: ChatFolder[];
  currentFolderId: string | null;
  onPick: (folderId: string | null) => void;
  /** Create a folder with this name and file the chat in it. */
  onCreate: (name: string) => Promise<void>;
  onDismiss: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchor.top - 6);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Horizontal side: right of the item, or left of it when it would overflow.
  const fitsRight = anchor.right + 4 + MOVE_SUBMENU_WIDTH + MOVE_SUBMENU_MARGIN <= window.innerWidth;
  const left = fitsRight
    ? anchor.right + 4
    : Math.max(MOVE_SUBMENU_MARGIN, anchor.left - 4 - MOVE_SUBMENU_WIDTH);

  // Vertical clamp needs the rendered height, hence a layout effect (no flicker).
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    const maxTop = window.innerHeight - h - MOVE_SUBMENU_MARGIN;
    setTop(Math.max(MOVE_SUBMENU_MARGIN, Math.min(anchor.top - 6, maxTop)));
  }, [anchor, folders.length, currentFolderId, creating, error]);

  useEffect(() => {
    // Capture: the sidebar list scrolls, not the window. Scrolling the
    // submenu's own folder list must not close it.
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return;
      onDismiss();
    };
    window.addEventListener("resize", onDismiss);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onDismiss]);

  const submitNew = async () => {
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(clean);
    } catch (err) {
      setError(folderErrorMessage(err, t));
      setBusy(false);
    }
  };

  const itemClass =
    "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors";

  return createPortal(
    <div
      ref={ref}
      role="menu"
      style={{ top, left }}
      // Above the menu's click-catching backdrop (z-40) and the menu (z-50).
      className="fixed z-[60] w-56 rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl ring-1 ring-border/50 animate-in fade-in-0 zoom-in-95 duration-150"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="max-h-56 overflow-y-auto [scrollbar-width:thin]">
        {folders.length === 0 ? (
          <p className="px-2.5 py-2 text-[11px] text-muted-foreground">{t("sidebar.folders.no_folders_short")}</p>
        ) : (
          folders.map((f) => {
            const current = f.id === currentFolderId;
            return (
              <button
                key={f.id}
                type="button"
                role="menuitem"
                disabled={current}
                onClick={() => onPick(f.id)}
                className={cn(
                  itemClass,
                  current
                    ? "cursor-default text-primary"
                    : "text-muted-foreground hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10",
                )}
              >
                <Folder size={13} className="shrink-0 fill-amber-400/80 text-amber-500" />
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                {current ? <Check size={13} className="shrink-0" /> : null}
              </button>
            );
          })
        )}
      </div>
      {currentFolderId ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => onPick(null)}
          className={cn(
            itemClass,
            "text-muted-foreground hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10",
          )}
        >
          <FolderMinus size={13} className="shrink-0 opacity-80" />
          <span>{t("sidebar.folders.remove_from_folder")}</span>
        </button>
      ) : null}
      <div className="mt-1 border-t border-border/60 pt-1">
        {creating ? (
          <div className="px-1 py-1">
            <div className="flex items-center gap-1.5 rounded-xl border border-primary/30 bg-muted/40 px-2 py-1.5">
              <FolderPlus size={13} className="shrink-0 text-muted-foreground" aria-hidden />
              <input
                autoFocus
                value={name}
                maxLength={128}
                disabled={busy}
                placeholder={t("sidebar.folders.name_placeholder")}
                aria-label={t("sidebar.folders.name_placeholder")}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitNew();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setCreating(false);
                    setName("");
                    setError(null);
                  }
                }}
                className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void submitNew()}
                disabled={busy || !name.trim()}
                className="rounded p-0.5 text-emerald-500 hover:text-emerald-400 disabled:opacity-40"
                title={t("sidebar.folders.create_and_move")}
                aria-label={t("sidebar.folders.create_and_move")}
              >
                <Check size={13} />
              </button>
            </div>
            {error ? (
              <p role="alert" className="px-1.5 pt-1 text-[11px] text-rose-500">
                {error}
              </p>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            role="menuitem"
            onClick={() => setCreating(true)}
            className={cn(
              itemClass,
              "text-foreground/90 hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10",
            )}
          >
            <FolderPlus size={13} className="shrink-0 opacity-80" />
            <span>{t("sidebar.folders.new")}</span>
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
