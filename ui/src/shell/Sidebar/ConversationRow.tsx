/**
 * One conversation row of the sidebar: title link, dropdown of its side threads and branches, "..." menu (pin, rename, folder,
 * export, delete), inline rename / delete confirmation, drag source and "running" beacon.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Changes: extracted into its own file; the nested side threads are in
 * `SideThreadRows`; WhatsApp / Telegram badges removed (no channels in the desktop); the streaming state comes from the local `stream-activity` store;
 * "Export" appears only when the shell provides a `ChatExporter`; a right-click anywhere on the row opens the
 * same menu at the pointer (`RowMenu`), besides the "..." button.
 */
import { useState, type MouseEvent, type ReactNode } from "react";
import {
  CalendarClock,
  Check,
  ChevronRight,
  CornerDownRight,
  Edit3,
  FileDown,
  Folder,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2,
  X,
} from "lucide-react";

import type { ConversationSummary } from "@/domain/entities";
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { Link } from "@/router";
import { useConversationStreaming } from "@/lib/stream-activity";
import type { ChatExporter } from "@/shell/chat-export";
import { ExportChatDialog } from "@/shell/ExportChatDialog";
import { FolderSubmenu } from "./FolderSubmenu";
import { RowMenu, type MenuPoint } from "./RowMenu";
import { SideThreadRows } from "./SideThreadRows";
import type { RowFolderCtx } from "./helpers";

/** Props shared by the row and its inner part. */
type ConversationRowProps = {
  conv: ConversationSummary;
  currentId: string;
  isFavorite: boolean;
  onSelectConversation?: (id: string) => void;
  onDeleteConversation?: (id: string) => void;
  onRenameConversation?: (id: string, newTitle: string) => void;
  onToggleFavorite?: (id: string, isFav: boolean) => void;
  onRefresh: () => void;
  /** Builds the exported document; export is offered only when provided. */
  exporter?: ChatExporter;
  /** Folder menu + drag source; absent (or null) on rows that follow a parent. */
  folderCtx?: RowFolderCtx | null;
  /**
   * Branch drawn under the chat it was forked from: follows its parent (no
   * pin). The corner arrow is shown on every branch (`conv.forked_from_id`).
   */
  nestedBranch?: boolean;
};

/**
 * Draws one chat row with one dropdown for its side threads and, below them, its branches.
 *
 * The dropdown opens on its own while it holds the open chat (`autoExpand`); a user click pins the
 * choice only for the `autoExpand` value it was made against.
 */
export function ConversationRow({
  autoExpand = false,
  branches,
  branchCount = 0,
  ...props
}: ConversationRowProps & {
  /** Open the dropdown by default: it holds the open chat (a thread or a branch of this row). */
  autoExpand?: boolean;
  /** Rendered branch rows (`renderRow` recursion), drawn below the threads. */
  branches?: ReactNode;
  /** Number of direct branches (rows in `branches`), for the toggle count. */
  branchCount?: number;
}) {
  const t = useT();
  const { conv } = props;
  // True while this chat runs a turn in this window (local hint, see `lib/stream-activity.ts`).
  const processing = useConversationStreaming(conv.id);
  // A click pins the user's choice, but only for the `autoExpand` value it was
  // made against: when the open chat moves in (e.g. a new branch was just
  // forked) or out, the row follows `autoExpand` again.
  const [choice, setChoice] = useState<{ open: boolean; auto: boolean } | null>(null);
  const expanded = choice && choice.auto === autoExpand ? choice.open : autoExpand;
  const threadCount = conv.thread_count ?? 0;
  const total = threadCount + branchCount;

  // Labels name only what the dropdown holds (threads, branches or both).
  const toggleLabel =
    branchCount === 0
      ? t(expanded ? "sideThread.sidebar.collapse" : "sideThread.sidebar.expand")
      : threadCount === 0
        ? t(expanded ? "sidebar.branches_collapse" : "sidebar.branches_expand")
        : t(expanded ? "sidebar.nested_collapse" : "sidebar.nested_expand");
  const toggleTitle =
    branchCount === 0
      ? t("sideThread.sidebar.count", { count: threadCount })
      : threadCount === 0
        ? t("sidebar.branches_count", { count: branchCount })
        : t("sidebar.nested_count", { threads: threadCount, branches: branchCount });

  const toggle =
    total > 0 ? (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setChoice({ open: !expanded, auto: autoExpand });
        }}
        aria-expanded={expanded}
        aria-label={toggleLabel}
        title={toggleTitle}
        className="flex shrink-0 items-center gap-0.5 rounded-md px-1 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
      >
        {total}
        <ChevronRight
          className={cn("h-3 w-3 transition-transform duration-200", expanded && "rotate-90")}
          aria-hidden
        />
      </button>
    ) : null;

  return (
    <div>
      <ConversationRowInner {...props} threadToggle={toggle} processing={processing} />
      {expanded && threadCount > 0 ? (
        <SideThreadRows parent={conv} currentId={props.currentId} onSelectConversation={props.onSelectConversation} />
      ) : null}
      {expanded && branches ? (
        // Below the threads, without their guide line. Indented under the parent's title; each branch row carries its own corner arrow.
        <div className="ml-3 mt-0.5 space-y-0.5">{branches}</div>
      ) : null}
    </div>
  );
}

/** A branch created this recently plays the fork entrance once when it appears. */
const FRESH_BRANCH_MS = 15_000;

function isFreshBranch(createdAt?: string | null): boolean {
  if (!createdAt) return false;
  const created = Date.parse(createdAt.endsWith("Z") || createdAt.includes("+") ? createdAt : `${createdAt}Z`);
  return Number.isFinite(created) && Date.now() - created < FRESH_BRANCH_MS;
}

/** The row proper (everything except the dropdown). */
function ConversationRowInner({
  conv,
  currentId,
  isFavorite: favorite,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  onToggleFavorite,
  onRefresh,
  exporter,
  threadToggle,
  folderCtx,
  nestedBranch = false,
  processing = false,
}: ConversationRowProps & {
  threadToggle?: ReactNode;
  /** The chat is running a turn: shows the live beacon + light sweep (globals.css). */
  processing?: boolean;
}) {
  const t = useT();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /** Pointer position of the right-click that opened the menu; null when the "..." button did. */
  const [menuPoint, setMenuPoint] = useState<MenuPoint | null>(null);
  /** "Export as PDF" dialog opened from the row menu. */
  const [exportOpen, setExportOpen] = useState(false);
  /**
   * Bounding rect of the "Cartella" item while its folder submenu is open
   * (null = closed). Opened on hover like the other nested menus (composer "+"
   * menu), or on click/tap as a touch and keyboard fallback.
   */
  const [moveAnchor, setMoveAnchor] = useState<DOMRect | null>(null);
  const closeMenu = () => {
    setMenuOpen(false);
    setMoveAnchor(null);
  };
  /** Right-click on the row: the menu of the "..." button, at the pointer, instead of the WebView's own. */
  const openContextMenu = (e: MouseEvent) => {
    // The folder submenu and the export dialog are drawn elsewhere on the page, but as React children of
    // the row their events arrive here too: leave them alone (e.g. "paste" in the new folder's name).
    if (!e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    setMoveAnchor(null);
    setMenuPoint({ x: e.clientX, y: e.clientY });
    setMenuOpen(true);
  };
  /** Hovering any other menu item closes the folder submenu. */
  const closeMoveSub = () => setMoveAnchor(null);

  const isActive = conv.id === currentId;
  const displayTitle = conv.title?.trim() || conv.id.slice(0, 16);
  const isBranch = Boolean(conv.forked_from_id);
  // Read once at mount: a branch just created by editing a message grows out
  // of its parent; rows loaded later (reload, scroll back) appear still.
  const [freshBranch] = useState(() => isBranch && isFreshBranch(conv.created_at));
  const isEditing = editingId === conv.id;
  const isConfirmingDelete = confirmDeleteId === conv.id;

  if (isEditing) {
    return (
      <div className="flex items-center gap-1.5 rounded-xl border border-primary/30 bg-muted/40 px-2.5 py-1.5 shadow-[0_0_12px_rgba(var(--primary-rgb),0.08)]">
        <input
          type="text"
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (editTitle.trim()) {
                onRenameConversation?.(conv.id, editTitle.trim());
                void onRefresh();
              }
              setEditingId(null);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setEditingId(null);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[0.929em] text-foreground focus:outline-none"
          autoFocus
        />
        <button
          type="button"
          onClick={() => {
            if (editTitle.trim()) {
              onRenameConversation?.(conv.id, editTitle.trim());
              void onRefresh();
            }
            setEditingId(null);
          }}
          className="rounded p-0.5 text-emerald-500 hover:text-emerald-400"
          title={t("btn.save")}
        >
          <Check size={14} />
        </button>
        <button
          type="button"
          onClick={() => setEditingId(null)}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          title={t("btn.cancel")}
        >
          <X size={14} />
        </button>
      </div>
    );
  }

  if (isConfirmingDelete) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-rose-200 animate-in fade-in zoom-in-95 duration-150">
        <span className="truncate pr-1 text-xs font-medium text-rose-400/90">
          {t("sidebar.delete_confirm")}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onDeleteConversation?.(conv.id);
              setConfirmDeleteId(null);
              void onRefresh();
            }}
            className="rounded-lg bg-rose-500 px-2 py-0.5 text-[0.714em] font-semibold uppercase tracking-wider text-white shadow-sm transition-all duration-150 hover:bg-rose-600"
          >
            {t("btn.yes")}
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteId(null)}
            className="rounded-lg bg-muted px-1.5 py-0.5 text-[0.714em] font-semibold uppercase tracking-wider text-foreground transition-all duration-150 hover:bg-muted/80"
          >
            {t("btn.no")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      // Drag source for moving the chat into a folder of its scope (or out of it).
      draggable={Boolean(folderCtx) && !menuOpen && !exportOpen}
      onDragStart={(e) => {
        if (!folderCtx) return;
        e.dataTransfer.setData(folderCtx.dragMime, conv.id);
        e.dataTransfer.effectAllowed = "move";
        folderCtx.onDragStart(conv.id);
      }}
      onDragEnd={() => folderCtx?.onDragEnd()}
      onContextMenu={openContextMenu}
      data-processing={processing ? "" : undefined}
      className={cn(
        "group relative flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs sm:text-[13px] transition-colors duration-200 ease-out",
        freshBranch && "chat-branch-in",
        // Selected chat: a quiet neutral tint (no brand-red wash). The brand
        // colour is kept for the one state that needs attention: processing.
        isActive || menuOpen
          ? "bg-foreground/[0.07] font-medium text-foreground dark:bg-white/[0.09]"
          : "text-foreground/80 hover:text-foreground hover:bg-muted/60 dark:hover:bg-white/[0.06]",
        // Own stacking context so the sweep layer (-z-10) paints above the row tint.
        processing && "isolate",
      )}
    >
      {processing ? (
        // Faint band of light crossing the row while the chat works. A separate
        // clipped layer, so the row itself never clips its options menu.
        <span aria-hidden className="chat-row-sweep pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]" />
      ) : null}
      <Link
        href={`/c/${conv.id}`}
        // The row is the drag source: without this the browser would drag the URL.
        draggable={false}
        onClick={(e) => {
          if (onSelectConversation) {
            e.preventDefault();
            onSelectConversation(conv.id);
          }
        }}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        title={processing ? `${displayTitle} · ${t("sidebar.processing")}` : displayTitle}
      >
        {isBranch ? (
          // Fork connector: the branch leaves its parent chat down and to the right.
          <CornerDownRight
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-muted-foreground/70",
              freshBranch && "chat-branch-arrow",
            )}
            aria-label={t("sidebar.branch")}
          />
        ) : null}
        {processing ? (
          // Live beacon: brand dot with a breathing halo (static under reduced motion).
          <span className="chat-live-dot" title={t("sidebar.processing")}>
            <span className="sr-only">{t("sidebar.processing")}</span>
          </span>
        ) : null}
        {favorite ? (
          <Pin className="h-3.5 w-3.5 shrink-0 -rotate-45 text-muted-foreground" aria-hidden />
        ) : null}
        {/* Run of an automation (project page list): clock icon + job name on hover. */}
        {conv.metadata?.source === "scheduled_job" ? (
          <span
            className="shrink-0 text-muted-foreground"
            title={
              conv.metadata?.cron_job_name
                ? t("sidebar.from_schedule_named", { name: String(conv.metadata.cron_job_name) })
                : t("sidebar.from_schedule")
            }
          >
            <CalendarClock
              className="h-3.5 w-3.5"
              aria-label={t("sidebar.from_schedule")}
            />
          </span>
        ) : null}
        <span className="truncate transition-transform duration-200 group-hover:translate-x-0.5">{displayTitle}</span>
      </Link>
      {threadToggle}

      <div className={cn("flex items-center gap-0.5 transition-opacity duration-200", menuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100")}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (menuOpen) closeMenu();
            else {
              setMenuPoint(null);
              setMenuOpen(true);
            }
          }}
          className={cn(
            "rounded-lg p-1 transition-colors",
            menuOpen ? "bg-muted/80 text-foreground" : "text-muted-foreground hover:bg-muted/80 hover:text-foreground"
          )}
          title={t("sidebar.chat_options")}
          aria-label={t("sidebar.chat_options")}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>

      {menuOpen ? (
        <>
          <RowMenu point={menuPoint} onClose={closeMenu}>
            {/* Pin / unpin ("Fissate" section; stored as `metadata.favorite`).
                Project chats have no pinned list, so no entry there. */}
            {folderCtx?.hideFavorite || nestedBranch ? null : (
              <button
                type="button"
                onMouseEnter={closeMoveSub}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite?.(conv.id, favorite);
                  void onRefresh();
                  closeMenu();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10 transition-colors"
              >
                {favorite ? (
                  <PinOff size={13} className="shrink-0 opacity-80" />
                ) : (
                  <Pin size={13} className="shrink-0 opacity-80" />
                )}
                <span>{favorite ? t("sidebar.remove_favorite") : t("sidebar.add_favorite")}</span>
              </button>
            )}
            <button
              type="button"
              onMouseEnter={closeMoveSub}
              onClick={(e) => {
                e.stopPropagation();
                setEditingId(conv.id);
                setEditTitle(conv.title || "");
                closeMenu();
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10 transition-colors"
            >
              <Edit3 size={13} className="shrink-0 opacity-80" />
              <span>{t("sidebar.rename")}</span>
            </button>
            {folderCtx ? (
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={moveAnchor !== null}
                // Hover opens the folder submenu, as in the other nested menus.
                onMouseEnter={(e) => setMoveAnchor(e.currentTarget.getBoundingClientRect())}
                // Click/tap opens it too (touch and keyboard have no hover). It
                // never toggles closed: on desktop hover has already opened it.
                onClick={(e) => {
                  e.stopPropagation();
                  setMoveAnchor(e.currentTarget.getBoundingClientRect());
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10",
                  moveAnchor ? "bg-primary/10 text-foreground dark:bg-white/10" : "text-muted-foreground",
                )}
              >
                <Folder size={13} className="shrink-0 opacity-80" />
                <span className="flex-1">{t("sidebar.folders.menu_item")}</span>
                <ChevronRight size={12} className="shrink-0 opacity-60" />
              </button>
            ) : null}
            {exporter ? (
              <button
                type="button"
                onMouseEnter={closeMoveSub}
                onClick={(e) => {
                  e.stopPropagation();
                  setExportOpen(true);
                  closeMenu();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10 transition-colors"
              >
                <FileDown size={13} className="shrink-0 opacity-80" />
                <span>{t("chat_export.action")}</span>
              </button>
            ) : null}
            <button
              type="button"
              onMouseEnter={closeMoveSub}
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDeleteId(conv.id);
                closeMenu();
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-rose-500 hover:bg-rose-500/10 hover:text-rose-400 transition-colors"
            >
              <Trash2 size={13} className="shrink-0" />
              <span>{t("sidebar.delete")}</span>
            </button>
          </RowMenu>
          {folderCtx && moveAnchor ? (
            <FolderSubmenu
              anchor={moveAnchor}
              folders={folderCtx.folders}
              currentFolderId={folderCtx.folderId}
              onPick={(folderId) => {
                closeMenu();
                folderCtx.onMove(conv.id, folderId);
              }}
              onCreate={async (name) => {
                await folderCtx.onCreateAndMove(conv.id, name);
                closeMenu();
              }}
              onDismiss={closeMoveSub}
            />
          ) : null}
        </>
      ) : null}
      {exportOpen && exporter ? (
        <ExportChatDialog
          conversationId={conv.id}
          title={displayTitle}
          exporter={exporter}
          onClose={() => setExportOpen(false)}
        />
      ) : null}
    </div>
  );
}
