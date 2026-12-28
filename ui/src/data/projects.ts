/**
 * Port `projects`: project workspaces, each backed by a real folder on the user's computer.
 *
 * Role: replaces the vendor client `lib/api/projects.ts` (AION Agents `/v1/projects*`). A project has a
 * name, a description, instructions (the vendor `SOUL.md`) and a folder the user sees in Finder /
 * Explorer: its files are the project documents and it is the working folder of the project's chats,
 * where the agent reads and writes. The instructions and the extracted text of the PDFs live in the
 * `.aion/` sub-folder, managed by the shell. Members, roles, project memory and automations of the web
 * app do not exist here (one local user).
 * Used by the projects screens (`screens/projects/`), the sidebar tree (`shell/use-sidebar-projects.ts`)
 * and the chat header / dock (project badge, project files). Implementations: `adapters/shell/projects.ts`
 * (Tauri) and `adapters/store/projects.ts` (browser preview and tests). Interfaces only.
 */
import type { AgentColor } from '@/data/profiles'
import type { ChatFolder, ConversationSummary } from '@/domain/entities'

/** A project as the screens show it (the vendor `Project` without members, plus its folder). */
export interface Project {
  /** Stable id, also written in `<folder>/.aion/project.json` so a moved folder is recognised. */
  id: string
  /** Address of the project in routes (`/projects/<slug>`); never changes. */
  slug: string
  name: string
  description: string
  /** Absolute path of the project folder. */
  root_path: string
  /** The folder is gone (moved or renamed in the file manager): the page offers "Relink". */
  missing: boolean
  /** The project has instructions. */
  has_soul: boolean
  /** Plain-text start of the instructions (cards of the projects page). */
  soul_excerpt?: string | null
  /** Files in the project folder (without `.aion/` and hidden files). */
  documents_count: number
  /** Chats of the project with at least one message. */
  chats_count: number
  created_at: string
  updated_at: string
  /** Later of `updated_at` and the latest chat of the project: the sidebar lists recent ones first. */
  last_activity_at: string
  /** Colour id picked by the user (`AGENT_COLORS`); null = the screens derive one from the slug (`colorOf`). */
  color: string | null
}

/** What a file of the project folder is (drives the icon and the extraction). */
export type ProjectFileKind = 'pdf' | 'text' | 'office' | 'other'

/**
 * Whether the agent can read the text of a file: `direct` (a text file), `ready` (PDF extracted),
 * `pending` / `processing` (PDF in the extraction queue), `failed`, `unsupported` (no text: images,
 * Office documents for now).
 */
export type ProjectFileStatus = 'direct' | 'ready' | 'pending' | 'processing' | 'failed' | 'unsupported'

/** One file of the project folder (the `ProjectFile` of `src-tauri/src/projects/disk.rs`). */
export interface ProjectFile {
  /** Relative to the project folder, `/`-separated. */
  path: string
  size: number
  /** Last change, ms since the epoch (null when the OS does not say). */
  modified: number | null
  kind: ProjectFileKind
  status: ProjectFileStatus
  /** Extracted Markdown, relative to the project folder, when `status` is `ready`. */
  text_path: string | null
  /** Reason of a failed extraction (`unreadable`, `no_text`, `no_runtime`, `timeout`, `failed`). */
  error: string | null
}

/** Result of {@link ProjectsPort.scan}. */
export interface ProjectScan {
  files: ProjectFile[]
  /** The folder holds more files than the scan lists. */
  truncated: boolean
}

/** The project instructions and their limit (`.aion/SOUL.md`). */
export interface ProjectInstructions {
  content: string
  max_chars: number
}

/**
 * A folder chosen in the native dialog. The path is only shown to the user: create / relink take the
 * opaque `pickId`, so the WebView can never make an arbitrary path the agent's working folder.
 */
export interface FolderPick {
  pickId: string
  path: string
}

/** Fields of a new project. */
export interface ProjectInput {
  name: string
  description?: string
  /** Folder chosen with {@link ProjectsPort.pickFolder}; omitted = `~/Documents/AION/<name>`. */
  pickId?: string
  color?: AgentColor
}

/** Error code carried by {@link ProjectError}. */
export type ProjectErrorCode =
  | 'project_not_found'
  | 'project_name_required'
  | 'project_name_too_long'
  | 'project_description_too_long'
  | 'project_soul_too_long'
  | 'project_folder_missing'
  | 'project_folder_in_use'
  | 'project_folder_not_allowed'
  | 'conversation_not_in_project'
  | 'projects_unavailable'

/** Failure of a project operation the UI can explain with a translated message. */
export class ProjectError extends Error {
  readonly code: ProjectErrorCode
  constructor(code: ProjectErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'ProjectError'
    this.code = code
  }
}

/**
 * Window event sent after every change to the project list or to a project's own data (create,
 * rename, instructions, relink, delete). The sidebar reloads its list on it, as in the web app.
 */
export const PROJECTS_CHANGED_EVENT = 'aion-projects-changed'

/** Dispatches {@link PROJECTS_CHANGED_EVENT}. */
export function notifyProjectsChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT))
}

/** Port `projects`. Mutations announce themselves with {@link notifyProjectsChanged}. */
export interface ProjectsPort {
  /** Every project, most recently used first. */
  list(): Promise<Project[]>
  /** One project (also marks it as opened). @throws ProjectError `project_not_found` */
  get(slug: string): Promise<Project>
  /** Folder a new project called `name` would get by default (shown in the creation dialog). */
  defaultLocation(name: string): Promise<string>
  /** Opens the native folder dialog; null when the user cancels. */
  pickFolder(): Promise<FolderPick | null>
  /**
   * Creates a project. Without `pickId` its folder is created under `~/Documents/AION/`; with one, the
   * chosen folder (empty or not) becomes the project folder and its files stay where they are.
   */
  create(input: ProjectInput): Promise<Project>
  /** Rename, re-describe and/or recolour. The folder is never renamed (chats keep their paths). */
  update(slug: string, patch: { name?: string; description?: string; color?: AgentColor }): Promise<Project>
  /** Points the project at another folder (after it was moved or renamed). */
  relink(slug: string, pickId: string): Promise<Project>
  /** Deletes the project and its chats. The folder and the user's files are left untouched. */
  delete(slug: string): Promise<void>
  /** The instructions of the project. */
  getInstructions(slug: string): Promise<ProjectInstructions>
  /** Saves the instructions; empty text removes them. @throws ProjectError `project_soul_too_long` */
  saveInstructions(slug: string, content: string): Promise<ProjectInstructions>
  /** Reads the folder again and queues the PDFs whose text is missing or stale. */
  scan(slug: string): Promise<ProjectScan>
  /**
   * Copies a file into the project folder (or its sub-folder `dir`). Never overwrites: a taken name
   * gets a suffix. Resolves with the relative path written.
   */
  upload(slug: string, name: string, bytes: Uint8Array, dir?: string): Promise<string>
  /** Opens the project folder in the file manager, or selects the file `path` in it. */
  reveal(slug: string, path?: string): Promise<void>
  /** Chats of the project with at least one message, newest first (optionally of one folder). */
  conversations(slug: string, folderId?: string): Promise<ConversationSummary[]>
  /**
   * Opens chat `id` (chosen by the caller) inside the project before its first message; idempotent.
   * `profile` is the starting agent.
   */
  createConversation(slug: string, id: string, profile?: string): Promise<ConversationSummary>
  /** Chat folders of the project (organisational only: they are not folders on disk). */
  folders(slug: string): Promise<ChatFolder[]>
  /** Creates a chat folder inside the project. */
  createFolder(slug: string, name: string): Promise<ChatFolder>
  /** Renames and/or reorders a chat folder of the project. */
  updateFolder(slug: string, folderId: string, patch: { name?: string; position?: number }): Promise<ChatFolder>
  /** Deletes a chat folder of the project; its chats stay in the project, outside any folder. */
  deleteFolder(slug: string, folderId: string): Promise<void>
  /** Files a project chat in a folder of the same project, or out of any folder with `null`. */
  moveConversation(slug: string, conversationId: string, folderId: string | null): Promise<void>
}

