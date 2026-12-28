/**
 * "Automations" tab of the project side panel (`ProjectSidePanel`): the posters of this project's automations.
 *
 * Ported from AION_Agents chat-ui (`components/projects/AutomationsSection.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Data comes from `useAutomations` (`schedules` port, filtered by the project
 * slug); the posters and their actions are the ones of the automations page (`AutomationGrid`).
 *
 * Automations created here run inside the project: each run is a chat of the project (instructions, documents) and
 * appears among its chats.
 */
import { AlertTriangle } from 'lucide-react'
import { useState } from 'react'

import '@/components/poster/styles'
import type { Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { AutomationGrid } from '@/screens/schedules/AutomationGrid'
import { ScheduleJobDialog } from '@/screens/schedules/ScheduleJobDialog'
import { splitAutomations } from '@/screens/schedules/schedules-logic'
import { useAutomations } from '@/screens/schedules/useAutomations'

/** The tab for `project`. */
export function AutomationsSection({ project }: { project: Project }) {
  const t = useT()
  const api = useAutomations(project.slug)
  const [creating, setCreating] = useState(false)
  // Same order as the page: next to run first, paused last.
  const { active, paused } = splitAutomations(api.jobs ?? [], '')

  return (
    <section className="po-box flex flex-col gap-3">
      {api.error ? (
        <p role="alert" className="ag-err">
          <AlertTriangle aria-hidden />
          {api.error}
        </p>
      ) : null}
      {api.jobs === null ? <p className="ag-none">{t('projects_ws.loading')}</p> : <AutomationGrid jobs={[...active, ...paused]} api={api} onCreate={() => setCreating(true)} />}
      <p className="px-1 text-[13px] leading-snug text-muted-foreground">{t('desktop.schedules.only_while_open')}</p>

      {creating ? <ScheduleJobDialog mode="create" job={null} projectSlug={project.slug} projectName={project.name} onClose={() => setCreating(false)} /> : null}
    </section>
  )
}
