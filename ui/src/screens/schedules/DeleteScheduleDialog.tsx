/**
 * Confirmation dialog for deleting an automation: warns that it is irreversible and recaps name,
 * schedule and agent. Used by `SchedulesPanel` and `AutomationsSection`.
 *
 * Ported from AION_Agents chat-ui (`components/schedules/DeleteScheduleDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. The hand-made modal frame became the shared `ModalShell`,
 * the three Italian labels went through i18n and the job type is the desktop `Automation`.
 */
import { AlertTriangle, Bot, Clock, Loader2, Trash2 } from 'lucide-react'

import { ModalShell, secondaryBtn } from '@/components/ui/ModalShell'
import type { Automation } from '@/data/schedules'
import { useT } from '@/i18n/use-t'

import { describeCronHuman } from './schedules-logic'

/**
 * @param job automation about to be deleted
 * @param onConfirm performs the deletion (the caller closes the dialog when it succeeds)
 * @param deleting a deletion is in progress: buttons are disabled and a spinner shows
 */
export function DeleteScheduleDialog({
  job,
  onClose,
  onConfirm,
  deleting = false,
}: {
  job: Automation
  onClose: () => void
  onConfirm: () => Promise<void> | void
  deleting?: boolean
}) {
  const t = useT()
  const scheduleLabel = describeCronHuman(job.cron_expression, t)

  return (
    <ModalShell
      danger
      icon={<Trash2 className="h-5 w-5" aria-hidden />}
      title={t('schedulesPage.delete_dialog_title')}
      subtitle={t('schedulesPage.delete_dialog_subtitle')}
      closeLabel={t('schedulesPage.cancel')}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={deleting} className={secondaryBtn}>
            {t('schedulesPage.cancel')}
          </button>
          <button
            type="button"
            onClick={() => void onConfirm()}
            disabled={deleting}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-destructive px-5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-destructive/90 disabled:opacity-50"
          >
            {deleting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                <span>{t('schedulesPage.deleting')}</span>
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                <span>{t('schedulesPage.delete_dialog_btn')}</span>
              </>
            )}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {/* Irreversibility warning */}
        <div className="space-y-1.5 rounded-2xl border border-destructive/25 bg-destructive/10 p-4 text-xs leading-relaxed text-destructive sm:text-sm dark:text-red-300">
          <div className="flex items-center gap-2 font-bold text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            <span>{t('schedulesPage.delete_dialog_warning')}</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('schedulesPage.delete_dialog_desc')}{' '}
            <strong className="font-mono font-semibold text-foreground">&ldquo;{job.name}&rdquo;</strong>?{' '}
            {t('schedulesPage.delete_dialog_desc_end')}
          </p>
        </div>

        {/* Recap of what is being deleted */}
        <div className="space-y-2.5 rounded-2xl border border-border/80 bg-card/90 p-4 text-xs shadow-xs dark:border-white/10 dark:bg-zinc-900/70">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2 dark:border-white/10">
            <span className="font-medium text-muted-foreground">{t('schedulesPage.delete_field_name')}</span>
            <span className="max-w-xs truncate font-bold text-foreground">{job.name}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
              <Clock className="h-3.5 w-3.5 text-primary opacity-80" aria-hidden />
              <span>{t('schedulesPage.delete_field_schedule')}</span>
            </span>
            <span className="font-semibold text-foreground">{scheduleLabel}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
              <Bot className="h-3.5 w-3.5 text-primary opacity-80" aria-hidden />
              <span>{t('schedulesPage.delete_field_agent')}</span>
            </span>
            <span className="font-semibold text-foreground">{job.profile_slug}</span>
          </div>
        </div>
      </div>
    </ModalShell>
  )
}
