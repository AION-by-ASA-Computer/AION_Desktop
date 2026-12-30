/**
 * Projects section content: one collapsible row per project with its folders and chats.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changes: extracted into its own file; presentational only (data comes from `use-sidebar-projects`,
 * which is empty while the `projects` feature flag is off).
 */
import { useEffect, useState } from "react";
import { ChevronRight, FolderPlus, Plus } from "lucide-react";

import type { ConversationSummary } from "@/domain/entities";
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { buildBranchTree } from "@/lib/sidebar/branch-tree";
import { ProjectMark } from "@/screens/projects/ProjectMark";
import type {
  SidebarProject,
  SidebarProjectContent,
  SidebarProjectsApi,
  ProjectTreeOps,
} from "@/shell/use-sidebar-projects";
import { FolderNameInput } from "./FolderNameInput";
import { FolderRow } from "./FolderRow";
import {
  dropZoneProps,
  folderErrorMessage,
  projectDragMime,
  projectRootKey,
  type RenderRow,
  type RowFolderCtx,
} from "./helpers";

/**
 * One project in the "Progetti" section: a collapsible row (project
 * stamp, name, actions "Nuova cartella" and "Apri progetto") that expands into
 * the user's folders of the project (one level, same rows as the classic
 * folders) and then the chats without folder. The project header and the
 * expanded body are the drop zones that take a chat out of its project folder
 * (it stays in the project); while such a chat is dragged a dashed "drop here"
 * strip appears below the folders, like in the "Chat" section, because a
 * project whose chats are all filed has no loose area to drop on. Drag & drop
 * and the "Cartella" menu only ever move a chat within its own project
 * (moving chats between projects is not supported).
 */
export function SidebarProjectRow({
  project,
  api,
  query,
  matches,
  currentId,
  dropTarget,
  setDropTarget,
  renderRow,
  onOpenChat,
}: {
  project: SidebarProject;
  api: SidebarProjectsApi;
  query: string;
  matches: (c: ConversationSummary) => boolean;
  currentId: string;
  dropTarget: string | undefined;
  setDropTarget: (v: string | undefined) => void;
  renderRow: RenderRow;
  /** Opens a chat in the main view (used by "+" after creating the chat). */
  onOpenChat: (id: string) => void;
}) {
  const t = useT();
  const slug = project.slug;
  const [startingChat, setStartingChat] = useState(false);

  /** "+": new chat inside this project, opened at once (see `api.newChat`). */
  const startProjectChat = () => {
    if (startingChat) return;
    setError(null);
    setStartingChat(true);
    api
      .newChat(slug)
      .then(onOpenChat)
      .catch((err: unknown) => setError(folderErrorMessage(err, t)))
      .finally(() => setStartingChat(false));
  };
  const data = api.content[slug];
  const open = query ? Boolean(data) || api.expanded.includes(slug) : api.expanded.includes(slug);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mime = projectDragMime(slug);
  const rootKey = projectRootKey(slug);
  const hasCurrent = (data?.chats ?? []).some((c) => c.id === currentId);

  // Dropping a project chat on the project row takes it out of its folder.
  const moveToRoot = (convId: string) => {
    setError(null);
    api.moveChat(slug, convId, null).catch((err: unknown) => setError(folderErrorMessage(err, t)));
  };

  const openForCreate = () => {
    setError(null);
    setCreating(true);
    api.toggleProject(slug, true);
  };

  return (
    <div>
      <div
        {...dropZoneProps(rootKey, mime, setDropTarget, moveToRoot)}
        className={cn(
          "group relative flex items-center gap-1 rounded-xl px-1.5 py-1 text-xs transition-colors duration-200 sm:text-[13px]",
          hasCurrent && !open ? "bg-primary/5 text-foreground" : "text-foreground/85 hover:bg-muted/60 hover:text-foreground dark:hover:bg-white/[0.06]",
          dropTarget === rootKey && "ring-1 ring-primary/40",
        )}
      >
        <button
          type="button"
          onClick={() => api.toggleProject(slug)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left"
          title={project.name}
        >
          <ChevronRight
            className={cn("h-3 w-3 shrink-0 text-muted-foreground/70 transition-transform duration-200", open && "rotate-90")}
            aria-hidden
          />
          <ProjectMark name={project.name} slug={slug} color={project.color} />
          <span className="truncate font-medium">{project.name}</span>
        </button>
        <div className="flex shrink-0 items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <button
            type="button"
            onClick={openForCreate}
            className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
            title={t("sidebar.folders.new")}
            aria-label={`${t("sidebar.folders.new")}: ${project.name}`}
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden />
          </button>
          {/* New chat in this project, like "Nuova conversazione" for classic chats. */}
          <button
            type="button"
            onClick={startProjectChat}
            disabled={startingChat}
            className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground disabled:opacity-50"
            title={t("projects_ws.new_chat_in_project")}
            aria-label={`${t("projects_ws.new_chat_in_project")}: ${project.name}`}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </div>

      {open ? (
        <ProjectTreeBody
          slug={slug}
          data={data}
          ops={api}
          query={query}
          matches={matches}
          dropTarget={dropTarget}
          setDropTarget={setDropTarget}
          renderRow={renderRow}
          creating={creating}
          onCreatingChange={setCreating}
          error={error}
          onError={setError}
          className="mb-1 ml-[18px] mt-0.5 rounded-r-lg border-l border-sidebar-border pl-1.5"
        />
      ) : null}
    </div>
  );
}

/**
 * Content of one project as a tree: its folders (rename / delete, drop
 * target, open state shared through `ops.expandedFolders`) with their chats,
 * then the chats without folder. Chats can be dragged between folders and to
 * the root, or filed from their "⋯" menu (`RowFolderCtx`); deleting and
 * renaming a chat are done by the rows themselves (`renderRow`).
 *
 * Shared by the sidebar ("Progetti" section, `SidebarProjectRow`) and the
 * project page (`components/projects/ProjectChatTree.tsx`), so a project's
 * chats behave and look the same in both places. The container is the drop
 * zone of the project root (moving a chat out of its folder).
 */
export function ProjectTreeBody({
  slug,
  data,
  ops,
  query,
  matches,
  dropTarget,
  setDropTarget,
  renderRow,
  creating,
  onCreatingChange,
  error,
  onError,
  className,
}: {
  slug: string;
  /** Loaded content (undefined while loading: shows "…"). */
  data: SidebarProjectContent | undefined;
  ops: ProjectTreeOps;
  /** Lower-case search text ("" = none): folders open and filter by it. */
  query: string;
  matches: (c: ConversationSummary) => boolean;
  dropTarget: string | undefined;
  setDropTarget: (v: string | undefined) => void;
  renderRow: RenderRow;
  /** Inline "new folder" field open (driven by the caller's "+ cartella" button). */
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
  error: string | null;
  onError: (msg: string | null) => void;
  className?: string;
}) {
  const t = useT();
  const mime = projectDragMime(slug);
  const rootKey = projectRootKey(slug);
  /** This project's chat being dragged (drives the "drop here" strip). */
  const [draggingId, setDraggingId] = useState<string | null>(null);

  // Same reset as the main list: a successful drop re-renders the dragged row
  // elsewhere and its own `dragend` may never fire. Capture phase because the
  // drop zones stop the `drop` event's propagation.
  useEffect(() => {
    if (!draggingId) return;
    const reset = () => setDraggingId(null);
    window.addEventListener("drop", reset, true);
    window.addEventListener("dragend", reset, true);
    return () => {
      window.removeEventListener("drop", reset, true);
      window.removeEventListener("dragend", reset, true);
    };
  }, [draggingId]);

  const chats = (data?.chats ?? []).filter(matches);
  // Branches of project chats are drawn under the chat they come from.
  const tree = buildBranchTree(chats);
  const topLevel = chats.filter((c) => !tree.isNested(c));
  const folderIds = new Set((data?.folders ?? []).map((f) => f.id));
  const loose = topLevel.filter((c) => !c.folder_id || !folderIds.has(c.folder_id));
  const byFolder = (fid: string) => topLevel.filter((c) => c.folder_id === fid);
  const visibleFolders = (data?.folders ?? []).filter(
    (f) => !query || f.name.toLowerCase().includes(query) || byFolder(f.id).length > 0,
  );
  const draggingFiled = (data?.chats ?? []).some(
    (c) => c.id === draggingId && Boolean(c.folder_id) && folderIds.has(c.folder_id as string),
  );

  const move = (convId: string, folderId: string | null) => {
    onError(null);
    ops.moveChat(slug, convId, folderId).catch((err: unknown) => onError(folderErrorMessage(err, t)));
  };

  /** Folder context of this project's chat rows. */
  const ctxFor = (c: ConversationSummary): RowFolderCtx => ({
    folders: data?.folders ?? [],
    folderId: c.folder_id && folderIds.has(c.folder_id) ? c.folder_id : null,
    dragMime: mime,
    onMove: move,
    onCreateAndMove: async (convId, name) => {
      const folder = await ops.createFolder(slug, name);
      move(convId, folder.id);
    },
    onDragStart: setDraggingId,
    onDragEnd: () => {
      setDraggingId(null);
      setDropTarget(undefined);
    },
    hideFavorite: true,
  });

  return (
    <div
      {...dropZoneProps(rootKey, mime, setDropTarget, (id) => move(id, null))}
      className={cn("space-y-0.5 transition-colors", className, dropTarget === rootKey && "bg-primary/5")}
    >
      {creating ? (
        <FolderNameInput
          placeholder={t("sidebar.folders.name_placeholder")}
          onSubmit={async (name) => {
            await ops.createFolder(slug, name);
            onCreatingChange(false);
          }}
          onCancel={() => onCreatingChange(false)}
        />
      ) : null}
      {error ? (
        <p role="alert" className="px-2 pb-1 text-[11px] text-rose-500">
          {error}
        </p>
      ) : null}
      {!data ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">…</p>
      ) : (
        <>
          {visibleFolders.map((f) => (
            <FolderRow
              key={f.id}
              folder={f}
              open={Boolean(query) || ops.expandedFolders.includes(f.id)}
              loaded
              isDropTarget={dropTarget === f.id}
              onToggle={() => ops.toggleFolder(f.id)}
              onRename={(name) => ops.renameFolder(slug, f.id, name)}
              onDelete={() =>
                ops.removeFolder(slug, f.id).catch((err: unknown) => onError(folderErrorMessage(err, t)))
              }
              dropProps={dropZoneProps(f.id, mime, setDropTarget, (id) => move(id, f.id))}
            >
              {byFolder(f.id).map((c) => renderRow(c, false, ctxFor(c), tree))}
            </FolderRow>
          ))}
          {draggingFiled ? (
            <p className="mx-1 my-1 rounded-lg border border-dashed border-primary/40 px-2 py-1.5 text-center text-[11px] text-muted-foreground">
              {t("sidebar.folders.drop_here")}
            </p>
          ) : null}
          {loose.map((c) => renderRow(c, false, ctxFor(c), tree))}
          {chats.length === 0 && visibleFolders.length === 0 && !creating ? (
            <p className="px-2 py-1 text-[11px] text-muted-foreground">{t("sidebar.project_no_chats")}</p>
          ) : null}
        </>
      )}
    </div>
  );
}
