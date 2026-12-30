/**
 * In-memory implementation of the `projects` port, for the browser preview (`vite`) and the tests.
 *
 * Role: outside the Tauri shell there is no disk, so a "folder" is only a path string and the documents
 * are files kept in memory; everything is lost on reload. It follows the same rules as the shell
 * (`src-tauri/src/projects/`): name and instruction limits, a chat joins a project only before its first
 * message, deleting a project deletes its chats. Chat summaries come from the `conversations` port it
 * is given. Limitation: the in-memory conversations store does not know about projects, so in the
 * browser preview project chats also appear in the classic list (the shell keeps them apart).
 */
import type { ChatFolder, ConversationSummary } from '@/domain/entities'
import type { ConversationsPort } from '@/data/conversations'
import { FolderError } from '@/data/folders'
import {
  notifyProjectsChanged,
  ProjectError,
  type Project,
  type ProjectFile,
  type ProjectFileKind,
  type ProjectsPort,
} from '@/data/projects'

/** Limits of `src-tauri/src/projects/` (name, description, instructions). */
const NAME_MAX = 128
const DESCRIPTION_MAX = 1000
const SOUL_MAX_CHARS = 12_000

/** Where projects go by default, as on the desktop (`~/Documents/AION/<name>`). */
const DEFAULT_PARENT = '~/Documents/AION'

/** Internal record of one project. */
interface StoredProject {
  project: Project
  soul: string
  /** Files of the "folder", by relative path. */
  files: Map<string, { size: number; modified: number }>
  /** Chats of the project. */
  chats: Set<string>
  folders: ChatFolder[]
  /** Chat id → folder id. */
  placement: Map<string, string>
}

/** ISO timestamp. */
const now = () => new Date().toISOString()

/** Kind of a file from its extension (same table, shortened, as `disk::kind_of`). */
function kindOf(path: string): ProjectFileKind {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'pdf') return 'pdf'
  if (['md', 'txt', 'csv', 'json', 'yaml', 'yml', 'html', 'xml', 'log'].includes(ext)) return 'text'
  if (['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp'].includes(ext)) return 'office'
  return 'other'
}

/** Slug from a name: lowercase ASCII words joined by `-`, never empty. */
function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return base || 'project'
}

/**
 * Create the in-memory projects port.
 *
 * @param deps.conversations source of the chat summaries (the in-memory conversations port)
 * @param deps.newId id generator, injectable so tests get stable ids
 */
export function createMemoryProjects(deps: { conversations: ConversationsPort; newId?: () => string }): ProjectsPort {
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const projects = new Map<string, StoredProject>()

  /** The record of `slug`. @throws ProjectError `project_not_found` */
  function require(slug: string): StoredProject {
    const p = projects.get(slug)
    if (!p) throw new ProjectError('project_not_found')
    return p
  }

  /** Normalised name. @throws ProjectError when empty or too long */
  function cleanName(raw: string): string {
    const name = raw.split(/\s+/).filter(Boolean).join(' ')
    if (!name) throw new ProjectError('project_name_required')
    if ([...name].length > NAME_MAX) throw new ProjectError('project_name_too_long')
    return name
  }

  /** Trimmed description. @throws ProjectError when too long */
  function cleanDescription(raw: string): string {
    const text = raw.trim()
    if ([...text].length > DESCRIPTION_MAX) throw new ProjectError('project_description_too_long')
    return text
  }

  /** Summaries of the project chats that have messages, newest first. */
  async function chatsOf(p: StoredProject): Promise<ConversationSummary[]> {
    const rows = await Promise.all([...p.chats].map((id) => deps.conversations.get(id)))
    return rows
      .filter((c): c is ConversationSummary => !!c && (c.message_count ?? 0) > 0)
      .map((c) => ({
        ...c,
        folder_id: p.placement.get(c.id) ?? null,
        project_slug: p.project.slug,
        project_name: p.project.name,
        project_color: p.project.color,
        project_root: p.project.root_path,
      }))
      .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
  }

  /** The project as the screens see it, with fresh counters. */
  async function view(p: StoredProject): Promise<Project> {
    const chats = await chatsOf(p)
    const latest = chats[0]?.updated_at ?? ''
    const soul = p.soul.trim()
    return structuredClone({
      ...p.project,
      has_soul: soul !== '',
      soul_excerpt: soul ? soul.slice(0, 220) : null,
      documents_count: p.files.size,
      chats_count: chats.length,
      last_activity_at: latest > p.project.updated_at ? latest : p.project.updated_at,
    })
  }

  /** Marks `p` as changed and announces it. */
  function touched(p: StoredProject): void {
    p.project.updated_at = now()
    notifyProjectsChanged()
  }

  /** Folder of `folderId` in `p`. @throws FolderError `folder_not_found` */
  function folderOf(p: StoredProject, folderId: string): ChatFolder {
    const f = p.folders.find((x) => x.id === folderId)
    if (!f) throw new FolderError('folder_not_found')
    return f
  }

  /** Valid folder name, unique in the project. @throws FolderError */
  function folderName(p: StoredProject, raw: string, exceptId?: string): string {
    const name = raw.trim()
    if (!name) throw new FolderError('folder_name_required')
    if ([...name].length > NAME_MAX) throw new FolderError('folder_name_too_long')
    if (p.folders.some((f) => f.id !== exceptId && f.name.toLowerCase() === name.toLowerCase())) {
      throw new FolderError('folder_name_taken')
    }
    return name
  }

  /** Folder rows with their chat counts. */
  function foldersOf(p: StoredProject): ChatFolder[] {
    return [...p.folders]
      .sort((a, b) => a.position - b.position)
      .map((f) => ({ ...f, conversation_count: [...p.placement.values()].filter((id) => id === f.id).length }))
  }

  return {
    async list() {
      const views = await Promise.all([...projects.values()].map(view))
      return views.sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at))
    },
    async get(slug) {
      return view(require(slug))
    },
    async defaultLocation(name) {
      return `${DEFAULT_PARENT}/${name.trim() || 'Project'}`
    },
    async pickFolder() {
      // No native dialog in a browser: a chosen folder cannot exist here.
      return null
    },
    async create(input) {
      const name = cleanName(input.name)
      const description = cleanDescription(input.description ?? '')
      if (input.pickId) throw new ProjectError('projects_unavailable')
      let slug = slugify(name)
      for (let i = 2; projects.has(slug); i++) slug = `${slugify(name)}-${i}`
      const stamp = now()
      const record: StoredProject = {
        project: {
          id: newId(),
          slug,
          name,
          description,
          root_path: `${DEFAULT_PARENT}/${name}`,
          missing: false,
          has_soul: false,
          soul_excerpt: null,
          documents_count: 0,
          chats_count: 0,
          created_at: stamp,
          updated_at: stamp,
          last_activity_at: stamp,
          color: input.color ?? null,
        },
        soul: '',
        files: new Map(),
        chats: new Set(),
        folders: [],
        placement: new Map(),
      }
      projects.set(slug, record)
      notifyProjectsChanged()
      return view(record)
    },
    async update(slug, patch) {
      const p = require(slug)
      if (patch.name !== undefined) p.project.name = cleanName(patch.name)
      if (patch.description !== undefined) p.project.description = cleanDescription(patch.description)
      if (patch.color !== undefined) p.project.color = patch.color
      touched(p)
      return view(p)
    },
    async relink() {
      throw new ProjectError('projects_unavailable')
    },
    async delete(slug) {
      const p = require(slug)
      // The chats go with the project (as in the shell); the "folder" has nothing real to keep.
      for (const id of p.chats) await deps.conversations.delete(id).catch(() => undefined)
      projects.delete(slug)
      notifyProjectsChanged()
    },
    async getInstructions(slug) {
      return { content: require(slug).soul, max_chars: SOUL_MAX_CHARS }
    },
    async saveInstructions(slug, content) {
      const p = require(slug)
      const clean = content.trim()
      if ([...clean].length > SOUL_MAX_CHARS) throw new ProjectError('project_soul_too_long')
      p.soul = clean
      touched(p)
      return { content: clean, max_chars: SOUL_MAX_CHARS }
    },
    async scan(slug) {
      const p = require(slug)
      const files: ProjectFile[] = [...p.files.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, meta]) => {
          const kind = kindOf(path)
          return {
            path,
            size: meta.size,
            modified: meta.modified,
            kind,
            // Nothing extracts PDFs in the browser: they stay queued.
            status: kind === 'text' ? 'direct' : kind === 'pdf' ? 'pending' : 'unsupported',
            text_path: null,
            error: null,
          }
        })
      return { files, truncated: false }
    },
    async upload(slug, name, bytes, dir) {
      const p = require(slug)
      const base = dir ? `${dir}/${name}` : name
      // Never overwrite, like `disk::add_file`: `name (2).ext`, `name (3).ext`...
      let path = base
      const dot = base.lastIndexOf('.')
      const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, '']
      for (let i = 2; p.files.has(path); i++) path = `${stem} (${i})${ext}`
      p.files.set(path, { size: bytes.byteLength, modified: Date.now() })
      return path
    },
    async reveal(slug) {
      require(slug)
    },
    async conversations(slug, folderId) {
      const chats = await chatsOf(require(slug))
      return folderId ? chats.filter((c) => c.folder_id === folderId) : chats
    },
    async createConversation(slug, id, profile) {
      const p = require(slug)
      const existing = await deps.conversations.get(id)
      const inAnother = [...projects.values()].some((o) => o !== p && o.chats.has(id))
      const used = !!existing && ((existing.message_count ?? 0) > 0 || !!existing.forked_from_id)
      if (inAnother || (!p.chats.has(id) && used)) throw new ProjectError('conversation_not_in_project')
      p.chats.add(id)
      if (profile && (existing?.message_count ?? 0) === 0) await deps.conversations.setProfile(id, profile)
      const row = (await deps.conversations.get(id)) ?? { id, profile_slug: profile ?? '', message_count: 0 }
      return { ...row, project_slug: p.project.slug, project_name: p.project.name, project_color: p.project.color, project_root: p.project.root_path }
    },
    async folders(slug) {
      return foldersOf(require(slug))
    },
    async createFolder(slug, name) {
      const p = require(slug)
      const stamp = now()
      const folder: ChatFolder = {
        id: newId(),
        name: folderName(p, name),
        position: p.folders.length,
        conversation_count: 0,
        created_at: stamp,
        updated_at: stamp,
      }
      p.folders.push(folder)
      return { ...folder }
    },
    async updateFolder(slug, folderId, patch) {
      const p = require(slug)
      const f = folderOf(p, folderId)
      if (patch.name !== undefined) f.name = folderName(p, patch.name, folderId)
      if (patch.position !== undefined) f.position = patch.position
      f.updated_at = now()
      return foldersOf(p).find((x) => x.id === folderId) as ChatFolder
    },
    async deleteFolder(slug, folderId) {
      const p = require(slug)
      folderOf(p, folderId)
      p.folders = p.folders.filter((f) => f.id !== folderId)
      for (const [chat, f] of p.placement) if (f === folderId) p.placement.delete(chat)
    },
    async moveConversation(slug, conversationId, folderId) {
      const p = require(slug)
      if (!p.chats.has(conversationId)) throw new ProjectError('conversation_not_in_project')
      if (folderId === null) p.placement.delete(conversationId)
      else {
        folderOf(p, folderId)
        p.placement.set(conversationId, folderId)
      }
    },
  }
}
