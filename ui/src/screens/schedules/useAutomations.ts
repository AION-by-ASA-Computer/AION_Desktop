/**
 * Hook shared by the automations page and the project tab: loads the automations through the
 * `schedules` port, keeps them fresh and exposes the row actions (pause/resume, run now, delete).
 *
 * Role: both screens show the same posters with the same actions, so the data handling lives here once.
 * The list is reloaded whenever the port announces a change (`schedules.subscribe`): an edit made in the
 * dialog, a run that started or finished in the Rust shell, a pause by the shell itself.
 * Failures of an action are returned as a translated message in `error` (a code of the shell gets its own
 * sentence, see `automationErrorKey`).
 */
import { useCallback, useEffect, useState } from 'react'

import { useData } from '@/data/data-context'
import type { Automation, AutomationRun } from '@/data/schedules'
import { useT } from '@/i18n/use-t'

import { automationErrorKey } from './schedules-logic'

export interface UseAutomations {
  /** Null until the first load finishes. */
  jobs: Automation[] | null
  /** Project names by project id, to label the personal page's cards that belong to a project. */
  projectNames: ReadonlyMap<string, string>
  /** Agent display names by profile slug, so cards show the name the user gave, not the stable slug. */
  agentNames: ReadonlyMap<string, string>
  /** Latest run by automation id: the posters show when it is running or went wrong. */
  lastRuns: ReadonlyMap<string, AutomationRun>
  /** Last failure ready to show; null when there is none. */
  error: string | null
  reload: () => Promise<void>
  /** The actions resolve to whether they worked; a failure is explained by `error`. */
  toggle: (job: Automation) => Promise<boolean>
  runNow: (job: Automation) => Promise<boolean>
  remove: (job: Automation) => Promise<boolean>
}

/**
 * @param projectSlug only the automations of that project (project tab); omitted = all of them
 */
export function useAutomations(projectSlug?: string): UseAutomations {
  const t = useT()
  const { schedules, projects, profiles } = useData()
  const [jobs, setJobs] = useState<Automation[] | null>(null)
  const [projectNames, setProjectNames] = useState<ReadonlyMap<string, string>>(new Map())
  const [agentNames, setAgentNames] = useState<ReadonlyMap<string, string>>(new Map())
  const [lastRuns, setLastRuns] = useState<ReadonlyMap<string, AutomationRun>>(new Map())
  const [error, setError] = useState<string | null>(null)

  /** Translated text of a failure, whatever was thrown. */
  const describe = useCallback(
    (err: unknown): string => {
      const key = automationErrorKey(err)
      if (key) return t(key)
      return err instanceof Error && err.message ? err.message : t('schedulesPage.load_error')
    },
    [t],
  )

  const reload = useCallback(async () => {
    try {
      const list = await schedules.list(projectSlug)
      setJobs(list)
      setError(null)
      // Agent display names: the automation only stores the slug; a failure just falls back to the slug.
      void profiles
        .list()
        .then((all) => setAgentNames(new Map(all.map((a) => [a.slug, a.name]))))
        .catch(() => undefined)
      // Latest runs: a detail of the posters, so a failure only leaves it out.
      void Promise.all(list.map((j) => schedules.runs(j.id, 1)))
        .then((all) => setLastRuns(new Map(all.flatMap(([run]) => (run ? [[run.automation_id, run]] : [])))))
        .catch(() => undefined)
      // Project names are only needed to label cards outside a project tab.
      if (!projectSlug && list.some((j) => j.project_id)) {
        const all = await projects.list()
        setProjectNames(new Map(all.map((p) => [p.id, p.name])))
      }
    } catch (err) {
      setJobs((prev) => prev ?? [])
      setError(describe(err))
    }
  }, [schedules, projects, profiles, projectSlug, describe])

  // Load on mount and on every change announced by the shell.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
    void reload()
    return schedules.subscribe(() => void reload())
  }, [schedules, reload])

  /** Runs an action and reloads the list. The reload clears `error`, so a failure is reported after it. */
  const act = useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      setError(null)
      try {
        await action()
        await reload()
        return true
      } catch (err) {
        await reload()
        setError(describe(err))
        return false
      }
    },
    [describe, reload],
  )

  const toggle = useCallback((job: Automation) => act(() => (job.enabled ? schedules.pause(job.id) : schedules.resume(job.id))), [act, schedules])
  const runNow = useCallback((job: Automation) => act(() => schedules.runNow(job.id)), [act, schedules])
  const remove = useCallback((job: Automation) => act(() => schedules.delete(job.id)), [act, schedules])

  return { jobs, projectNames, agentNames, lastRuns, error, reload, toggle, runNow, remove }
}
