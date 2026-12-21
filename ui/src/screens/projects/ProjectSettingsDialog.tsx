/**
 * Settings dialog of a project: name, description, the project folder ("Ricollega" when it was moved
 * or renamed in the Finder) and the danger zone with the deletion.
 *
 * Ported from AION_Agents chat-ui (`components/projects/ProjectSettingsDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: members, roles and "leave project". Desktop
 * additions: the "Cartella" field and a delete confirmation that says the user's files stay on disk
 * (the shell removes only the chats, the index row and `.aion/`). Renaming the project never renames
 * its folder: paths already written in the chats would break. Used by `ProjectWorkspace`.
 */
import { useState } from 'react'
import { AlertTriangle, FolderOpen, Settings, Trash2 } from 'lucide-react'

import { ModalShell } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { dangerBtn, dangerFilledBtn, fieldCls, primaryBtn, projectErrorText, secondaryBtn } from './project-ui'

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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const dirty = name.trim() !== project.name || description.trim() !== (project.description ?? '')

  const save = async () => {
    if (!name.trim() || !dirty || busy) return
    setBusy(true)
    setError(null)
    try {
      onSaved(await projects.update(project.slug, { name: name.trim(), description: description.trim() }))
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
    return (
      <DeleteProjectDialog project={project} onCancel={() => setDeleting(false)} onDeleted={onDeleted} />
    )
  }

  return (
    <ModalShell
      icon={<Settings className="h-5 w-5" aria-hidden />}
      title={t('projects_ws.settings')}
      subtitle={project.name}
      closeLabel={t('projects_ws.close')}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryBtn}>
            {t('btn.cancel')}
          </button>
          <button type="button" disabled={busy || !dirty || !name.trim()} onClick={() => void save()} className={primaryBtn}>
            {busy ? t('projects_ws.saving') : t('btn.save')}
          </button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{t('projects_ws.field_name')}</span>
          <input maxLength={256} value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} />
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

        {/* Folder of the project: shown, and re-pointable when it was moved or renamed. */}
        <div className="space-y-1.5">
          <span className="text-sm font-medium">{t('desktop.projects.folder')}</span>
          <div className="flex items-center gap-2">
            <p
              className="min-w-0 flex-1 truncate rounded-xl border border-border/80 bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground dark:border-white/15"
              title={project.root_path}
            >
              {project.root_path}
            </p>
            <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void relink()}>
              <FolderOpen className="h-3.5 w-3.5" aria-hidden />
              {t('desktop.projects.relink')}
            </button>
          </div>
          {project.missing ? (
            <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {t('desktop.projects.folder_missing')}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{t('desktop.projects.relink_hint')}</p>
          )}
        </div>

        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </form>

      {/* Danger zone: deletion, confirmed in its own dialog. */}
      <section className="mt-6 space-y-2 rounded-2xl border border-destructive/30 p-4">
        <h3 className="text-sm font-semibold text-destructive">{t('projects_ws.danger_zone')}</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('desktop.projects.delete_hint')}</p>
        <button type="button" className={dangerBtn} onClick={() => setDeleting(true)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          {t('projects_ws.delete')}
        </button>
      </section>
    </ModalShell>
  )
}

/**
 * Deletion confirmation: the user types the project name. The body states what goes (chats,
 * instructions, extracted text) and what stays (the folder and every file in it).
 */
function DeleteProjectDialog({
  project,
  onCancel,
  onDeleted,
}: {
  project: Project
  onCancel: () => void
  onDeleted: () => void
}) {
  const t = useT()
  const { projects } = useData()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const matches = typed.trim() === project.name.trim()

  const confirm = async () => {
    if (!matches || busy) return
    setBusy(true)
    setError(null)
    try {
      await projects.delete(project.slug)
      onDeleted()
    } catch (err) {
      setError(projectErrorText(err, t))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      danger
      icon={<Trash2 className="h-5 w-5" aria-hidden />}
      title={t('projects_ws.delete_title')}
      subtitle={project.name}
      closeLabel={t('btn.cancel')}
      onClose={onCancel}
      footer={
        <>
          <button type="button" onClick={onCancel} className={secondaryBtn}>
            {t('btn.cancel')}
          </button>
          <button type="button" disabled={!matches || busy} onClick={() => void confirm()} className={dangerFilledBtn}>
            {busy ? t('projects_ws.deleting') : t('projects_ws.delete')}
          </button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void confirm()
        }}
      >
        <p className="text-sm leading-relaxed text-foreground">{t('desktop.projects.delete_body')}</p>
        <p className="truncate rounded-xl bg-muted/50 px-3 py-2 font-mono text-xs text-muted-foreground" title={project.root_path}>
          {project.root_path}
        </p>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{t('projects_ws.delete_confirm', { name: project.name })}</span>
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} className={fieldCls} />
        </label>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </form>
    </ModalShell>
  )
}
