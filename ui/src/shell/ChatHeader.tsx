/**
 * Header of the chat area: editable title pill, export button, right-dock toggle.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ChatHeader.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Pruned: the capabilities chip,
 * the unused profile/provider/mode props. The export button only shows when an exporter is injected
 * (see `shell/chat-export.ts`). Differs from the web: the left-panel toggle is only an "open" button
 * for narrow windows, because on wide ones the sidebar already carries its own toggle. Desktop
 * addition: the "Browser" pill (`BrowserDockButton`) that opens the agent screen in the dock. The
 * project badge (its poster in small, a link back to `/projects/<slug>`) shows before the title for a chat of a project.
 * Also differs in layout: the header sizes itself on its own width (container queries), not the
 * window's, because the sidebar and the dock can leave it very narrow on a wide window.
 *
 * Used by the chat screen (Phase 4) through the shell's header slot; in Phase 3 `MainShell` renders
 * it for every route, so the frame matches the web layout.
 */
import { FileDown, PanelLeft, PanelRight } from "lucide-react";
import { Link } from "@/router";
import { useCallback, useState, useRef, useEffect } from "react";
import { colorOf, colorStyle } from "@/screens/agents/agent-look";
import { ProjectSheets } from "@/screens/projects/ProjectSheets";
import { ExportChatDialog } from "@/shell/ExportChatDialog";
import { BrowserDockButton } from "@/shell/BrowserDockButton";
import type { ChatExporter } from "@/shell/chat-export";
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import type { DockTab } from "@/lib/layout/dock-tab";

/** Header bar; every prop is optional so a route without a chat can still show its title. */
export function ChatHeader({
  conversationId,
  dockTab = "none",
  onToggleDock,
  onOpenSidebar,
  title,
  onTitleChange,
  canExport = false,
  exporter,
  project = null,
  hideTitle = false,
}: {
  conversationId?: string;
  dockTab?: DockTab;
  onToggleDock?: () => void;
  /** Opens the sidebar drawer; pass it only when the closed sidebar is off screen (below `lg`). */
  onOpenSidebar?: () => void;
  title: string | null;
  onTitleChange?: (newTitle: string) => void;
  /** The chat has messages: shows the "Export as PDF" button. */
  canExport?: boolean;
  /** Builds the export document; the export button is hidden without it. */
  exporter?: ChatExporter;
  /** Project of the open chat: shows the badge linking to the project page. */
  project?: { slug: string; name: string; color?: string | null } | null;
  /**
   * Section pages (projects, profiles, models, settings) already show their own page title, so the
   * title pill is dropped there; only the drawer button remains on narrow windows.
   */
  hideTitle?: boolean;
}) {
  const [isEditing, setIsEditing] = useState(false);
  /** "Export as PDF" dialog (button next to the right panel toggle). */
  const [exportOpen, setExportOpen] = useState(false);
  const [editValue, setEditValue] = useState(title || "");
  const inputRef = useRef<HTMLInputElement>(null);
  const t = useT();

  useEffect(() => {
    if (!isEditing) {
      const val = title || "";
      const handle = requestAnimationFrame(() => {
        setEditValue(val);
      });
      return () => cancelAnimationFrame(handle);
    }
  }, [title, isEditing]);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  const handleSave = useCallback(() => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== title) {
      onTitleChange?.(trimmed);
    }
    setIsEditing(false);
  }, [editValue, title, onTitleChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSave();
    } else if (e.key === "Escape") {
      setEditValue(title || "");
      setIsEditing(false);
    }
  }, [handleSave, title]);

  const handleDoubleClick = useCallback(() => {
    setIsEditing(true);
  }, []);

  return (
    <header
      // `@container`: the buttons drop their labels based on the header width (`@md:`), see below.
      className="@container flex shrink-0 items-center justify-between gap-3 border-b border-black/[0.06] dark:border-white/[0.08] bg-background/70 dark:bg-background/50 px-4 py-2 backdrop-blur-xl z-30 transition-all duration-300"
    >
      {/* Left: pill with the title, preceded by the drawer button on narrow windows */}
      {/* It is the only side that shrinks (the title truncates), so it never runs under the buttons. */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {hideTitle && !onOpenSidebar ? null : (
        <div className="flex min-w-0 items-center gap-1.5 rounded-full border border-black/[0.08] dark:border-white/[0.08] bg-card/60 dark:bg-card/40 px-2 py-1 backdrop-blur-md shadow-2xs">
          {onOpenSidebar && (
            <button
              type="button"
              onClick={onOpenSidebar}
              className="focus-ring shrink-0 rounded-full p-1 transition-all duration-200 hover:bg-muted text-muted-foreground hover:text-foreground"
              title={t("header.toggle_sidebar.show")}
              aria-label={t("header.toggle_sidebar.show")}
            >
              <PanelLeft size={15} aria-hidden />
            </button>
          )}

          {hideTitle ? null : project ? (
            <Link
              href={`/projects/${encodeURIComponent(project.slug)}`}
              className="po-tag"
              style={colorStyle(colorOf(project.color, project.slug))}
              title={t("projects_ws.open_project")}
            >
              <ProjectSheets name={project.name} />
              <span className="n">{project.name}</span>
            </Link>
          ) : null}

          {hideTitle ? null : isEditing ? (
            <input
              ref={inputRef}
              type="text"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={handleSave}
              maxLength={100}
              className="w-36 @md:w-56 min-w-0 px-2.5 py-0.5 text-xs font-semibold text-foreground bg-muted/50 border border-primary/40 rounded-full focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
            />
          ) : (
            <div
              onDoubleClick={handleDoubleClick}
              className="group flex items-center gap-1.5 min-w-0 cursor-pointer px-1.5 py-0.5 rounded-full hover:bg-muted/40 transition-colors"
              title={t("header.edit_title")}
            >
              <span className="truncate text-xs sm:text-sm font-semibold text-foreground select-none max-w-[18rem]">
                {title || t("header.new_conversation")}
              </span>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Right: export PDF and dock toggle, two separate pills so they read
          as two different actions. The export pill carries a short label
          (hidden when the header is narrow, where the icon + tooltip remain). */}
      <div className="flex shrink-0 items-center gap-2">
        {/* Agent screen: opens the browser tab of the dock (chat routes only, where the dock exists). */}
        {conversationId && onToggleDock ? <BrowserDockButton key={conversationId} conversationId={conversationId} /> : null}
        {conversationId && canExport && exporter ? (
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-full border border-black/[0.08] dark:border-white/[0.08] bg-card/60 dark:bg-card/40 py-1.5 pl-2 pr-2 @md:pr-3 text-xs font-medium text-muted-foreground backdrop-blur-xl shadow-2xs transition-all duration-200 hover:text-foreground hover:bg-muted/60"
            title={t("chat_export.action")}
            aria-label={t("chat_export.action")}
          >
            <FileDown size={15} aria-hidden />
            <span className="hidden @md:inline">{t("chat_export.button")}</span>
          </button>
        ) : null}
        {onToggleDock && (
          <div className="flex items-center rounded-full border border-black/[0.08] dark:border-white/[0.08] bg-card/60 dark:bg-card/40 p-1 backdrop-blur-xl shadow-2xs">
            {onToggleDock && (
              <button
                type="button"
                onClick={onToggleDock}
                className={cn(
                  "focus-ring shrink-0 rounded-full p-1.5 transition-all duration-200 text-muted-foreground hover:text-foreground hover:bg-muted/60",
                  dockTab !== "none" && "bg-muted text-foreground"
                )}
                title={dockTab !== "none" ? t("header.toggle_dock.hide") : t("header.toggle_dock.show")}
              >
                <PanelRight size={15} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
      {exportOpen && conversationId && exporter ? (
        <ExportChatDialog
          conversationId={conversationId}
          title={title}
          exporter={exporter}
          onClose={() => setExportOpen(false)}
        />
      ) : null}
    </header>
  );
}
