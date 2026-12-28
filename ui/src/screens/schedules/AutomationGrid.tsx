/**
 * Grid of automation posters with everything their actions open: menu, editor, run history, delete confirmation, toast.
 *
 * Role: the automations page and the project panel show the same posters with the same actions, so they live here once;
 * the callers decide which automations to list and own the data (`useAutomations`).
 * Side effects: run, pause, resume and delete through `api`; "open chat" navigates to `/c/<id>`.
 * Used by: `SchedulesPanel`, `AutomationsSection`.
 */
import { History, MessageSquare, Pause, Play, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { tileSpan } from '@/components/poster/grid-fill'
import { anchorOf, type MenuAnchor } from '@/components/poster/menu-anchor'
import { PosterMenu } from '@/components/poster/PosterMenu'
import { useToast } from '@/components/poster/useToast'
import '@/components/poster/styles'
import type { Automation } from '@/data/schedules'
import { useT } from '@/i18n/use-t'
import { useRouter } from '@/router'
import { AutomationPoster } from './AutomationPoster'
import { DeleteScheduleDialog } from './DeleteScheduleDialog'
import { RunHistoryDialog } from './RunHistoryDialog'
import { ScheduleJobDialog } from './ScheduleJobDialog'
import type { UseAutomations } from './useAutomations'

/**
 * @param jobs automations to show, in order
 * @param onCreate opens the creation dialog; when given, the dashed "new" tile closes the grid
 * @param featured the first poster is double width
 */
export function AutomationGrid({ jobs, api, onCreate, featured = false }: { jobs: Automation[]; api: UseAutomations; onCreate?: () => void; featured?: boolean }) {
  const t = useT()
  const router = useRouter()
  const { text: toast, say } = useToast()
  const [menu, setMenu] = useState<(MenuAnchor & { job: Automation }) | null>(null)
  const [editing, setEditing] = useState<Automation | null>(null)
  const [history, setHistory] = useState<Automation | null>(null)
  const [deleting, setDeleting] = useState<Automation | null>(null)
  /** Id of the automation an action is running on, to lock its buttons. */
  const [busy, setBusy] = useState<string | null>(null)
  const projectOf = (job: Automation) => (job.project_id ? api.projectNames.get(job.project_id) : undefined)

  /** Runs `action` on `job` and confirms with a message only when it worked (a failure shows in `api.error`). */
  const act = async (job: Automation, action: (job: Automation) => Promise<boolean>, done: string) => {
    setBusy(job.id)
    try {
      if (await action(job)) say(t(`desktop.schedules.${done}`, { name: job.name }))
    } finally {
      setBusy(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleting) return
    await act(deleting, api.remove, 'deleted')
    // Closed on failure too: the reason is in the page banner, behind the dialog.
    setDeleting(null)
  }

  const items = (job: Automation) => [
    ...(job.enabled
      ? [{ icon: Pause, label: t('schedulesPage.pause'), onSelect: () => void act(job, api.toggle, 'paused') }]
      : [{ icon: Play, label: t('schedulesPage.run_now'), onSelect: () => void act(job, api.runNow, 'started') }]),
    { icon: History, label: t('schedulesPage.recent_runs'), onSelect: () => setHistory(job) },
    // The chat every run writes in, once the first run created it.
    ...(job.session_mode === 'fixed' && job.session_id
      ? [{ icon: MessageSquare, label: t('schedulesPage.open_run_chat'), onSelect: () => router.push(`/c/${job.session_id}`) }]
      : []),
    { icon: Trash2, label: t('schedulesPage.delete'), danger: true, onSelect: () => setDeleting(job) },
  ]

  return (
    <>
      <ul className="ag-gr po-gr">
        {jobs.map((job, i) => (
          <AutomationPoster
            key={job.id}
            job={job}
            index={i}
            wide={featured && i === 0}
            lastRun={api.lastRuns.get(job.id)}
            agentName={api.agentNames.get(job.profile_slug)}
            projectName={projectOf(job)}
            busy={busy === job.id}
            onRunNow={() => void act(job, api.runNow, 'started')}
            onResume={() => void act(job, api.toggle, 'resumed')}
            onEdit={() => setEditing(job)}
            // Pressing the button of the menu that is already open closes it.
            onMenu={(trigger) => setMenu(menu?.trigger === trigger ? null : { job, ...anchorOf(trigger) })}
          />
        ))}
        {onCreate ? (
          <li className="po-new" style={tileSpan(jobs.length)}>
            <button type="button" className="ag-nw" onClick={onCreate}>
              <Plus aria-hidden />
              <b>{t('schedulesPage.new')}</b>
              <p>{t('desktop.schedules.new_tile')}</p>
            </button>
          </li>
        ) : null}
      </ul>

      {menu ? <PosterMenu anchor={menu} items={items(menu.job)} onClose={() => setMenu(null)} /> : null}
      {toast ? (
        <p role="status" className="ag-toast">
          {toast}
        </p>
      ) : null}
      {editing ? <ScheduleJobDialog mode="edit" job={editing} projectName={projectOf(editing)} onClose={() => setEditing(null)} /> : null}
      {history ? <RunHistoryDialog job={history} onClose={() => setHistory(null)} /> : null}
      {deleting ? <DeleteScheduleDialog job={deleting} deleting={busy === deleting.id} onConfirm={() => void confirmDelete()} onClose={() => setDeleting(null)} /> : null}
    </>
  )
}
