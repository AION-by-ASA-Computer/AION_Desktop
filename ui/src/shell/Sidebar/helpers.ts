/**
 * Shared helpers of the sidebar: drag & drop types and drop-zone props, folder error messages and the
 * row/folder context types passed between the list, the folder rows and the conversation rows.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changes: split out of the monolithic component; `FolderError` (folders port) replaces the HTTP error
 * classes; the project-folder error class is gone with the projects API.
 */
import type React from "react";

import type { ChatFolder, ConversationSummary } from "@/domain/entities";
import { FolderError } from "@/data/folders";
import type { BranchTree } from "@/lib/sidebar/branch-tree";

/** Translator returned by `useT()`. */
type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function isFavorite(c: ConversationSummary) {
  return c.metadata?.favorite === true || c.metadata?.favorite === "true";
}

/**
 * DataTransfer type of a dragged classic chat (its id). Project chats use
 * `projectDragMime(slug)`: a drop zone only reacts to chats of its own scope,
 * so a chat can never be dropped into another project or out of its project
 * (the type is readable during `dragover`, the data is not).
 */
export const DRAG_MIME = "application/x-aion-conversation";

/** Drag type of the chats of one project (slugs are lowercase, MIME-safe). */
export function projectDragMime(slug: string): string {
  return `application/x-aion-project-conversation-${slug}`;
}

/** Drop-zone key of the "Chat" section root (classic chats without folder). */
export const CHAT_ROOT_KEY = "chat-root";
/** Drop-zone key of a project root (its chats without folder). */
export const projectRootKey = (slug: string) => `project:${slug}`;

function isDragOf(e: React.DragEvent, mime: string): boolean {
  return Array.from(e.dataTransfer.types).includes(mime);
}

/** Maps a folder port error (`FolderError`) to a translated message; anything else is a generic failure. */
export function folderErrorMessage(err: unknown, t: Translate): string {
  const code = err instanceof FolderError ? err.code : "";
  if (code === "folder_name_taken") return t("sidebar.folders.name_taken");
  if (code === "folder_name_too_long") return t("sidebar.folders.name_too_long");
  if (code === "folder_limit_reached") return t("sidebar.folders.limit_reached");
  return t("sidebar.folders.error");
}

/**
 * Drop-target props for a folder header, the "Chat" section or a project.
 *
 * `key` identifies the zone for the highlight (`dropTarget` in
 * ThreadSidebar); `mime` is the drag type it accepts. Zones nest (folders
 * inside "Chat" or inside a project), so events stop at the innermost zone;
 * `dragleave` ignores moves between children.
 */
export function dropZoneProps(
  key: string,
  mime: string,
  setDropTarget: (v: string | undefined) => void,
  onDropChat: (convId: string) => void,
) {
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!isDragOf(e, mime)) return;
      e.preventDefault(); // required to allow the drop
      e.stopPropagation(); // the innermost zone wins
      e.dataTransfer.dropEffect = "move";
      setDropTarget(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setDropTarget(undefined);
    },
    onDrop: (e: React.DragEvent) => {
      if (!isDragOf(e, mime)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(undefined);
      const convId = e.dataTransfer.getData(mime);
      if (convId) onDropChat(convId);
    },
  };
}

/** Folder context of a conversation row: drag source + "Cartella" menu, in one scope
 *  (classic chats, or the chats of one project). */
export type RowFolderCtx = {
  /** Folders the chat can go in (same scope as the chat). */
  folders: ChatFolder[];
  /** Current (optimistic) folder of the chat, null = none. */
  folderId: string | null;
  /** Drag type of the row: drop zones accept only chats of their scope. */
  dragMime: string;
  onMove: (convId: string, folderId: string | null) => void;
  /** Creates a folder in the scope and files the chat in it (rejects on API errors). */
  onCreateAndMove: (convId: string, name: string) => Promise<void>;
  onDragStart: (convId: string) => void;
  onDragEnd: () => void;
  /** Project chats have no favorite (Favorites lists classic chats only). */
  hideFavorite?: boolean;
};

/**
 * Draws one chat row of a list, with its branches nested below.
 *
 * @param ctx folder context of the row (`null` = none: nested branches).
 * @param tree branch tree of the list being drawn (`lib/sidebar/branch-tree.ts`).
 */
export type RenderRow = (
  c: ConversationSummary,
  favorite: boolean,
  ctx?: RowFolderCtx | null,
  tree?: BranchTree,
) => React.ReactNode;
