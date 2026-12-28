/**
 * Settings dialog of a project: name, colour, description, the project folder ("Ricollega" when it was moved
 * or renamed in the Finder) and the danger zone with the deletion.
 *
 * Ported from AION_Agents chat-ui (`components/projects/ProjectSettingsDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: members, roles and "leave project". Desktop
 * additions: the "Cartella" field and a delete confirmation that says the user's files stay on disk
 * (the shell removes only the chats, the index row and `.aion/`). Renaming the project never renames
 * its folder: paths already written in the chats would break. Drawn beside the
 * poster of the project. Used by `ProjectWorkspace` and `ProjectsPage`.
 */
import { useState } from 'react'
import { AlertTriangle, FolderOpen, Trash2 } from 'lucide-react'

import { ColorField } from '@/components/poster/ColorPicker'
import { PosterDialog } from '@/components/poster/PosterDialog'
import { useData } from '@/data/data-context'
import type { Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { colorOf } from '@/screens/agents/agent-look'
import { DeleteProjectDialog } from './DeleteProjectDialog'
import { projectErrorText } from './project-ui'
import { ProjectSheets } from './ProjectSheets'

/**
 * The dialog for `project`. `onSaved` receives the updated project (after a save or a relink);
 * `onDeleted` runs after the deletion (the caller leaves the project page).
 */
export function ProjectSettingsDialog({
  project,
  onClose,
  onSaved,
  onDeleted,
}: {
  project: Project
  onClose: () => void
  onSaved: (project: Project) => void
  onDeleted: () => void
}) {
  const t = useT()
  const { projects } = useData()
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description ?? '')
  const storedColor = colorOf(project.color, project.slug)
  const [shownColor, setColor] = useState(storedColor)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const dirty = name.trim() !== project.name || description.trim() !== (project.description ?? '') || shownColor !== storedColor

  const save = async () => {
    if (!name.trim() || !dirty || busy) return
    setBusy(true)
    setError(null)
    try {
      onSaved(await projects.update(project.slug, { name: name.trim(), description: description.trim(), color: shownColor }))
      onClose()
    } catch (err) {
      setError(projectErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  /** Native folder dialog, then point the project at the chosen folder (its files are left as they are). */
  const relink = async () => {
    setError(null)
    try {
      const picked = await projects.pickFolder()
      if (!picked) return
      setBusy(true)
      onSaved(await projects.relink(project.slug, picked.pickId))
    } catch (err) {
      setError(projectErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  if (deleting) {
    return <DeleteProjectDialog project={project} onClose={() => setDeleting(false)} onDeleted={onDeleted} />
  }

  return (
    <PosterDialog
      label={t('projects_ws.settings')}
      color={shownColor}
      off={project.missing}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void save()}
      poster={
        <>
          <ProjectSheets name={name} />
          <h2>{name.trim() || project.name}</h2>
          {description.trim() ? <p>{description}</p> : null}
        </>
      }
      footer={
        <button type="submit" className="ag-btn pri" disabled={busy || !dirty || !name.trim()}>
          {busy ? t('projects_ws.saving') : t('btn.save')}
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

      {/* Folder of the project: shown, and re-pointable when it was moved or renamed. */}
      <div className="ag-f">
        <b>{t('desktop.projects.folder')}</b>
        {project.missing ? null : <small>{t('desktop.projects.relink_hint')}</small>}
        <div className="po-row">
          <span className="ag-in po-path">{project.root_path}</span>
          <button type="button" className="ag-btn" disabled={busy} onClick={() => void relink()}>
            <FolderOpen aria-hidden />
            {t('desktop.projects.relink')}
          </button>
        </div>
        {project.missing ? (
          <p className="ag-err">
            <AlertTriangle aria-hidden />
            {t('desktop.projects.folder_missing')}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="ag-err">
          <AlertTriangle aria-hidden />
          {error}
        </p>
      ) : null}

      {/* Deletion, confirmed in its own dialog. */}
      <div className="po-del">
        <div>
          <b className="ag-lb">{t('projects_ws.delete')}</b>
          <small className="ag-hint" style={{ margin: 0 }}>
            {t('desktop.projects.delete_hint')}
          </small>
        </div>
        <button type="button" className="ag-btn del-now" onClick={() => setDeleting(true)}>
          <Trash2 aria-hidden />
          {t('schedulesPage.delete')}
        </button>
      </div>
    </PosterDialog>
  )
}
