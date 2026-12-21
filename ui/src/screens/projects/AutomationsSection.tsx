/**
 * "Automations" tab of the project side panel (`ProjectSidePanel`).
 *
 * Ported from AION_Agents chat-ui (`components/projects/AutomationsSection.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: the feature gate and the "cron disabled on the
 * server" notice (the scheduler is part of the desktop shell). Data comes from `useAutomations`
 * (`schedules` port, filtered by the project slug).
 *
 * Lists and manages the automations of this project. Ones created here run inside the project: each
 * run is a chat of the project (instructions, documents) and appears among its chats. Personal
 * automations stay on the sidebar page "Automations"; the two lists never mix.
 */
import { useState } from 'react'
import { CalendarClock, Plus } from 'lucide-react'

import type { Automation } from '@/data/schedules'
import { useT } from '@/i18n/use-t'
import { DeleteScheduleDialog } from '@/screens/schedules/DeleteScheduleDialog'
import { ScheduleJobCard } from '@/screens/schedules/ScheduleJobCard'
import { ScheduleJobDialog, ScheduleJobRuns } from '@/screens/schedules/ScheduleJobDialog'
import { useAutomations } from '@/screens/schedules/useAutomations'

import { SectionHeading } from './ProjectMark'
import { secondaryBtn } from './project-ui'
import type { Project } from '@/data/projects'

/** The tab for `project`. */
export function AutomationsSection({ project }: { project: Project }) {
  const t = useT()
  const { jobs, agentNames, error, toggle, runNow, remove } = useAutomations(project.slug)
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; job: Automation | null } | null>(null)
  const [deleting, setDeleting] = useState<Automation | null>(null)
  const [busyDelete, setBusyDelete] = useState(false)
  /** Card whose run history is expanded (one at a time). */
  const [expanded, setExpanded] = useState<string | null>(null)

  /** Deletes the confirmed automation and closes the dialog when it worked. */
  async function confirmDelete() {
    if (!deleting) return
    setBusyDelete(true)
    try {
      if (await remove(deleting)) setDeleting(null)
    } finally {
      setBusyDelete(false)
    }
  }

  return (
    <section>
      <SectionHeading
        icon={<CalendarClock className="h-4 w-4" aria-hidden />}
        title={t('projects_ws.automations')}
        count={jobs && jobs.length ? jobs.length : undefined}
        action={
          <button type="button" className={secondaryBtn} onClick={() => setDialog({ mode: 'create', job: null })}>
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {t('projects_ws.automations_new')}
          </button>
        }
      />

      <div className="space-y-3 px-4 pb-4">
        {jobs === null ? (
          <p className="text-xs text-muted-foreground">{t('projects_ws.loading')}</p>
        ) : jobs.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('projects_ws.automations_empty')}</p>
        ) : (
          jobs.map((job) => (
            <ScheduleJobCard
              key={job.id}
              job={job}
              agentName={agentNames.get(job.profile_slug)}
              onEdit={() => setDialog({ mode: 'edit', job })}
              onToggle={() => void toggle(job)}
              onRunNow={() => void runNow(job)}
              onDelete={() => setDeleting(job)}
              runsSlot={
                <ScheduleJobRuns
                  automationId={job.id}
                  expanded={expanded === job.id}
                  onToggleExpand={() => setExpanded((curr) => (curr === job.id ? null : job.id))}
                />
              }
            />
          ))
        )}

        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <p className="text-[11px] text-muted-foreground">{t('desktop.schedules.only_while_open')}</p>
      </div>

      {dialog ? (
        <ScheduleJobDialog
          mode={dialog.mode}
          job={dialog.job}
          projectSlug={project.slug}
          projectName={project.name}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {deleting ? (
        <DeleteScheduleDialog
          job={deleting}
          onClose={() => setDeleting(null)}
          onConfirm={confirmDelete}
          deleting={busyDelete}
        />
      ) : null}
    </section>
  )
}
