/**
 * Creation dialog of a project: name, optional description and the folder of the project.
 *
 * Ported from AION_Agents chat-ui (`components/projects/ProjectsPanel.tsx`, `NewProjectDialog`,
 * commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md. Desktop addition: the "Cartella" field.
 * By default the project gets a new folder under `~/Documents/AION/` (its path is previewed from the
 * name through `projects.defaultLocation`); "Scegli…" opens the native folder dialog instead, and the
 * chosen folder (empty or not) becomes the project folder with its files left where they are. The
 * dialog never sends a path: only the opaque `pickId` of the native pick (see `FolderPick`).
 * Used by `ProjectsPage`.
 */
import { useEffect, useState } from 'react'
import { FolderOpen, FolderPlus, X } from 'lucide-react'

import { ModalShell } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { FolderPick, Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { fieldCls, primaryBtn, projectErrorText, secondaryBtn } from './project-ui'

/** Delay before asking the shell for the default folder of the name being typed. */
const PREVIEW_DEBOUNCE_MS = 250

/**
 * The dialog. `onCreated` receives the new project (the caller navigates to its page); the projects
 * port announces the change to the sidebar itself.
 */
export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (project: Project) => void }) {
  const t = useT()
  const { projects } = useData()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [pick, setPick] = useState<FolderPick | null>(null)
  const [defaultPath, setDefaultPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Preview where the default folder would be, following the name (debounced: one call per pause).
  useEffect(() => {
    if (pick) return
    let alive = true
    const timer = window.setTimeout(() => {
      projects
        .defaultLocation(name.trim() || t('projects_ws.new_title'))
        .then((path) => alive && setDefaultPath(path))
        .catch(() => alive && setDefaultPath(null))
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [name, pick, projects, t])

  /** Native folder dialog; a cancel keeps the current choice. */
  const chooseFolder = async () => {
    setError(null)
    try {
      const picked = await projects.pickFolder()
      if (picked) setPick(picked)
    } catch (err) {
      setError(projectErrorText(err, t))
    }
  }

  const submit = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const created = await projects.create({
        name: name.trim(),
        description: description.trim() || undefined,
        pickId: pick?.pickId,
      })
      onCreated(created)
    } catch (err) {
      setError(projectErrorText(err, t))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      icon={<FolderPlus className="h-5 w-5" aria-hidden />}
      title={t('projects_ws.new_title')}
      subtitle={t('desktop.projects.new_subtitle')}
      closeLabel={t('btn.cancel')}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryBtn}>
            {t('btn.cancel')}
          </button>
          <button type="button" disabled={busy || !name.trim()} onClick={() => void submit()} className={primaryBtn}>
            {busy ? t('projects_ws.creating') : t('projects_ws.create')}
          </button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{t('projects_ws.field_name')}</span>
          <input autoFocus maxLength={256} value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">
            {t('projects_ws.field_description')}{' '}
            <span className="font-normal text-muted-foreground">· {t('projects_ws.optional')}</span>
          </span>
          <textarea
            rows={3}
            maxLength={4000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={`${fieldCls} resize-none`}
          />
        </label>

        {/* Folder of the project: the default one under Documents, or one chosen by the user. */}
        <div className="space-y-1.5">
          <span className="text-sm font-medium">{t('desktop.projects.folder')}</span>
          <div className="flex items-center gap-2">
            <p
              className="min-w-0 flex-1 truncate rounded-xl border border-border/80 bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground dark:border-white/15"
              title={pick?.path ?? defaultPath ?? undefined}
            >
              {pick?.path ?? defaultPath ?? '…'}
            </p>
            {pick ? (
              <button
                type="button"
                className={secondaryBtn}
                onClick={() => setPick(null)}
                title={t('desktop.projects.folder_use_default')}
                aria-label={t('desktop.projects.folder_use_default')}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
            <button type="button" className={secondaryBtn} onClick={() => void chooseFolder()}>
              <FolderOpen className="h-3.5 w-3.5" aria-hidden />
              {t('desktop.projects.folder_choose')}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {pick ? t('desktop.projects.folder_hint_picked') : t('desktop.projects.folder_hint_default')}
          </p>
        </div>

        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </form>
    </ModalShell>
  )
}
