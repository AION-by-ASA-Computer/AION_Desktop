/**
 * Confirmation before deleting an agent. Explains the side effect: its chats switch to the built-in agent.
 *
 * Ported from AION_Agents chat-ui (`components/my-profiles/DeleteMyProfileDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/architettura.md, "Profili (agenti)". The text does not mention automations, which do not exist here.
 * Used by: `AgentsPage`, which owns the actual deletion.
 */
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'

import { ModalShell, secondaryBtn } from '@/components/ui/ModalShell'
import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'

export function DeleteAgentDialog({
  agent,
  deleting,
  error,
  onConfirm,
  onClose,
}: {
  agent: AgentProfile
  /** The deletion is running: the buttons are disabled and the dialog cannot be closed. */
  deleting: boolean
  /** Error of the last attempt, shown here because the page behind is covered. */
  error: string | null
  onConfirm: () => void
  onClose: () => void
}) {
  const t = useT()
  return (
    <ModalShell
      danger
      icon={<Trash2 className="h-5 w-5" aria-hidden />}
      title={t('myProfilesPage.delete_title')}
      subtitle={agent.name}
      closeLabel={t('myProfilesPage.cancel')}
      onClose={() => !deleting && onClose()}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={deleting} className={secondaryBtn}>
            {t('myProfilesPage.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-destructive px-5 py-2 text-xs font-semibold text-destructive-foreground shadow-sm transition hover:bg-destructive/90 disabled:opacity-50"
          >
            {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Trash2 className="h-3.5 w-3.5" aria-hidden />}
            {t('myProfilesPage.delete_confirm')}
          </button>
        </>
      }
    >
      <div className="space-y-1.5 rounded-2xl border border-destructive/25 bg-destructive/10 p-4 text-xs leading-relaxed">
        <p className="flex items-center gap-2 font-bold text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          {t('myProfilesPage.delete_warning')}
        </p>
        <p className="text-muted-foreground">{t('desktop.agents.deleteDescription', { name: agent.name })}</p>
      </div>
      {error ? (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </ModalShell>
  )
}
