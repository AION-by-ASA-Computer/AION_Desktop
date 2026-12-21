/**
 * "Progetti" page (route `/projects`): the user's projects as cards, plus the creation dialog.
 *
 * Ported from AION_Agents chat-ui (`components/projects/ProjectsPanel.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: the "shared with you" group, owners and member
 * avatars (one local user), the feature gate and the `setHeader` section header (the desktop pages
 * carry their own title, like Agents). Desktop additions: every card shows the project folder and
 * warns when that folder is gone (moved or renamed in the file manager), and the creation dialog
 * chooses the folder (`NewProjectDialog`).
 *
 * Data: `projects.list()` on mount and on every `PROJECTS_CHANGED_EVENT` (a project created, renamed
 * or deleted elsewhere). A card opens the project page `/projects/<slug>`.
 * Rendered by `screens/Projects.tsx`.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowUpRight, FileText, FolderKanban, MessageSquare, Plus, ScrollText, Search } from 'lucide-react'

import { useData } from '@/data/data-context'
import { PROJECTS_CHANGED_EVENT, type Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { Link, useRouter } from '@/router'
import { NewProjectDialog } from './NewProjectDialog'
import { ProjectMark } from './ProjectMark'
import { errorBannerCls, formatRelative, primaryBtn, projectErrorText } from './project-ui'

/** The search box appears once the list is long enough to need it. */
const SEARCH_FROM = 7

/** Sort key: most recent activity first (latest chat, else the project's own update). */
function activityKey(p: Project): string {
  return p.last_activity_at || p.updated_at || p.created_at || ''
}

/** One figure of a card ("3" under "Chat"): fixed labels, so no plural forms are needed. */
function Stat({ icon, value, label }: { icon: ReactNode; value: number; label: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {icon}
        <span className="truncate text-[11px]">{label}</span>
      </div>
      <p className="mt-0.5 text-lg font-semibold leading-none tabular-nums text-foreground">{value}</p>
    </div>
  )
}

/**
 * One project card. Header: monogram, name and folder path (or the "folder not found" warning).
 * Body: what the project is about (description, else the start of its instructions). Figures: chats
 * and files. Footer: last activity. `featured` (latest project, wide screens): two columns wide.
 */
function ProjectCard({ project, featured = false }: { project: Project; featured?: boolean }) {
  const t = useT()
  const active = formatRelative(project.last_activity_at || project.updated_at || project.created_at)
  const summary = project.description?.trim() || project.soul_excerpt?.trim() || ''
  const fromSoul = !project.description?.trim() && Boolean(project.soul_excerpt?.trim())

  return (
    <Link
      href={`/projects/${encodeURIComponent(project.slug)}`}
      className={cn(
        'focus-ring group flex h-full flex-col overflow-hidden rounded-3xl border border-border/80 bg-card shadow-xs transition-[border-color,box-shadow] duration-200 hover:border-primary/30 hover:shadow-[0_10px_30px_-12px_rgb(0_0_0/0.22)] dark:border-white/10 dark:hover:border-primary/40',
        featured && 'lg:col-span-2',
      )}
    >
      <div className="flex items-start gap-3.5 border-b border-border/60 bg-gradient-to-b from-primary/[0.07] to-primary/[0.01] px-5 pb-4 pt-5 dark:border-white/10">
        <ProjectMark name={project.name} size={featured ? 'lg' : 'md'} />
        <div className="min-w-0 flex-1 pt-0.5">
          <h3 className={cn('truncate font-semibold tracking-tight text-foreground', featured ? 'text-lg' : 'text-[15px]')}>
            {project.name}
          </h3>
          {project.missing ? (
            <p className="mt-0.5 flex items-center gap-1 truncate text-xs font-medium text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
              {t('desktop.projects.folder_missing_short')}
            </p>
          ) : (
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={project.root_path}>
              {project.root_path}
            </p>
          )}
        </div>
        <ArrowUpRight
          className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/50 transition-[transform,color] duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary"
          aria-hidden
        />
      </div>

      <div className="flex flex-1 flex-col px-5 pb-5 pt-4">
        {summary ? (
          <p className={cn('text-[13px] leading-relaxed text-foreground/80', featured ? 'line-clamp-4 max-w-[68ch]' : 'line-clamp-3')}>
            {fromSoul ? (
              <ScrollText
                className="mr-1.5 inline h-3.5 w-3.5 -translate-y-px text-muted-foreground"
                aria-label={t('projects_ws.card_from_instructions')}
              />
            ) : null}
            {summary}
          </p>
        ) : (
          <p className="text-[13px] leading-relaxed text-muted-foreground">{t('projects_ws.card_no_summary_owner')}</p>
        )}

        <div className="mt-auto pt-5">
          <div className="grid grid-cols-2 gap-3 border-t border-border/60 pt-4 dark:border-white/10">
            <Stat
              icon={<MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              value={project.chats_count ?? 0}
              label={t('desktop.projects.card_chats')}
            />
            <Stat
              icon={<FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              value={project.documents_count ?? 0}
              label={t('desktop.projects.card_files')}
            />
          </div>
          {active ? (
            <p className="mt-4 text-right text-[11px] text-muted-foreground">{t('projects_ws.card_active', { when: active })}</p>
          ) : null}
        </div>
      </div>
    </Link>
  )
}

/** Search (long lists only) and the cards, sorted by activity. */
function ProjectGrid({ projects, query, onQueryChange }: { projects: Project[]; query: string; onQueryChange: (q: string) => void }) {
  const t = useT()
  const q = query.trim().toLowerCase()
  const visible = useMemo(
    () =>
      [...projects]
        .filter(
          (p) =>
            !q ||
            p.name.toLowerCase().includes(q) ||
            (p.description ?? '').toLowerCase().includes(q) ||
            (p.soul_excerpt ?? '').toLowerCase().includes(q),
        )
        .sort((a, b) => activityKey(b).localeCompare(activityKey(a))),
    [projects, q],
  )

  return (
    <div className="space-y-6">
      {projects.length >= SEARCH_FROM ? (
        <label className="flex max-w-md items-center gap-2 rounded-xl border border-border/80 bg-background px-3 py-2 transition focus-within:border-zinc-400 focus-within:ring-2 focus-within:ring-zinc-400/20 dark:border-white/10 dark:bg-zinc-900/60">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={t('projects_ws.search_projects')}
            aria-label={t('projects_ws.search_projects')}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/80"
          />
        </label>
      ) : null}
      {q && visible.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">{t('projects_ws.search_projects_empty', { q: query.trim() })}</p>
      ) : (
        <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visible.map((p, i) => (
            // The latest project is wider, unless a search is narrowing the list.
            <ProjectCard key={p.slug} project={p} featured={i === 0 && visible.length > 1 && !q} />
          ))}
        </div>
      )}
    </div>
  )
}

/** The page: title and "Nuovo progetto", then the cards or the empty state. */
export default function ProjectsPage() {
  const t = useT()
  const router = useRouter()
  const { projects: port } = useData()
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')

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

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('projects_ws.title')}</h1>
            <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">{t('desktop.projects.subtitle')}</p>
          </div>
          {projects && projects.length > 0 ? (
            <button type="button" onClick={() => setCreating(true)} className={primaryBtn}>
              <Plus className="h-4 w-4" aria-hidden />
              {t('projects_ws.new')}
            </button>
          ) : null}
        </div>

        {error ? <div className={errorBannerCls}>{error}</div> : null}

        {projects === null ? (
          <p className="text-sm text-muted-foreground">{t('projects_ws.loading')}</p>
        ) : projects.length === 0 && !error ? (
          <div className="flex flex-col items-center rounded-3xl border border-dashed border-border px-6 py-16 text-center dark:border-white/15">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary">
              <FolderKanban className="h-5 w-5" aria-hidden />
            </div>
            <h2 className="text-base font-semibold">{t('projects_ws.empty_title')}</h2>
            <p className="mt-1.5 max-w-[52ch] text-sm text-muted-foreground">{t('desktop.projects.empty_body')}</p>
            <button type="button" onClick={() => setCreating(true)} className={`${primaryBtn} mt-6`}>
              <Plus className="h-4 w-4" aria-hidden />
              {t('projects_ws.new')}
            </button>
          </div>
        ) : (
          <ProjectGrid projects={projects} query={query} onQueryChange={setQuery} />
        )}
      </div>
      {creating ? (
        <NewProjectDialog
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false)
            router.push(`/projects/${encodeURIComponent(p.slug)}`)
          }}
        />
      ) : null}
    </div>
  )
}
