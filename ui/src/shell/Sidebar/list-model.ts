/**
 * Pure model of the sidebar conversation list: search filter, favorites, folders and branch nesting.
 *
 * Role: the filtering/partition logic of the web `ThreadSidebar`, lifted out of the component so it
 * can be unit-tested without React. `Sidebar` memoises the result and only renders it.
 * Rules (unchanged from the web sidebar): favorites win over folders (a favorite chat is listed only
 * under Favorites), branches are drawn under their parent in whatever section it is, and while
 * searching only folders whose name or chats match stay visible. There is NO date grouping, exactly
 * like the web sidebar (the `sidebar.bucket_*` strings in the locale files are unused there too).
 */
import type { ChatFolder, ConversationSummary } from "@/domain/entities";
import { buildBranchTree, type BranchTree } from "@/lib/sidebar/branch-tree";
import { isFavorite } from "./helpers";

/** Result of {@link buildSidebarList}. */
export interface SidebarListModel {
  /** Chats matching the search (all of them when the query is empty). */
  filtered: ConversationSummary[];
  /** Branch tree of `filtered`: nested branches are drawn under their parent row. */
  tree: BranchTree;
  /** Top-level favorite chats (Pinned section). */
  favorited: ConversationSummary[];
  /** Top-level chats in no folder and not favorite (Chats section root). */
  normal: ConversationSummary[];
  /** Top-level, non-favorite chats of each folder, keyed by folder id. */
  byFolder: Map<string, ConversationSummary[]>;
  /** Folders to show: all, or (searching) those whose name or chats match. */
  visibleFolders: ChatFolder[];
}

/**
 * @param all every known chat (main list plus the chats of expanded folders)
 * @param query lower-cased, trimmed search text ("" = no search)
 * @param folders sidebar folders in display order
 * @param folderOf (optimistic) folder id of a chat, null = none
 */
export function buildSidebarList(
  all: ConversationSummary[],
  query: string,
  folders: ChatFolder[],
  folderOf: (c: ConversationSummary) => string | null,
): SidebarListModel {
  const filtered = all.filter(
    (c) => !query || (c.title || "").toLowerCase().includes(query) || c.id.toLowerCase().includes(query),
  );
  const tree = buildBranchTree(filtered);
  const favorited = filtered.filter((c) => isFavorite(c) && !tree.isNested(c));
  const normal = filtered.filter((c) => !isFavorite(c) && folderOf(c) === null && !tree.isNested(c));
  const byFolder = new Map<string, ConversationSummary[]>();
  for (const c of filtered) {
    const fid = folderOf(c);
    if (!fid || isFavorite(c) || tree.isNested(c)) continue;
    byFolder.set(fid, [...(byFolder.get(fid) ?? []), c]);
  }
  const visibleFolders = query
    ? folders.filter((f) => f.name.toLowerCase().includes(query) || (byFolder.get(f.id)?.length ?? 0) > 0)
    : folders;
  return { filtered, tree, favorited, normal, byFolder, visibleFolders };
}
