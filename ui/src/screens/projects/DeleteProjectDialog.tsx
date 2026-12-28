/**
 * Confirmation before deleting a project: the user types its name.
 *
 * Role: says what goes (chats, instructions, extracted text) and what stays (the folder and every file in it), then
 * deletes through the `projects` port. Same look as the agent one.
 * Used by: `ProjectsPage` (poster menu) and `ProjectSettingsDialog`.
 */
import { AlertTriangle, Loader2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'

import { useData } from '@/data/data-context'
import type { Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import '@/components/poster/styles'
import { useModalDialog } from '@/screens/agents/useDialog'
import { projectErrorText } from './project-ui'

/** @param onDeleted runs after the deletion; @param onClose the user gave up */
export function DeleteProjectDialog({ project, onClose, onDeleted }: { project: Project; onClose: () => void; onDeleted: () => void }) {
  const t = useT()
  const { projects } = useData()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useModalDialog(() => {
    if (!busy) onClose()
  })
  const matches = typed.trim() === project.name.trim()

  // A form, so Enter confirms; the guard covers Enter pressed before the name matches or while deleting.
  const submit = async (e: FormEvent) => {
    e.preventDefault()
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
    <dialog ref={ref} className="ag-dlg ag-del ag-scope" aria-labelledby="pj-del-title" aria-describedby="pj-del-text">
      {/* The padding is on the form: a click on the dialog itself means "outside" and closes it. */}
      <form onSubmit={(e) => void submit(e)} autoComplete="off">
        <div className="hd">
          <h2 id="pj-del-title">{t('desktop.agents.deleteTitle', { name: project.name })}</h2>
          <p id="pj-del-text">{t('desktop.projects.delete_body')}</p>
        </div>
        <div>
          <label htmlFor="pj-del-name">{t('projects_ws.delete_confirm', { name: project.name })}</label>
          {/* Read-only (not disabled) while deleting, so a failed attempt leaves the focus in place. */}
          <input id="pj-del-name" className="ag-in" type="text" value={typed} readOnly={busy} onChange={(e) => setTyped(e.target.value)} spellCheck={false} />
        </div>
        {error ? (
          <p role="alert" className="ag-err-banner">
            <AlertTriangle aria-hidden />
            {error}
          </p>
        ) : null}
        <div className="row">
          <button type="button" className="ag-btn" onClick={onClose} disabled={busy}>
            {t('btn.cancel')}
          </button>
          <button type="submit" className="ag-btn danger" disabled={!matches || busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('projects_ws.delete')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
