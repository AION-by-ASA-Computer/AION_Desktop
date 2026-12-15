/**
 * One sidebar folder: collapsible header (also a drop target for dragged chats), count badge,
 * rename/delete menu and its chats below.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changes: extracted into its own file.
 */
import React, { useState } from "react";
import { ChevronRight, Edit3, Folder, FolderOpen, MoreHorizontal, Trash2 } from "lucide-react";

import type { ChatFolder } from "@/domain/entities";
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { FolderNameInput } from "./FolderNameInput";
import type { dropZoneProps } from "./helpers";

/**
 * One sidebar folder: a collapsible header (also a drop target for dragged
 * chats) with count badge and rename/delete menu, and its chats below.
 */
export function FolderRow({
  folder,
  open,
  loaded,
  isDropTarget,
  onToggle,
  onRename,
  onDelete,
  dropProps,
  children,
}: {
  folder: ChatFolder;
  open: boolean;
  /** False while an expanded folder's chats are being fetched for the first time. */
  loaded: boolean;
  isDropTarget: boolean;
  onToggle: () => void;
  onRename: (name: string) => Promise<void>;
  onDelete: () => void;
  dropProps: ReturnType<typeof dropZoneProps>;
  children: React.ReactNode;
}) {
  const t = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const hasChildren = React.Children.count(children) > 0;
  const Icon = open ? FolderOpen : Folder;

  if (renaming) {
    return (
      <FolderNameInput
        initial={folder.name}
        placeholder={t("sidebar.folders.name_placeholder")}
        onSubmit={async (name) => {
          if (name !== folder.name) await onRename(name);
          setRenaming(false);
        }}
        onCancel={() => setRenaming(false)}
      />
    );
  }

  if (confirmDelete) {
    return (
      <div className="flex items-center justify-between gap-1 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3 py-2 animate-in fade-in zoom-in-95 duration-150">
        <span className="min-w-0 text-xs font-medium text-rose-400/90">{t("sidebar.folders.delete_confirm")}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setConfirmDelete(false);
              onDelete();
            }}
            className="rounded-lg bg-rose-500 px-2 py-0.5 text-[0.714em] font-semibold uppercase tracking-wider text-white shadow-sm transition-all duration-150 hover:bg-rose-600"
          >
            {t("btn.yes")}
          </button>
          <button
            type="button"
            onClick={() => setConfirmDelete(false)}
            className="rounded-lg bg-muted px-1.5 py-0.5 text-[0.714em] font-semibold uppercase tracking-wider text-foreground transition-all duration-150 hover:bg-muted/80"
          >
            {t("btn.no")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Windows-explorer look: yellow folder icon, amber gradient when open,
          on hover and (stronger) when a dragged chat hovers it. */}
      <div
        {...dropProps}
        className={cn(
          "group relative flex items-center gap-1 rounded-xl border px-1.5 py-1 text-xs sm:text-[13px] transition-all duration-200 ease-out",
          isDropTarget
            ? "border-amber-400/60 bg-gradient-to-r from-amber-400/30 via-amber-400/10 to-transparent text-foreground shadow-[0_0_14px_rgba(251,191,36,0.18)]"
            : menuOpen
              ? "border-amber-400/25 bg-gradient-to-r from-amber-400/20 to-transparent text-foreground"
              : open
                ? "border-transparent bg-gradient-to-r from-amber-400/12 to-transparent text-foreground hover:from-amber-400/20"
                : "border-transparent text-foreground/85 hover:bg-gradient-to-r hover:from-amber-400/15 hover:to-transparent hover:text-foreground",
        )}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left"
          title={folder.name}
        >
          <ChevronRight
            className={cn("h-3 w-3 shrink-0 text-muted-foreground/70 transition-transform duration-200", open && "rotate-90")}
            aria-hidden
          />
          <Icon
            className={cn(
              "h-4 w-4 shrink-0 fill-amber-400/85 text-amber-500 drop-shadow-[0_1px_1px_rgba(0,0,0,0.25)] transition-transform duration-200",
              isDropTarget && "scale-110",
            )}
            aria-hidden
          />
          <span className="truncate font-medium">{folder.name}</span>
        </button>
        <span
          className="shrink-0 rounded-full bg-amber-400/10 px-1.5 text-[10.5px] font-semibold tabular-nums text-amber-600 dark:text-amber-300/90"
          title={t("sidebar.folders.count", { count: folder.conversation_count })}
        >
          {folder.conversation_count}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((v) => !v);
          }}
          className={cn(
            "rounded-lg p-1 transition-all",
            menuOpen
              ? "bg-muted/80 text-foreground opacity-100"
              : "text-muted-foreground opacity-0 hover:bg-muted/80 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
          )}
          title={t("sidebar.folders.options")}
          aria-label={t("sidebar.folders.options")}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>

        {menuOpen ? (
          <>
            <div
              className="fixed inset-0 z-40"
              aria-hidden
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen(false);
              }}
            />
            <div className="absolute right-0 top-full z-50 mt-1 w-44 rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl animate-in fade-in-0 zoom-in-95 duration-150">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setRenaming(true);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10"
              >
                <Edit3 size={13} className="shrink-0 opacity-80" />
                <span>{t("sidebar.rename")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setConfirmDelete(true);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-rose-500 transition-colors hover:bg-rose-500/10 hover:text-rose-400"
              >
                <Trash2 size={13} className="shrink-0" />
                <span>{t("sidebar.folders.delete")}</span>
              </button>
            </div>
          </>
        ) : null}
      </div>

      {open ? (
        <div className="mb-1 ml-[18px] mt-0.5 space-y-0.5 border-l border-amber-400/25 pl-1.5">
          {hasChildren ? (
            children
          ) : (
            <p className="px-2 py-1 text-[11px] text-muted-foreground">
              {loaded ? t("sidebar.folders.empty") : "…"}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
