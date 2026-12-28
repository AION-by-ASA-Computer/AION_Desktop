/**
 * "Progetti" page (route `/projects`): a grid of posters, one per project, in the style of the Agents page.
 *
 * Role: lists the projects, the most recently used first (double width), and runs their actions: open, start a chat in the
 * project, settings, open the folder, delete. A project whose folder is gone (moved or renamed in the file manager) says
 * so and offers no chat: its page explains and relinks it. With no project the page shows ready examples.
 * Ported from AION_Agents (`components/projects/ProjectsPanel.tsx`, see docs/ui-port-manifest.md) and then redrawn.
 *
 * Data: `projects.list()` on mount and on every `PROJECTS_CHANGED_EVENT` (a project created, renamed or deleted anywhere).
 * Side effects: `projects.createConversation` + navigation to `/c/<id>` for a new chat, `projects.reveal`.
 * Rendered by `screens/Projects.tsx`.
 */
import { AlertTriangle, Clock, Ellipsis, FileText, FolderOpen, Loader2, MessageSquare, Plus, Search, Settings, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'

import { tileSpan } from '@/components/poster/grid-fill'
import { anchorOf, type MenuAnchor } from '@/components/poster/menu-anchor'
import { PosterMenu } from '@/components/poster/PosterMenu'
import { useToast } from '@/components/poster/useToast'
import '@/components/poster/styles'
import { useData } from '@/data/data-context'
import { PROJECTS_CHANGED_EVENT, type Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { randomUUID } from '@/lib/uuid'
import { Link, useRouter } from '@/router'
import { colorFor, colorOf, colorStyle } from '@/screens/agents/agent-look'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { NewProjectDialog, type ProjectSeed } from './NewProjectDialog'
import { countText, formatRelative, projectErrorText, slugPreview } from './project-ui'
import { ProjectSettingsDialog } from './ProjectSettingsDialog'
import { ProjectSheets } from './ProjectSheets'

/** The search box appears once the list is long enough to need it. */
const SEARCH_FROM = 7

/** First-run examples: texts in `desktop.projects.examples.<id>`. */
const EXAMPLES = ['report', 'tender', 'research', 'manual']

/** Sort key: most recent activity first (latest chat, else the project's own update). */
const activityKey = (p: Project): string => p.last_activity_at || p.updated_at || p.created_at || ''

const hrefOf = (p: Project) => `/projects/${encodeURIComponent(p.slug)}`

/**
 * One project. A click anywhere that is not another button opens it: the hit area of "Open" covers the poster (`.hit`).
 * @param wide double width (the latest project); @param index place in the grid, for the staggered entrance
 */
function ProjectPoster({ project, wide, index, busy, onChat, onMenu }: { project: Project; wide: boolean; index: number; busy: boolean; onChat: () => void; onMenu: (trigger: HTMLElement) => void }) {
  const t = useT()
  // Without a description, the start of the instructions says what the project is about.
  const summary = project.description?.trim() || project.soul_excerpt?.trim()
  const active = formatRelative(activityKey(project))
  return (
    <li className={`ag-ps${wide ? ' w' : ''}${project.missing ? ' po-off' : ''}`} style={{ ...colorStyle(colorOf(project.color, project.slug)), '--i': index } as CSSProperties}>
      <ProjectSheets name={project.name} />
      {project.missing ? (
        <span className="po-st">
          <AlertTriangle aria-hidden />
          {t('desktop.projects.folder_missing_short')}
        </span>
      ) : null}
      <h2>{project.name}</h2>
      {summary ? <p>{summary}</p> : null}
      <div className="po-meta">
        <span>
          <MessageSquare aria-hidden />
          {countText(t, 'chats', project.chats_count)}
        </span>
        <span>
          <FileText aria-hidden />
          {countText(t, 'files', project.documents_count)}
        </span>
        {active ? (
          <span title={t('projects_ws.card_active', { when: active })}>
            <Clock aria-hidden />
            {active}
          </span>
        ) : null}
      </div>
      <div className="ac">
        {project.missing ? null : (
          <button type="button" className="ag-btn go" onClick={onChat} disabled={busy}>
            {t('desktop.projects.new_chat')}
          </button>
        )}
        <Link href={hrefOf(project)} className="ag-btn hit">
          {t('desktop.projects.open')}
        </Link>
        <button
          type="button"
          className="ag-btn sq"
          aria-haspopup="menu"
          aria-label={t('desktop.agents.moreFor', { name: project.name })}
          title={t('desktop.agents.more')}
          onClick={(e) => onMenu(e.currentTarget)}
        >
          <Ellipsis aria-hidden />
        </button>
      </div>
    </li>
  )
}

/** First run: the invitation to create a project beside four examples, which open the dialog already filled. */
function FirstRun({ onCreate }: { onCreate: (seed: ProjectSeed) => void }) {
  const t = useT()
  return (
    <div className="po-first">
      <button type="button" className="ag-nw" onClick={() => onCreate({})}>
        <Plus aria-hidden />
        <b>{t('desktop.projects.first_title')}</b>
        <p>{t('desktop.projects.first_text')}</p>
      </button>
      <ul className="po-exs">
        {EXAMPLES.map((id, i) => {
          const name = t(`desktop.projects.examples.${id}.name`)
          const description = t(`desktop.projects.examples.${id}.desc`)
          return (
            <li key={id} style={{ '--i': i + 1 } as CSSProperties}>
              <button type="button" className="ag-ps po-ex" style={colorStyle(colorFor(slugPreview(name)))} onClick={() => onCreate({ name, description })}>
                <ProjectSheets name={name} />
                <b className="t">{name}</b>
                <span className="d">{description}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The page. */
export default function ProjectsPage() {
  const t = useT()
  const router = useRouter()
  const { projects: port } = useData()
  const { text: toast, say } = useToast()
  /** Null until the first load finished. */
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<(MenuAnchor & { project: Project }) | null>(null)
  /** Seed of the open creation dialog (empty for a blank one); null when closed. */
  const [creating, setCreating] = useState<ProjectSeed | null>(null)
  const [settings, setSettings] = useState<Project | null>(null)
  const [deleting, setDeleting] = useState<Project | null>(null)

  const load = useCallback(async () => {
    try {
      setProjects(await port.list())
      setError(null)
    } catch (err) {
      setProjects((prev) => prev ?? [])
      setError(projectErrorText(err, t))
    }
  }, [port, t])

  // Load on mount and whenever a project changes anywhere in the app (sidebar, project page).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
    void load()
    const onChanged = () => void load()
    window.addEventListener(PROJECTS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, onChanged)
  }, [load])

  const q = query.trim().toLowerCase()
  const visible = useMemo(
    () =>
      [...(projects ?? [])]
        .filter((p) => !q || [p.name, p.description, p.soul_excerpt].some((text) => (text ?? '').toLowerCase().includes(q)))
        .sort((a, b) => activityKey(b).localeCompare(activityKey(a))),
    [projects, q],
  )

  /** Opens a new chat of `project`: its row is created first, so the chat already belongs to the project when it opens. */
  const startChat = async (project: Project) => {
    setError(null)
    setBusy(true)
    const id = randomUUID()
    try {
      await port.createConversation(project.slug, id)
      router.push(`/c/${id}`)
    } catch (err) {
      setError(projectErrorText(err, t))
      setBusy(false)
    }
  }

  const items = (project: Project) => [
    { icon: Settings, label: t('projects_ws.settings'), onSelect: () => setSettings(project) },
    // A folder that is gone cannot be opened.
    ...(project.missing
      ? []
      : [{ icon: FolderOpen, label: t('desktop.projects.open_folder'), onSelect: () => void port.reveal(project.slug).catch((err: unknown) => setError(projectErrorText(err, t))) }]),
    { icon: Trash2, label: t('projects_ws.delete'), danger: true, onSelect: () => setDeleting(project) },
  ]

  const count = projects?.length ?? 0

  return (
    <div className="ag-page ag-scope">
      <div className="ag-wr">
        <div className="ag-h">
          <div>
            <h1>{t('projects_ws.title')}</h1>
            <p>{t('desktop.projects.subtitle')}</p>
          </div>
          {count > 0 ? (
            <button type="button" className="ag-btn pri" onClick={() => setCreating({})}>
              <Plus aria-hidden />
              {t('projects_ws.new')}
            </button>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="ag-err-banner">
            <AlertTriangle aria-hidden />
            {error}
          </p>
        ) : null}

        {projects === null ? (
          <p className="ag-none">
            <Loader2 className="mx-auto mb-2 animate-spin" size={16} aria-hidden />
            {t('projects_ws.loading')}
          </p>
        ) : null}

        {projects !== null && count === 0 && !error ? <FirstRun onCreate={setCreating} /> : null}

        {count >= SEARCH_FROM ? (
          <div className="po-bar">
            <label className="ag-find" style={{ marginLeft: 0 }}>
              <Search aria-hidden />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('projects_ws.search_projects')} aria-label={t('projects_ws.search_projects')} />
            </label>
          </div>
        ) : null}

        {q && visible.length === 0 ? <p className="ag-none">{t('projects_ws.search_projects_empty', { q: query.trim() })}</p> : null}
        {visible.length > 0 ? (
          <ul className="ag-gr po-gr">
            {visible.map((p, i) => (
              <ProjectPoster
                key={p.slug}
                project={p}
                index={i}
                // The latest project is wider, unless a search is narrowing the list.
                wide={i === 0 && !q}
                busy={busy}
                onChat={() => void startChat(p)}
                // Pressing the button of the menu that is already open closes it.
                onMenu={(trigger) => setMenu(menu?.trigger === trigger ? null : { project: p, ...anchorOf(trigger) })}
              />
            ))}
            {q ? null : (
              <li className="po-new" style={tileSpan(visible.length)}>
                <button type="button" className="ag-nw" onClick={() => setCreating({})}>
                  <Plus aria-hidden />
                  <b>{t('projects_ws.new')}</b>
                  <p>{t('desktop.projects.new_tile')}</p>
                </button>
              </li>
            )}
          </ul>
        ) : null}
      </div>

      {menu ? <PosterMenu anchor={menu} items={items(menu.project)} onClose={() => setMenu(null)} /> : null}
      {toast ? (
        <p role="status" className="ag-toast">
          {toast}
        </p>
      ) : null}
      {creating ? <NewProjectDialog seed={creating} onClose={() => setCreating(null)} onCreated={(p) => router.push(hrefOf(p))} /> : null}
      {/* A relink keeps the settings open, on the updated project; the list reloads by itself on the port's event. */}
      {settings ? (
        <ProjectSettingsDialog
          project={settings}
          onClose={() => setSettings(null)}
          onSaved={setSettings}
          onDeleted={() => {
            say(t('desktop.projects.deleted', { name: settings.name }))
            setSettings(null)
          }}
        />
      ) : null}
      {deleting ? (
        <DeleteProjectDialog
          project={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            say(t('desktop.projects.deleted', { name: deleting.name }))
            setDeleting(null)
          }}
        />
      ) : null}
    </div>
  )
}
