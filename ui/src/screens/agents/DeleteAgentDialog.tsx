/**
 * Confirmation before deleting an agent. Explains the side effect: its chats stay and pass to the built-in agent.
 *
 * Role: small modal in the style of the Agents page. Deleting cannot be undone, so the user must first type the
 * agent's name by hand: the delete button stays disabled until it matches, and the field refuses pasted or dropped
 * text (the name shown here cannot be selected either). Only the page owns the actual deletion; this dialog shows
 * the question, the progress and the error of the last attempt (the page behind is covered).
 * Used by: `AgentsPage`.
 */
import { AlertTriangle, Loader2 } from 'lucide-react'
import { useState, type FormEvent, type SyntheticEvent } from 'react'

import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { nameMatches } from './agent-form'
import './agents.css'
import { useModalDialog } from './useDialog'

export function DeleteAgentDialog({
  agent,
  deleting,
  error,
  onConfirm,
  onClose,
}: {
  agent: AgentProfile
  /** The deletion is running: the controls are locked and the dialog cannot be dismissed. */
  deleting: boolean
  /** Error of the last attempt. */
  error: string | null
  /** Called only once the typed name matches the agent's. */
  onConfirm: () => void
  onClose: () => void
}) {
  const t = useT()
  const ref = useModalDialog(() => {
    if (!deleting) onClose()
  })
  const [typed, setTyped] = useState('')
  /** The last thing the user tried was pasting or dropping: the hint says why nothing happened. */
  const [pasteRefused, setPasteRefused] = useState(false)
  const confirmed = nameMatches(typed, agent.name)

  /** Typing the name is the point of the check, so text coming from the clipboard or a drag is refused. */
  const refuse = (e: SyntheticEvent) => {
    e.preventDefault()
    setPasteRefused(true)
  }

  // A form, so Enter confirms; the guard covers Enter pressed before the name matches or while deleting.
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (confirmed && !deleting) onConfirm()
  }

  return (
    <dialog ref={ref} className="ag-dlg ag-del ag-scope" aria-labelledby="ag-del-title" aria-describedby="ag-del-text">
      {/* The padding is on the form, not on the dialog: a click on the dialog itself means "outside" and closes it. */}
      <form onSubmit={submit} autoComplete="off">
        <div className="hd">
          <h2 id="ag-del-title">{t('desktop.agents.deleteTitle', { name: agent.name })}</h2>
          <p id="ag-del-text">{t('desktop.agents.deleteText')}</p>
        </div>
        <div>
          <label htmlFor="ag-del-name">
            {t('desktop.agents.deleteTypeName')} <b>{agent.name}</b>
          </label>
          {/* First focusable element, so the dialog opens with the caret here. Read-only (not disabled) while
              deleting, so a failed attempt leaves the focus in place. */}
          <input
            id="ag-del-name"
            className="ag-in"
            type="text"
            value={typed}
            readOnly={deleting}
            onChange={(e) => {
              setTyped(e.target.value)
              setPasteRefused(false)
            }}
            onPaste={refuse}
            onDrop={refuse}
            aria-describedby="ag-del-hint"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <p id="ag-del-hint" className={`hint${pasteRefused ? ' bad' : ''}`} aria-live="polite">
            {pasteRefused ? t('desktop.agents.deleteNoPaste') : t('desktop.agents.deleteTypeHint')}
          </p>
        </div>
        {error ? (
          <p role="alert" className="ag-err-banner">
            <AlertTriangle aria-hidden />
            {error}
          </p>
        ) : null}
        <div className="row">
          <button type="button" className="ag-btn" onClick={onClose} disabled={deleting}>
            {t('desktop.agents.cancel')}
          </button>
          <button type="submit" className="ag-btn danger" disabled={!confirmed || deleting}>
            {deleting ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('desktop.agents.deleteConfirm')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
