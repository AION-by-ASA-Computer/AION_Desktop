/**
 * Left sidebar of the app: new-conversation button, chat navigation, search, Pinned / Projects /
 * Chats sections with folders (drag & drop), profile menu, and the collapsed icon rail.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. The 2,100-line vendor component is split into the files of this folder
 * (`SidebarSection`, `ConversationRow`, `FolderRow`, `FolderSubmenu`, `ProjectTree`,
 * `SidebarProfileMenu`, `helpers`, `list-model`). Changes: data comes from `useData()` ports through
 * the hooks in `shell/` (no HTTP, user id or token); the parent lookup of side threads is gone (no
 * side-thread adapter); the web-only account, branding, channel and extension entries are removed;
 * optional sections (Integrations, Automations, My agents, Projects) sit behind `shell/features.ts`.
 * Used by `MainShell`, which wraps it together with `DesktopNavBar`.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  FolderKanban,
  FolderPlus,
  MessageSquare,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Search,
  X,
} from "lucide-react";

import type { ConversationSummary } from "@/domain/entities";
import { useData } from "@/data/data-context";
import { Logo } from "@/components/ui/Logo";
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { Link } from "@/router";
import { randomUUID } from "@/lib/uuid";
import type { ChatExporter } from "@/shell/chat-export";
import { features } from "@/shell/features";
import { useChatFolders } from "@/shell/use-chat-folders";
import { useCollapsedSections, type SidebarSectionId } from "@/shell/use-collapsed-sections";
import type { ShellSection } from "@/shell/use-conversation-threads";
import { RECENT_PROJECTS, useSidebarProjects } from "@/shell/use-sidebar-projects";
import { ConversationRow } from "./ConversationRow";
import { FolderNameInput } from "./FolderNameInput";
import { FolderRow } from "./FolderRow";
import {
  CHAT_ROOT_KEY,
  DRAG_MIME,
  dropZoneProps,
  folderErrorMessage,
  type RenderRow,
  type RowFolderCtx,
} from "./helpers";
import { buildSidebarList } from "./list-model";
import { sidebarNavItems } from "./nav-items";
import { SidebarProfileMenu } from "./SidebarProfileMenu";
import { SidebarSection } from "./SidebarSection";
import { SidebarProjectRow } from "./ProjectTree";

/**
 * @param currentId id of the open conversation ("" off the chat route)
 * @param items main list from the `conversations` port (most recent first)
 * @param onRefresh reloads `items`
 * @param activeSection highlights the matching navigation link
 * @param isCollapsed render the narrow icon rail instead of the full column
 * @param onToggleCollapse expand/collapse (desktop) button
 * @param exporter builds an exported chat; the "Export" menu entry is hidden without it
 */
export function Sidebar({
  currentId,
  items,
  onRefresh,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  onToggleFavorite,
  activeSection = "chat",
  isCollapsed = false,
  onToggleCollapse,
  exporter,
}: {
  currentId: string;
  items: ConversationSummary[];
  onRefresh: () => void | Promise<void>;
  onSelectConversation?: (id: string) => void;
  onDeleteConversation?: (id: string) => void;
  onRenameConversation?: (id: string, newTitle: string) => void;
  onToggleFavorite?: (id: string, isFav: boolean) => void;
  activeSection?: ShellSection;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  exporter?: ChatExporter;
}) {
  const { conversations, identity } = useData();
  const t = useT();

  const [searchQuery, setSearchQuery] = useState("");
  /** Parent of the open conversation when it is a branch/side chat (to expand it in the list). */
  const [parentLookup, setParentLookup] = useState<{ id: string; parentId: string | null } | null>(null);

  // The desktop has one local user: label and subtitle come from the identity port.
  const me = identity.currentUser();

  // Sidebar folders of chats: list, lazily loaded contents and optimistic moves.
  const chatFolders = useChatFolders({ items, onRefresh });
  const { folders, folderOf, allConversations } = chatFolders;
  // "Projects" section: empty and hidden while the feature flag is off.
  const sidebarProjects = useSidebarProjects({ enabled: features.projects });
  /** Chat being dragged (to reveal the "Chat" drop hint while dragging out of a folder). */
  const [draggingId, setDraggingId] = useState<string | null>(null);
  /** Highlighted drop zone key (folder id, CHAT_ROOT_KEY, project root), undefined = none. */
  const [dropTarget, setDropTarget] = useState<string | undefined>(undefined);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  /** Favorites / Projects / Chats collapsed state, remembered per install. */
  const sections = useCollapsedSections();

  /** Shared by drag & drop and the "Folder" menu; errors show under the "Chats" header. */
  const moveChat = useCallback(
    (convId: string, target: string | null) => {
      const conv = allConversations.find((c) => c.id === convId);
      if (conv && folderOf(conv) === target) return;
      setFolderError(null);
      chatFolders.moveConversation(convId, target).catch((err: unknown) => {
        console.error("Error moving conversation to folder:", err);
        setFolderError(folderErrorMessage(err, t));
      });
    },
    [allConversations, folderOf, chatFolders, t],
  );

  // Reset the drag state at window level. The row's own `dragend` is not
  // enough: a successful drop moves the chat optimistically to another
  // section, React unmounts the dragged row and its `dragend` never fires,
  // leaving `draggingId` set (the "drop here" hint stayed visible).
  // Capture phase (`true`): the drop zones call `stopPropagation()` on
  // `drop`, so a bubbling window listener would never see the event.
  useEffect(() => {
    if (!draggingId) return;
    const reset = () => {
      setDraggingId(null);
      setDropTarget(undefined);
    };
    window.addEventListener("drop", reset, true);
    window.addEventListener("dragend", reset, true);
    return () => {
      window.removeEventListener("drop", reset, true);
      window.removeEventListener("dragend", reset, true);
    };
  }, [draggingId]);

  const draggingConv = draggingId ? allConversations.find((c) => c.id === draggingId) : undefined;
  const draggingFromFolder = draggingConv ? folderOf(draggingConv) !== null : false;

  // When the open chat is not in the list (a branch under a collapsed parent, or an old chat), find
  // its parent so the parent row can open its branch dropdown by itself.
  const currentIsTopLevel = allConversations.some((c) => c.id === currentId);
  useEffect(() => {
    if (!currentId || currentIsTopLevel) return;
    let cancelled = false;
    void conversations
      .get(currentId)
      .then((d) => {
        if (cancelled) return;
        setParentLookup({ id: currentId, parentId: d?.parent_conversation_id ? String(d.parent_conversation_id) : null });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [currentId, currentIsTopLevel, conversations]);
  const activeParentId = parentLookup?.id === currentId ? parentLookup.parentId : null;
  const profileLabel = me.display_name || me.identifier || me.user_id;
  const profileSubtitle = me.identifier || "";
  const profileColor = "violet";

  const query = searchQuery.trim().toLowerCase();
  const matches = useCallback(
    (c: ConversationSummary) =>
      !query || (c.title || "").toLowerCase().includes(query) || c.id.toLowerCase().includes(query),
    [query],
  );
  const {
    filtered: filteredItems,
    tree: branchTree,
    favorited: favoritedItems,
    normal: normalItems,
    byFolder: itemsByFolder,
    visibleFolders,
  } = useMemo(() => buildSidebarList(allConversations, query, folders, folderOf), [allConversations, query, folders, folderOf]);

  // Projects: the most recent ones; while searching, every project whose name
  // or loaded chats match.
  const visibleProjects = useMemo(() => {
    const all = sidebarProjects.projects;
    if (!query) return all.slice(0, RECENT_PROJECTS);
    return all.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        (sidebarProjects.content[p.slug]?.chats ?? []).some(matches),
    );
  }, [sidebarProjects.projects, sidebarProjects.content, query, matches]);

  /** Folder context of a chat row (drag source + "Folder" menu). */
  const rowFolderCtx = (c: ConversationSummary): RowFolderCtx => ({
    folders,
    folderId: folderOf(c),
    dragMime: DRAG_MIME,
    onMove: moveChat,
    onCreateAndMove: async (convId, name) => {
      const folder = await chatFolders.createFolder(name);
      chatFolders.toggleFolder(folder.id, true);
      moveChat(convId, folder.id);
    },
    onDragStart: setDraggingId,
    onDragEnd: () => {
      setDraggingId(null);
      setDropTarget(undefined);
    },
  });

  /**
   * One chat row with its branches nested below it (recursively: a branch can
   * be forked again). Nested branches follow their parent: no folder menu or
   * drag, no pin. `tree` is the branch tree of the list being drawn (the
   * project tree passes its own).
   */
  const renderRow: RenderRow = (c, favorite, ctx = rowFolderCtx(c), tree = branchTree) => {
    const branches = tree.branchesOf(c.id);
    return (
      <ConversationRow
        key={c.id}
        conv={c}
        currentId={currentId}
        isFavorite={favorite}
        onSelectConversation={onSelectConversation}
        onDeleteConversation={onDeleteConversation}
        onRenameConversation={onRenameConversation}
        onToggleFavorite={onToggleFavorite}
        onRefresh={() => void onRefresh()}
        exporter={exporter}
        // Open on its own when it holds the open chat: parent of the open
        // chat, or the open chat (or its parent) is one of its branches.
        autoExpand={c.id === activeParentId || tree.holds(c.id, [currentId, activeParentId])}
        folderCtx={ctx}
        nestedBranch={tree.isNested(c)}
        branchCount={branches.length}
        branches={branches.length > 0 ? branches.map((b) => renderRow(b, false, null, tree)) : undefined}
      />
    );
  };

  /** Opens chat `id` (new or existing) the way the sidebar opens chats. */
  const openChat = (id: string) => {
    onSelectConversation?.(id);
  };

  const startNewChat = () => openChat(randomUUID());

  // No "Chat" entry: the chats are the sidebar list itself and "New conversation" opens a new one.
  const navItems = sidebarNavItems(features).map((item) => ({ ...item, label: t(item.labelKey) }));

  // Sections are force-opened while searching (results must be visible) and
  // "Chats" while dragging a chat (its folders are the drop targets).
  const sectionOpen = (id: SidebarSectionId) =>
    Boolean(query) || (id === "recent" && Boolean(draggingId)) || !sections.isCollapsed(id);

  const showProjects = features.projects && (!query || visibleProjects.length > 0);
  const showChats = !query || visibleFolders.length > 0 || normalItems.length > 0;

  const conversationList = (
    <div className="space-y-1 pt-1">
      {favoritedItems.length > 0 ? (
        <SidebarSection
          id="favorites"
          icon={<Pin className="h-3 w-3" aria-hidden />}
          label={t("sidebar.favorites")}
          count={favoritedItems.length}
          open={sectionOpen("favorites")}
          onToggle={sections.toggle}
        >
          {favoritedItems.map((c) => renderRow(c, true))}
        </SidebarSection>
      ) : null}

      {/* Progetti: the most recently used project workspaces, each expandable
          into the user's chats and folders of that project. */}
      {showProjects ? (
        <SidebarSection
          id="projects"
          icon={<FolderKanban className="h-3 w-3" aria-hidden />}
          label={t("sidebar.projects")}
          count={sidebarProjects.projects.length}
          open={sectionOpen("projects")}
          onToggle={sections.toggle}
          action={
            <Link
              href="/projects"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
              title={t("sidebar.projects_all")}
              aria-label={t("sidebar.projects_all")}
            >
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          }
        >
          {sidebarProjects.projects.length === 0 ? (
            <Link
              href="/projects"
              className="block px-2.5 py-1 text-[11px] leading-snug text-muted-foreground/80 hover:text-foreground"
            >
              {t("sidebar.projects_empty")}
            </Link>
          ) : null}
          {visibleProjects.map((p) => (
            <SidebarProjectRow
              key={p.slug}
              project={p}
              api={sidebarProjects}
              query={query}
              matches={matches}
              currentId={currentId}
              dropTarget={dropTarget}
              setDropTarget={setDropTarget}
              renderRow={renderRow}
              onOpenChat={openChat}
            />
          ))}
          {!query && sidebarProjects.projects.length > RECENT_PROJECTS ? (
            <Link
              href="/projects"
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {t("sidebar.projects_more", { count: sidebarProjects.projects.length - RECENT_PROJECTS })}
              <ChevronRight className="h-3 w-3" aria-hidden />
            </Link>
          ) : null}
        </SidebarSection>
      ) : null}

      {/* Chat = classic chats: their folders first, then the chats without a
          folder. The whole section (header included, also when collapsed) is
          the drop zone that takes a chat out of its folder. */}
      {showChats ? (
        <SidebarSection
          id="recent"
          icon={<MessageSquare className="h-3 w-3" aria-hidden />}
          label={t("sidebar.chats")}
          open={sectionOpen("recent")}
          onToggle={sections.toggle}
          isDropTarget={dropTarget === CHAT_ROOT_KEY}
          dropProps={dropZoneProps(CHAT_ROOT_KEY, DRAG_MIME, setDropTarget, (id) => moveChat(id, null))}
          action={
            <button
              type="button"
              onClick={() => {
                setFolderError(null);
                setCreatingFolder(true);
                // Creating inside a collapsed section would be invisible.
                if (sections.isCollapsed("recent")) sections.toggle("recent");
              }}
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
              title={t("sidebar.folders.new")}
              aria-label={t("sidebar.folders.new")}
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden />
            </button>
          }
        >
          {creatingFolder ? (
            <FolderNameInput
              placeholder={t("sidebar.folders.name_placeholder")}
              onSubmit={async (name) => {
                const folder = await chatFolders.createFolder(name);
                chatFolders.toggleFolder(folder.id, true);
                setCreatingFolder(false);
              }}
              onCancel={() => setCreatingFolder(false)}
            />
          ) : null}
          {folderError ? (
            <p role="alert" className="px-2.5 pb-1 text-[11px] text-rose-500">
              {folderError}
            </p>
          ) : null}
          {visibleFolders.map((f) => (
            <FolderRow
              key={f.id}
              folder={f}
              open={Boolean(query) || chatFolders.expanded.includes(f.id)}
              loaded={chatFolders.folderLoaded(f.id) || f.conversation_count === 0}
              isDropTarget={dropTarget === f.id}
              onToggle={() => chatFolders.toggleFolder(f.id)}
              onRename={(name) => chatFolders.renameFolder(f.id, name)}
              onDelete={() =>
                chatFolders.removeFolder(f.id).catch((err: unknown) => {
                  console.error("Error deleting folder:", err);
                  setFolderError(folderErrorMessage(err, t));
                })
              }
              dropProps={dropZoneProps(f.id, DRAG_MIME, setDropTarget, (id) => moveChat(id, f.id))}
            >
              {(itemsByFolder.get(f.id) ?? []).map((c) => renderRow(c, false))}
            </FolderRow>
          ))}
          {draggingFromFolder ? (
            <p className="mx-1 my-1 rounded-lg border border-dashed border-primary/40 px-2 py-1.5 text-center text-[11px] text-muted-foreground">
              {t("sidebar.folders.drop_here")}
            </p>
          ) : null}
          {normalItems.map((c) => renderRow(c, false))}
          {filteredItems.length === 0 && folders.length === 0 && !creatingFolder ? (
            <p className="px-2.5 py-1 text-[11px] text-muted-foreground">{t("sidebar.no_conversations")}</p>
          ) : null}
        </SidebarSection>
      ) : null}

      {query && !showChats && !showProjects && favoritedItems.length === 0 ? (
        <p className="mt-4 px-2 text-xs text-muted-foreground">{t("sidebar.no_conversations")}</p>
      ) : null}
    </div>
  );

  const profileFooter = (
    <div className="border-t border-sidebar-border/60 p-3">
      <SidebarProfileMenu
        profileLabel={profileLabel}
        profileSubtitle={profileSubtitle}
        profileColor={profileColor}
        variant="expanded"
      />
    </div>
  );

  if (isCollapsed) {
    return (
      <aside className="flex h-full w-full flex-col items-center py-3">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          aria-label={t("sidebar.expand")}
          title={t("sidebar.expand")}
        >
          <PanelLeftOpen className="h-4 w-4" aria-hidden />
        </button>

        <button
          type="button"
          onClick={startNewChat}
          className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-r from-rose-500 to-brand-end hover:from-rose-600 hover:to-brand-end-hover text-white shadow-lg shadow-rose-500/25 border border-rose-400/30 backdrop-blur-xl transition-all duration-200 hover:scale-105 active:scale-95 cursor-pointer"
          aria-label={t("sidebar.new_conversation")}
          title={t("sidebar.new_conversation")}
        >
          <MessageSquarePlus className="h-4 w-4" aria-hidden />
        </button>

        <nav className="flex flex-col items-center gap-1.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.section;
            return (
              <Link
                key={item.section}
                href={item.href}
                title={item.label}
                aria-label={item.label}
                className={cn(
                  "inline-flex h-9 w-9 items-center justify-center rounded-xl transition-all duration-200",
                  active
                    ? "bg-primary/10 text-primary dark:bg-white/10 dark:text-foreground border border-primary/15 dark:border-white/10"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto flex flex-col items-center gap-2 border-t border-sidebar-border/45 pt-3">
          <SidebarProfileMenu
            profileLabel={profileLabel}
            profileSubtitle={profileSubtitle}
            profileColor={profileColor}
            variant="collapsed"
          />
        </div>
      </aside>
    );
  }

  return (
    <aside className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className="shrink-0">
        <div className="flex items-center justify-between px-4 pb-3 pt-3.5">
          <div className="min-w-0 flex-1">
            <Logo width="120" className="h-auto max-w-[120px]" aria-label="AION" />
          </div>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="rounded-xl p-1.5 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
            aria-label={t("sidebar.collapse")}
            title={t("sidebar.collapse")}
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="px-3 pt-1">
          <button
            type="button"
            onClick={startNewChat}
            className="group relative flex w-full items-center justify-center gap-2 overflow-hidden rounded-2xl bg-gradient-to-r from-rose-500 to-brand-end hover:from-rose-600 hover:to-brand-end-hover py-2.5 px-3.5 text-sm font-bold text-white shadow-lg shadow-rose-500/25 border border-rose-400/30 backdrop-blur-xl transition-all duration-200 hover:scale-[1.01] active:scale-[0.98] cursor-pointer"
          >
            <div
              className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 ease-out group-hover:translate-x-full"
              aria-hidden
            />
            <MessageSquarePlus className="h-4 w-4 transition-transform duration-300 group-hover:scale-110 shrink-0" aria-hidden />
            <span>{t("sidebar.new_conversation")}</span>
          </button>
        </div>

        <nav className="mt-3.5 flex flex-col gap-1 px-2.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.section;
            const className = cn(
              "group flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-all duration-300 ease-out",
              active
                ? "bg-primary/10 text-primary dark:bg-white/10 dark:text-foreground border border-primary/15 dark:border-white/10 shadow-2xs font-semibold"
                : "text-muted-foreground hover:translate-x-1 hover:bg-muted/50 hover:text-foreground dark:hover:bg-white/[0.06]",
            );
            return (
              <Link
                key={item.section}
                href={item.href}
                className={className}
              >
                <Icon className="h-4 w-4 shrink-0 transition-transform duration-300 group-hover:scale-110" aria-hidden />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="mt-3 shrink-0 px-3 pb-2">
        <div className="flex items-center gap-2 rounded-xl border border-black/[0.08] dark:border-white/[0.08] bg-background/50 dark:bg-card/40 px-2.5 py-1.5 backdrop-blur-md transition-all duration-200 focus-within:border-primary/50 focus-within:shadow-[0_0_12px_rgba(var(--primary-rgb),0.12)]">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("sidebar.search_placeholder")}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
            aria-label={t("sidebar.search_placeholder")}
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="rounded p-0.5 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
              aria-label={t("btn.cancel")}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]">{conversationList}</div>

      <div className="shrink-0">{profileFooter}</div>
    </aside>
  );
}
