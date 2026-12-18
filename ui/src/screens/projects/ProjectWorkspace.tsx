/**
 * The page of one project (`/projects/<slug>`): header with the project folder, a starter composer that
 * opens a new chat in the project, the project's chats (with folders) and the side panel with the
 * documents of the folder and the instructions.
 *
 * Ported from AION_Agents chat-ui (`components/projects/ProjectWorkspace.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: members, memory and automations. Desktop
 * additions: the folder path, "Apri cartella" (`projects.reveal`), the "cartella non trovata" banner
 * with "Ricollega", and the side panel rendered inline (an aside column) instead of in the shell dock.
 *
 * Starting a chat: the composer creates the project conversation with a client id
 * (`projects.createConversation`, idempotent), parks the typed text with `setPendingFirstMessage` and
 * navigates to `/c/<id>`; `ChatView` sends the parked text once the chat is ready. Rendered by
 * `screens/Projects.tsx` with `key={slug}`, so no state leaks between projects.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  FolderOpen,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Settings,
} from 'lucide-react'

import { setPendingFirstMessage } from '@/chat/pending-first-message'
import { useData } from '@/data/data-context'
import { ProjectError, PROJECTS_CHANGED_EVENT, type Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { randomUUID } from '@/lib/uuid'
import { Link, useRouter } from '@/router'
import { useShellActions } from '@/shell/shell-context'
import { useProjectChatTree } from '@/shell/use-sidebar-projects'
import { ProjectChatTree } from './ProjectChatTree'
import { ProjectMark } from './ProjectMark'
import { errorBannerCls, iconBtn, projectErrorText, secondaryBtn } from './project-ui'
import { ProjectSettingsDialog } from './ProjectSettingsDialog'
import { ProjectSidePanel } from './ProjectSidePanel'

/** Remembers whether the side panel is open, across projects and restarts. */
const PANEL_OPEN_KEY = 'aion-project-panel-open'

/** Width (Tailwind `lg`) from which the side panel sits beside the page instead of over it. */
const PANEL_INLINE_MIN_WIDTH = 1024

/**
 * Initial state of the side panel: the stored choice, else open only where it fits beside the page
 * (on a narrow window it is a drawer over the content, so it starts closed).
 */
function readPanelOpen(): boolean {
  try {
    const stored = localStorage.getItem(PANEL_OPEN_KEY)
    if (stored !== null) return stored !== '0'
  } catch {
    /* storage unavailable: fall back to the width rule */
  }
  return window.innerWidth >= PANEL_INLINE_MIN_WIDTH
}

/** The workspace of project `slug` (already URL-decoded by the caller). */
export default function ProjectWorkspace({ slug }: { slug: string }) {
  const t = useT()
  const { projects } = useData()
  const router = useRouter()
  const actions = useShellActions()

  const [project, setProject] = useState<Project | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(readPanelOpen)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const tree = useProjectChatTree({ slug, items: actions.threads })
  const composerRef = useRef<HTMLTextAreaElement>(null)

  /** (Re)load the project; a missing slug turns the page into the not-found view. */
  const load = useCallback(async () => {
    try {
      const p = await projects.get(slug)
      setProject(p)
      setNotFound(false)
      setError(null)
    } catch (err) {
      if (err instanceof ProjectError && err.code === 'project_not_found') setNotFound(true)
      else setError(projectErrorText(err, t))
    }
  }, [projects, slug, t])

  // Load on open and whenever a project changes elsewhere (sidebar rename, settings, deletion).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    const onChanged = () => void load()
    window.addEventListener(PROJECTS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, onChanged)
  }, [load])

  const togglePanel = () => {
    setPanelOpen((open) => {
      try {
        localStorage.setItem(PANEL_OPEN_KEY, open ? '0' : '1')
      } catch {
        /* storage unavailable: the choice lasts for this page only */
      }
      return !open
    })
  }

  const reveal = async () => {
    try {
      await projects.reveal(slug)
    } catch (err) {
      setError(projectErrorText(err, t))
    }
  }

  /** "Ricollega" from the missing-folder banner: native folder dialog, then relink. */
  const relink = async () => {
    try {
      const picked = await projects.pickFolder()
      if (picked) setProject(await projects.relink(slug, picked.pickId))
    } catch (err) {
      setError(projectErrorText(err, t))
    }
  }

  if (notFound) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="max-w-md text-sm text-muted-foreground">{t('projects_ws.not_found')}</p>
        <Link href="/projects" className={secondaryBtn}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          {t('projects_ws.back_to_list')}
        </Link>
      </div>
    )
  }

  if (!project) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        {error ? (
          <p className={errorBannerCls}>{error}</p>
        ) : (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t('projects_ws.loading')}
          </>
        )}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1">
      {/* Main column: header, composer, chats. */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
          <Link
            href="/projects"
            className="focus-ring inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            {t('projects_ws.back_to_list')}
          </Link>

          <header className="flex items-start gap-4">
            <ProjectMark name={project.name} size="lg" />
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-2xl font-bold tracking-tight text-foreground">{project.name}</h1>
              <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={project.root_path}>
                {project.root_path}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                className={iconBtn}
                disabled={project.missing}
                onClick={() => void reveal()}
                title={t('desktop.projects.open_folder')}
                aria-label={t('desktop.projects.open_folder')}
              >
                <FolderOpen className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                className={iconBtn}
                onClick={() => setSettingsOpen(true)}
                title={t('projects_ws.settings')}
                aria-label={t('projects_ws.settings')}
              >
                <Settings className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                className={iconBtn}
                onClick={togglePanel}
                aria-pressed={panelOpen}
                title={t('projects_ws.panel_label')}
                aria-label={t('projects_ws.panel_label')}
              >
                {panelOpen ? (
                  <PanelRightClose className="h-4 w-4" aria-hidden />
                ) : (
                  <PanelRightOpen className="h-4 w-4" aria-hidden />
                )}
              </button>
            </div>
          </header>

          {/* The folder was moved, renamed or deleted outside the app: chats cannot work in it. */}
          {project.missing ? (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <p className="min-w-0 flex-1">{t('desktop.projects.folder_missing')}</p>
              <button type="button" className={secondaryBtn} onClick={() => void relink()}>
                {t('desktop.projects.relink')}
              </button>
            </div>
          ) : null}

          {error ? <div className={errorBannerCls}>{error}</div> : null}

          {project.description?.trim() ? (
            <p className="max-w-[72ch] whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
              {project.description}
            </p>
          ) : null}

          <StarterComposer
            ref={composerRef}
            project={project}
            onError={setError}
            onStarted={(id) => router.push(`/c/${id}`)}
          />

          <ProjectChatTree slug={slug} tree={tree} onNewChat={() => composerRef.current?.focus()} />
        </div>
      </div>

      {/* Side panel: documents of the folder and instructions. A column beside the page from lg; below
          (the window can be 900px wide) a drawer over the content, so the main column is not squeezed. */}
      {panelOpen ? (
        <div className="fixed inset-y-0 right-0 z-40 w-[min(360px,90vw)] shadow-2xl lg:static lg:z-auto lg:w-[360px] lg:shrink-0 lg:shadow-none xl:w-[400px]">
          <ProjectSidePanel project={project} onClose={togglePanel} onInstructionsSaved={() => void load()} />
        </div>
      ) : null}

      {settingsOpen ? (
        <ProjectSettingsDialog
          project={project}
          onClose={() => setSettingsOpen(false)}
          onSaved={setProject}
          onDeleted={() => {
            setSettingsOpen(false)
            router.replace('/projects')
          }}
        />
      ) : null}
    </div>
  )
}

/**
 * The composer that starts a chat in the project. Enter sends, Shift+Enter adds a line. Sending creates
 * the conversation in the project first (so its session works in the project folder from the first
 * turn), parks the text for `ChatView` and hands the new id to `onStarted`.
 */
function StarterComposer({
  ref,
  project,
  onError,
  onStarted,
}: {
  ref: Ref<HTMLTextAreaElement>
  project: Project
  onError: (message: string | null) => void
  onStarted: (id: string) => void
}) {
  const t = useT()
  const { projects } = useData()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const canSend = Boolean(text.trim()) && !busy && !project.missing

  const send = async () => {
    if (!canSend) return
    setBusy(true)
    onError(null)
    try {
      const id = randomUUID()
      await projects.createConversation(project.slug, id)
      setPendingFirstMessage(id, text.trim())
      onStarted(id)
    } catch (err) {
      onError(projectErrorText(err, t))
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // IME composition (e.g. Japanese input) uses Enter to confirm a candidate, not to send.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  return (
    <div className="rounded-3xl border border-border/80 bg-card shadow-xs focus-within:border-primary/40 dark:border-white/10">
      <textarea
        ref={ref}
        rows={3}
        value={text}
        disabled={busy || project.missing}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t('projects_ws.composer_placeholder', { name: project.name })}
        aria-label={t('projects_ws.new_chat_in_project')}
        className="block max-h-60 min-h-[84px] w-full resize-y rounded-3xl bg-transparent px-5 pb-2 pt-4 text-sm text-foreground outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
      />
      <div className="flex items-center justify-end gap-2 px-3 pb-3">
        {busy ? <span className="text-xs text-muted-foreground">{t('projects_ws.launching')}</span> : null}
        <button
          type="button"
          disabled={!canSend}
          onClick={() => void send()}
          aria-label={t('projects_ws.new_chat_in_project')}
          className={cn(
            'focus-ring inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition',
            'disabled:cursor-not-allowed disabled:opacity-40',
          )}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ArrowUp className="h-4 w-4" aria-hidden />}
        </button>
      </div>
    </div>
  )
}
