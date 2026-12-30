/**
 * Data of the sidebar "Projects" section and of the chat tree of the project page.
 *
 * Role: the sidebar lists the most recently used projects, each expandable into its own chat
 * folders and chats; the project page (`screens/projects/ProjectWorkspace.tsx`) shows the same tree
 * for one project. Both read and change it through the `projects` port (`data/projects.ts`).
 * Adapted from AION_Agents chat-ui (`lib/shell/use-sidebar-projects.ts`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Changes: HTTP calls became the `projects` port (no
 * user id / token, a `cancelled` flag instead of abort signals), no members and no automations, so
 * no 403 handling and no scheduled-chat filter; chats never written to are already left out by the
 * port.
 *
 * Refresh rules (unchanged from AION Agents):
 * - the project list follows every reload of the main conversation list (`items` identity: the
 *   activity order changes after each message), every `PROJECTS_CHANGED_EVENT` (create, rename,
 *   delete, relink in this window) and the window coming back to the foreground;
 * - a project's content is fetched only while it is expanded, and again on the same triggers;
 * - the sidebar and the project page keep each other in step with an in-page event, since folder
 *   changes and chat moves do not reload the main list;
 * - expanded projects and project folders are per-install conveniences kept in localStorage.
 */
import { useCallback, useEffect, useId, useMemo, useState } from "react";

import { useData } from "@/data/data-context";
import { PROJECTS_CHANGED_EVENT, ProjectError, type Project } from "@/data/projects";
import type { ChatFolder, ConversationSummary } from "@/domain/entities";
import { randomUUID } from "@/lib/uuid";

/** The sidebar shows only this many projects (most recent first) unless a search is active. */
export const RECENT_PROJECTS = 3;

const EXPANDED_PROJECTS_KEY = "aion-sidebar-projects-expanded";
const EXPANDED_FOLDERS_KEY = "aion-sidebar-project-folders-expanded";
/** Folders left open on the project page: kept apart from the sidebar's, which opens and closes on its own. */
const PAGE_EXPANDED_FOLDERS_KEY = "aion-project-page-folders-expanded";

/** One project row of the sidebar (the full project: `ProjectTree` reads only slug, name and colour). */
export type SidebarProject = Pick<Project, "slug" | "name"> & Partial<Project>;

/** Loaded content of a project: its chats and its folders. */
export interface SidebarProjectContent {
  chats: ConversationSummary[];
  folders: ChatFolder[];
}

/** Folder and chat operations of a project tree (shared by the sidebar and the project page). */
export interface ProjectTreeOps {
  /** Ids of the project folders left open. */
  expandedFolders: string[];
  toggleFolder: (folderId: string, open?: boolean) => void;
  /** Move a project chat into a folder of the same project, or out of any folder with `null`. */
  moveChat: (slug: string, convId: string, folderId: string | null) => Promise<void>;
  createFolder: (slug: string, name: string) => Promise<ChatFolder>;
  renameFolder: (slug: string, folderId: string, name: string) => Promise<void>;
  removeFolder: (slug: string, folderId: string) => Promise<void>;
}

/** Everything the Projects section needs. */
export interface SidebarProjectsApi extends ProjectTreeOps {
  /** Every project, most recently used first. */
  projects: SidebarProject[];
  /** Loaded content per project slug (absent until the project is expanded). */
  content: Record<string, SidebarProjectContent | undefined>;
  /** Slugs of the open projects. */
  expanded: string[];
  toggleProject: (slug: string, force?: boolean) => void;
  /** Create a chat inside the project; resolves with its id so the caller can open it. */
  newChat: (slug: string) => Promise<string>;
}

/** Ids remembered under `key`; malformed or blocked storage means "none". */
function readList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeList(key: string, ids: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* blocked storage: expansion just is not remembered */
  }
}

/** Toggle `id` in a remembered list; `open` forces a state. Returns `prev` when nothing changes. */
function toggled(prev: string[], id: string, open: boolean | undefined, key: string): string[] {
  const isOpen = prev.includes(id);
  const want = open ?? !isOpen;
  if (want === isOpen) return prev;
  const next = want ? [...prev, id] : prev.filter((x) => x !== id);
  writeList(key, next);
  return next;
}

/**
 * In-page sync between the two views of a project's chat tree (sidebar and project page). Each
 * hook instance tags its events with its own `source` and ignores its own ones (it already reloaded).
 */
const TREE_CHANGED_EVENT = "aion-project-tree-changed";

interface TreeChangedDetail {
  /** Hook instance that made the change. */
  source: string;
  /** "content": folders / chats changed; "expanded": a folder was opened or closed. */
  kind: "content" | "expanded";
  /** Project whose content changed (absent for "expanded"). */
  slug?: string;
}

function emitTreeChanged(detail: TreeChangedDetail): void {
  window.dispatchEvent(new CustomEvent<TreeChangedDetail>(TREE_CHANGED_EVENT, { detail }));
}

/** Listener callback for hook instances that do not follow the sidebar's open/closed state. */
const ignoreExpanded = (): void => {};

/** Subscribes to the tree changes made by the other hook instances. */
function useTreeChangedListener(source: string, onContent: (slug: string) => void, onExpanded: () => void): void {
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<TreeChangedDetail>).detail;
      if (!detail || detail.source === source) return;
      if (detail.kind === "expanded") onExpanded();
      else if (detail.slug) onContent(detail.slug);
    };
    window.addEventListener(TREE_CHANGED_EVENT, handler);
    return () => window.removeEventListener(TREE_CHANGED_EVENT, handler);
  }, [source, onContent, onExpanded]);
}

/** Bumps a counter on `PROJECTS_CHANGED_EVENT` and when the window comes back to the foreground. */
function useProjectsChangedVersion(enabled: boolean): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const bump = () => setVersion((v) => v + 1);
    // Back to the foreground: the user may have moved or renamed the folder in the Finder meanwhile.
    const onVisible = () => {
      if (document.visibilityState === "visible") bump();
    };
    window.addEventListener(PROJECTS_CHANGED_EVENT, bump);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(PROJECTS_CHANGED_EVENT, bump);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
  return version;
}

/**
 * Projects of the sidebar.
 *
 * @param opts.enabled the `projects` feature flag: false = no request, empty section.
 * @param opts.items main sidebar list: its reloads drive the refresh of projects and contents.
 */
export function useSidebarProjects({
  enabled,
  items,
}: {
  enabled: boolean;
  items: ConversationSummary[];
}): SidebarProjectsApi {
  const { projects: port } = useData();
  const [projects, setProjects] = useState<Project[]>([]);
  const [expanded, setExpanded] = useState<string[]>(() => readList(EXPANDED_PROJECTS_KEY));
  const [expandedFolders, setExpandedFolders] = useState<string[]>(() => readList(EXPANDED_FOLDERS_KEY));
  const [content, setContent] = useState<Record<string, SidebarProjectContent>>({});
  /** Bumped after each mutation to reload the expanded projects. */
  const [version, setVersion] = useState(0);
  const listVersion = useProjectsChangedVersion(enabled);
  const source = useId();

  // Project list, refreshed with the main list (activity order) and on project changes.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    port
      .list()
      .then((rows) => {
        if (!cancelled) setProjects(rows);
      })
      .catch(() => undefined); // the sidebar keeps working without the section
    return () => {
      cancelled = true;
    };
  }, [enabled, port, items, listVersion]);

  // Content of the expanded projects. Each project loads on its own: one failure (a project deleted
  // while it was remembered as expanded) must not leave the others stuck on the "…" placeholder.
  useEffect(() => {
    if (!enabled || expanded.length === 0) return;
    let cancelled = false;
    const loadOne = async (slug: string): Promise<SidebarProjectContent> => {
      const [folders, chats] = await Promise.all([port.folders(slug), port.conversations(slug)]);
      return { folders, chats };
    };
    void Promise.allSettled(expanded.map(loadOne)).then((results) => {
      if (cancelled) return;
      const gone = expanded.filter((_, i) => {
        const r = results[i]!;
        return r.status === "rejected" && r.reason instanceof ProjectError && r.reason.code === "project_not_found";
      });
      setContent((prev) => {
        // Rebuild from the expanded projects only; on a transient error keep the previous view.
        const next: Record<string, SidebarProjectContent> = {};
        results.forEach((r, i) => {
          const slug = expanded[i]!;
          if (r.status === "fulfilled") next[slug] = r.value;
          else if (!gone.includes(slug) && prev[slug]) next[slug] = prev[slug];
        });
        return next;
      });
      // Forget deleted projects, so they are not requested again at every refresh.
      if (gone.length > 0) {
        setExpanded((prev) => {
          const next = prev.filter((slug) => !gone.includes(slug));
          writeList(EXPANDED_PROJECTS_KEY, next);
          return next;
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, port, expanded, items, version, listVersion]);

  const toggleProject = useCallback((slug: string, open?: boolean) => {
    setExpanded((prev) => toggled(prev, slug, open, EXPANDED_PROJECTS_KEY));
  }, []);

  const toggleFolder = useCallback(
    (folderId: string, open?: boolean) => {
      setExpandedFolders((prev) => toggled(prev, folderId, open, EXPANDED_FOLDERS_KEY));
      emitTreeChanged({ source, kind: "expanded" });
    },
    [source],
  );

  /** Reloads the expanded projects and tells the project page that `slug` changed. */
  const reload = useCallback(
    (slug: string) => {
      setVersion((v) => v + 1);
      emitTreeChanged({ source, kind: "content", slug });
    },
    [source],
  );

  // Changes made on the project page: reload if that project is shown here.
  const onExternalContent = useCallback(
    (slug: string) => {
      if (expanded.includes(slug)) setVersion((v) => v + 1);
    },
    [expanded],
  );
  const onExternalExpanded = useCallback(() => setExpandedFolders(readList(EXPANDED_FOLDERS_KEY)), []);
  useTreeChangedListener(source, onExternalContent, onExternalExpanded);

  /** Creates a folder in the project and opens it; rethrows the port's errors. */
  const createFolder = useCallback(
    async (slug: string, name: string) => {
      const folder = await port.createFolder(slug, name);
      toggleFolder(folder.id, true);
      reload(slug);
      return folder;
    },
    [port, toggleFolder, reload],
  );

  const renameFolder = useCallback(
    async (slug: string, folderId: string, name: string) => {
      await port.updateFolder(slug, folderId, { name });
      reload(slug);
    },
    [port, reload],
  );

  const removeFolder = useCallback(
    async (slug: string, folderId: string) => {
      await port.deleteFolder(slug, folderId);
      reload(slug);
    },
    [port, reload],
  );

  /** Optimistic move, then reload (which restores the stored view on errors, rethrown to the caller). */
  const moveChat = useCallback(
    async (slug: string, conversationId: string, folderId: string | null) => {
      setContent((prev) => {
        const cur = prev[slug];
        if (!cur) return prev;
        return {
          ...prev,
          [slug]: { ...cur, chats: cur.chats.map((c) => (c.id === conversationId ? { ...c, folder_id: folderId } : c)) },
        };
      });
      try {
        await port.moveConversation(slug, conversationId, folderId);
      } finally {
        reload(slug);
      }
    },
    [port, reload],
  );

  /**
   * "+" of a project row: opens an empty chat of the project with a client-chosen id and returns it;
   * the caller navigates to it. It stays out of the tree until its first message (the port lists
   * only chats with messages), so an abandoned "+" leaves no visible row.
   */
  const newChat = useCallback(
    async (slug: string): Promise<string> => {
      const id = randomUUID();
      await port.createConversation(slug, id);
      return id;
    },
    [port],
  );

  return useMemo(
    () => ({
      projects,
      content,
      expanded,
      expandedFolders,
      toggleProject,
      toggleFolder,
      createFolder,
      renameFolder,
      removeFolder,
      moveChat,
      newChat,
    }),
    [projects, content, expanded, expandedFolders, toggleProject, toggleFolder, createFolder, renameFolder, removeFolder, moveChat, newChat],
  );
}

/** Chat tree of one project for the project page, with its load state. */
export interface ProjectChatTreeApi extends ProjectTreeOps {
  /** undefined while the first load runs. */
  content: SidebarProjectContent | undefined;
  /** Message of the last failed load, null when fine. */
  error: string | null;
  /** Reload now (after a chat was started from the page). */
  refresh: () => void;
}

/**
 * Chats and folders of one project for the project page (`ProjectChatTree`), with the same
 * operations as the sidebar. Reloaded when the main list changes (`items`), after each mutation and
 * when the sidebar changes this project; its own mutations tell the sidebar in turn. Folder open
 * state is independent of the sidebar's (its own localStorage key, no events).
 */
export function useProjectChatTree({ slug, items }: { slug: string; items: ConversationSummary[] }): ProjectChatTreeApi {
  const { projects: port } = useData();
  const [content, setContent] = useState<SidebarProjectContent | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<string[]>(() => readList(PAGE_EXPANDED_FOLDERS_KEY));
  const [version, setVersion] = useState(0);
  const source = useId();

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    Promise.all([port.folders(slug), port.conversations(slug)])
      .then(([folders, chats]) => {
        if (cancelled) return;
        setContent({ folders, chats });
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [port, slug, items, version]);

  /** Reloads this tree and tells the sidebar that the project changed. */
  const changed = useCallback(() => {
    setVersion((v) => v + 1);
    emitTreeChanged({ source, kind: "content", slug });
  }, [source, slug]);

  const toggleFolder = useCallback(
    (folderId: string, open?: boolean) => {
      // Page-only state: neither saved under the sidebar's key nor announced to it.
      setExpandedFolders((prev) => toggled(prev, folderId, open, PAGE_EXPANDED_FOLDERS_KEY));
    },
    [],
  );

  // Changes made from the sidebar to this project: reload at once.
  const onExternalContent = useCallback(
    (changedSlug: string) => {
      if (changedSlug === slug) setVersion((v) => v + 1);
    },
    [slug],
  );
  // Folders opened or closed in the sidebar are ignored: the page keeps its own open state.
  useTreeChangedListener(source, onExternalContent, ignoreExpanded);

  const createFolder = useCallback(
    async (s: string, name: string) => {
      const folder = await port.createFolder(s, name);
      toggleFolder(folder.id, true);
      changed();
      return folder;
    },
    [port, toggleFolder, changed],
  );

  const renameFolder = useCallback(
    async (s: string, folderId: string, name: string) => {
      await port.updateFolder(s, folderId, { name });
      changed();
    },
    [port, changed],
  );

  const removeFolder = useCallback(
    async (s: string, folderId: string) => {
      await port.deleteFolder(s, folderId);
      changed();
    },
    [port, changed],
  );

  /** Optimistic move, then reload (restores the stored view on errors, which are rethrown). */
  const moveChat = useCallback(
    async (s: string, conversationId: string, folderId: string | null) => {
      setContent((cur) =>
        cur ? { ...cur, chats: cur.chats.map((c) => (c.id === conversationId ? { ...c, folder_id: folderId } : c)) } : cur,
      );
      try {
        await port.moveConversation(s, conversationId, folderId);
      } finally {
        changed();
      }
    },
    [port, changed],
  );

  return { content, error, expandedFolders, toggleFolder, createFolder, renameFolder, removeFolder, moveChat, refresh: changed };
}
