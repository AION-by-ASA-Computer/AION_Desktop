/**
 * Confirmation before deleting an automation, in the style of the agent one. Its past chats stay.
 *
 * Replaces the dialog ported from AION_Agents (`components/schedules/DeleteScheduleDialog.tsx`, see
 * docs/ui-port-manifest.md). Only asks: the caller deletes. Used by `AutomationGrid`.
 */
import { Loader2 } from 'lucide-react'

import type { Automation } from '@/data/schedules'
import { useT } from '@/i18n/use-t'
import '@/components/poster/styles'
import { useModalDialog } from '@/screens/agents/useDialog'

/** @param deleting the deletion is running: buttons are locked and the dialog cannot be dismissed */
export function DeleteScheduleDialog({ job, deleting, onConfirm, onClose }: { job: Automation; deleting: boolean; onConfirm: () => void; onClose: () => void }) {
  const t = useT()
  const ref = useModalDialog(() => {
    if (!deleting) onClose()
  })
  return (
    <dialog ref={ref} className="ag-dlg ag-del ag-scope" aria-labelledby="au-del-title" aria-describedby="au-del-text">
      {/* The padding is on the form: a click on the dialog itself means "outside" and closes it. */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!deleting) onConfirm()
        }}
      >
        <div className="hd">
          <h2 id="au-del-title">{t('desktop.agents.deleteTitle', { name: job.name })}</h2>
          <p id="au-del-text">{t('desktop.schedules.delete_text')}</p>
        </div>
        <div className="row">
          <button type="button" className="ag-btn" onClick={onClose} disabled={deleting}>
            {t('schedulesPage.cancel')}
          </button>
          <button type="submit" className="ag-btn danger" disabled={deleting}>
            {deleting ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('schedulesPage.delete')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
