/**
 * Data contract of the sidebar "Projects" section, behind the `projects` feature flag.
 *
 * Role: the web sidebar lists the most recent shared project workspaces, each expandable into its
 * own folders and chats. AION Desktop has no projects yet (they need the AION server), so there is
 * no `projects` port and the hook returns an empty, inert API. The shapes below are what `ProjectTree`
 * renders, so wiring a future port only means filling this hook; the sidebar code stays untouched.
 * Adapted from AION_Agents chat-ui (`lib/shell/use-sidebar-projects.ts`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md.
 */
import type { ChatFolder, ConversationSummary } from "@/domain/entities";

/** The sidebar shows only this many projects (most recent first) unless a search is active. */
export const RECENT_PROJECTS = 3;

/** One project row of the sidebar. */
export interface SidebarProject {
  slug: string;
  name: string;
}

/** Loaded content of a project: its chats and its folders. */
export interface SidebarProjectContent {
  chats: ConversationSummary[];
  folders: ChatFolder[];
}

/** Folder and chat operations of a project tree (shared by the sidebar and any project page). */
export interface ProjectTreeOps {
  /** Ids of the project folders left open. */
  expandedFolders: string[];
  toggleFolder: (folderId: string) => void;
  /** Move a project chat into a folder of the same project, or out of any folder with `null`. */
  moveChat: (slug: string, convId: string, folderId: string | null) => Promise<void>;
  createFolder: (slug: string, name: string) => Promise<ChatFolder>;
  renameFolder: (slug: string, folderId: string, name: string) => Promise<void>;
  removeFolder: (slug: string, folderId: string) => Promise<void>;
}

/** Everything the Projects section needs. */
export interface SidebarProjectsApi extends ProjectTreeOps {
  projects: SidebarProject[];
  /** Loaded content per project slug (absent until the project is expanded). */
  content: Record<string, SidebarProjectContent | undefined>;
  /** Slugs of the open projects. */
  expanded: string[];
  toggleProject: (slug: string, force?: boolean) => void;
  /** Create a chat inside the project; resolves with its id so the caller can open it. */
  newChat: (slug: string) => Promise<string>;
}

/** Stable empty API: no projects exist, every operation is rejected (never reachable from the UI). */
const EMPTY_API: SidebarProjectsApi = {
  projects: [],
  content: {},
  expanded: [],
  expandedFolders: [],
  toggleProject: () => undefined,
  toggleFolder: () => undefined,
  moveChat: () => Promise.reject(new Error("projects are not available")),
  createFolder: () => Promise.reject(new Error("projects are not available")),
  renameFolder: () => Promise.reject(new Error("projects are not available")),
  removeFolder: () => Promise.reject(new Error("projects are not available")),
  newChat: () => Promise.reject(new Error("projects are not available")),
};

/**
 * Projects of the sidebar.
 *
 * @param opts.enabled the `projects` feature flag; kept as a parameter so the sidebar passes
 *   `features.projects` and a real implementation can skip its fetches when off.
 * @returns the inert empty API until a projects port exists.
 */
export function useSidebarProjects(_opts: { enabled: boolean }): SidebarProjectsApi {
  return EMPTY_API;
}
