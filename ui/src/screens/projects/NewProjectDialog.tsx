/**
 * Creation dialog of a project: name, colour, optional description and folder, beside the poster it will have.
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
import { AlertTriangle, FolderOpen, X } from 'lucide-react'

import { ColorField } from '@/components/poster/ColorPicker'
import { PosterDialog } from '@/components/poster/PosterDialog'
import { useData } from '@/data/data-context'
import type { AgentColor } from '@/data/profiles'
import type { FolderPick, Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { colorFor } from '@/screens/agents/agent-look'
import { projectErrorText, slugPreview } from './project-ui'
import { ProjectSheets } from './ProjectSheets'

/** What the form starts with when it comes from an example; an empty one starts blank. */
export interface ProjectSeed {
  name?: string
  description?: string
}

/** Delay before asking the shell for the default folder of the name being typed. */
const PREVIEW_DEBOUNCE_MS = 250

/**
 * The dialog. `onCreated` receives the new project (the caller navigates to its page); the projects
 * port announces the change to the sidebar itself.
 */
export function NewProjectDialog({ seed, onClose, onCreated }: { seed: ProjectSeed; onClose: () => void; onCreated: (project: Project) => void }) {
  const t = useT()
  const { projects } = useData()
  const [name, setName] = useState(seed.name ?? '')
  const [description, setDescription] = useState(seed.description ?? '')
  /** Null until the user picks one: meanwhile the colour follows the name. */
  const [color, setColor] = useState<AgentColor | null>(null)
  const shownColor = color ?? colorFor(slugPreview(name))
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
        color: shownColor,
      })
      onCreated(created)
    } catch (err) {
      setError(projectErrorText(err, t))
      setBusy(false)
    }
  }

  const path = pick?.path ?? defaultPath
  const dirty = name !== (seed.name ?? '') || description !== (seed.description ?? '') || color !== null || pick !== null

  return (
    <PosterDialog
      label={t('projects_ws.new_title')}
      color={shownColor}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
      poster={
        <>
          <ProjectSheets name={name} />
          <h2>{name.trim() || t('projects_ws.new_title')}</h2>
          <p>{description.trim() || t('desktop.projects.new_subtitle')}</p>
        </>
      }
      footer={
        <button type="submit" className="ag-btn pri" disabled={busy || !name.trim()}>
          {busy ? t('projects_ws.creating') : t('projects_ws.create')}
        </button>
      }
    >
      <label className="ag-f">
        <b>{t('projects_ws.field_name')}</b>
        <input autoFocus className="ag-in" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <ColorField value={shownColor} onChange={setColor} />
      <label className="ag-f">
        <b>
          {t('projects_ws.field_description')} <span className="font-normal text-muted-foreground">({t('projects_ws.optional')})</span>
        </b>
        <textarea className="ag-in" rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>

      {/* Folder of the project: the default one under Documents, or one chosen by the user. */}
      <div className="ag-f">
        <b>{t('desktop.projects.folder')}</b>
        <small>{pick ? t('desktop.projects.folder_hint_picked') : t('desktop.projects.folder_hint_default')}</small>
        <div className="po-row">
          <span className="ag-in po-path">{path ?? '…'}</span>
          {pick ? (
            <button type="button" className="ag-btn sq" onClick={() => setPick(null)} title={t('desktop.projects.folder_use_default')} aria-label={t('desktop.projects.folder_use_default')}>
              <X aria-hidden />
            </button>
          ) : null}
          <button type="button" className="ag-btn" onClick={() => void chooseFolder()}>
            <FolderOpen aria-hidden />
            {t('desktop.projects.folder_choose')}
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="ag-err">
          <AlertTriangle aria-hidden />
          {error}
        </p>
      ) : null}
    </PosterDialog>
  )
}
