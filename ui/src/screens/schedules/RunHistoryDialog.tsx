/**
 * Latest runs of one automation: outcome, when, what started it, the start of the answer and a link to its chat.
 *
 * Reloads when the shell reports a change (a run started, finished or was skipped), so no polling is needed.
 * Replaces the history inside the cards ported from AION_Agents (`ScheduleJobRuns`). Used by `AutomationGrid`.
 */
import { AlertTriangle, CircleCheck, CircleX, Loader2, SkipForward, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { PosterDialog } from '@/components/poster/PosterDialog'
import { useData } from '@/data/data-context'
import type { Automation, AutomationRun, AutomationRunStatus } from '@/data/schedules'
import { getLocale } from '@/i18n/i18n-store'
import { useT } from '@/i18n/use-t'
import { colorOf } from '@/screens/agents/agent-look'
import { useRouter } from '@/router'
import { ScheduleArt } from './ScheduleArt'
import { describeCronHuman, runStatusKey } from './schedules-logic'

/** Runs listed; the shell keeps 50 per automation. */
const SHOWN = 20

/** Icon and colour class (poster.css) of each outcome. */
const MARK: Record<AutomationRunStatus, { icon: LucideIcon; tone: string }> = {
  running: { icon: Loader2, tone: 'animate-spin' },
  success: { icon: CircleCheck, tone: 'ok' },
  error: { icon: CircleX, tone: 'bad' },
  skipped: { icon: SkipForward, tone: '' },
  needs_confirmation: { icon: AlertTriangle, tone: 'warn' },
}

export function RunHistoryDialog({ job, onClose }: { job: Automation; onClose: () => void }) {
  const t = useT()
  const router = useRouter()
  const { schedules } = useData()
  /** Null until the first load finished. */
  const [runs, setRuns] = useState<AutomationRun[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () =>
      schedules
        .runs(job.id, SHOWN)
        .then((list) => {
          if (!alive) return
          setRuns(list)
          setFailed(false)
        })
        .catch(() => alive && setFailed(true))
    void load()
    const unsubscribe = schedules.subscribe(() => void load())
    return () => {
      alive = false
      unsubscribe()
    }
  }, [schedules, job.id])

  /** What the outcome alone does not say: the error, why it was skipped, or how the answer starts. */
  const detail = (run: AutomationRun): string | null => {
    if (run.error_message) return run.error_message
    if (run.status === 'skipped') return t('schedulesPage.run_skipped_note')
    if (run.status === 'needs_confirmation') return t('schedulesPage.run_needs_confirmation_note')
    return run.assistant_preview
  }

  return (
    <PosterDialog
      label={t('schedulesPage.recent_runs')}
      color={colorOf(job.color, job.name)}
      off={!job.enabled}
      onClose={onClose}
      poster={
        <>
          <ScheduleArt cron={job.cron_expression} />
          <h2>{job.name}</h2>
          <p>{describeCronHuman(job.cron_expression, t)}</p>
        </>
      }
    >
      {failed ? (
        <p role="alert" className="ag-err">
          <AlertTriangle aria-hidden />
          {t('desktop.schedules.runs_error')}
        </p>
      ) : runs === null ? (
        <p className="ag-none">{t('schedulesPage.runs_loading')}</p>
      ) : runs.length === 0 ? (
        <p className="ag-none">{t('schedulesPage.runs_empty')}</p>
      ) : (
        <ul className="po-runs">
          {runs.map((run) => {
            const { icon: Icon, tone } = MARK[run.status]
            const text = detail(run)
            return (
              <li key={run.id}>
                <Icon className={tone} aria-hidden />
                <div>
                  <b>{t(runStatusKey(run.status))}</b>
                  <br />
                  <small>
                    {new Date(run.started_at).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })} · {t(`schedulesPage.run_trigger.${run.trigger}`)}
                  </small>
                  {text ? <p>{text}</p> : null}
                </div>
                {run.conversation_id ? (
                  <button type="button" className="ag-btn" onClick={() => router.push(`/c/${run.conversation_id}`)}>
                    {t('schedulesPage.open_run_chat')}
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </PosterDialog>
  )
}
