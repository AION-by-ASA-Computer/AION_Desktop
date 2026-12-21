/**
 * Hook shared by the automations page and the project tab: loads the automations through the
 * `schedules` port, keeps them fresh and exposes the row actions (pause/resume, run now, delete).
 *
 * Role: both screens show the same cards with the same actions, so the data handling lives here once.
 * The list is reloaded whenever the port announces a change (`schedules.subscribe`): an edit made in the
 * dialog, a run that started or finished in the Rust shell, a pause by the shell itself.
 * Failures of an action are returned as a translated message in `error` (a code of the shell gets its own
 * sentence, see `automationErrorKey`).
 */
import { useCallback, useEffect, useState } from 'react'

import { useData } from '@/data/data-context'
import type { Automation } from '@/data/schedules'
import { useT } from '@/i18n/use-t'

import { automationErrorKey } from './schedules-logic'

export interface UseAutomations {
  /** Null until the first load finishes. */
  jobs: Automation[] | null
  /** Project names by project id, to label the personal page's cards that belong to a project. */
  projectNames: ReadonlyMap<string, string>
  /** Agent display names by profile slug, so cards show the name the user gave, not the stable slug. */
  agentNames: ReadonlyMap<string, string>
  /** Last failure ready to show; null when there is none. */
  error: string | null
  reload: () => Promise<void>
  toggle: (job: Automation) => Promise<void>
  runNow: (job: Automation) => Promise<void>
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

  const toggle = useCallback(
    async (job: Automation) => {
      setError(null)
      try {
        if (job.enabled) await schedules.pause(job.id)
        else await schedules.resume(job.id)
      } catch (err) {
        setError(describe(err))
      }
      await reload()
    },
    [schedules, describe, reload],
  )

  const runNow = useCallback(
    async (job: Automation) => {
      setError(null)
      try {
        await schedules.runNow(job.id)
      } catch (err) {
        setError(describe(err))
      }
      await reload()
    },
    [schedules, describe, reload],
  )

  const remove = useCallback(
    async (job: Automation) => {
      setError(null)
      try {
        await schedules.delete(job.id)
        await reload()
        return true
      } catch (err) {
        setError(describe(err))
        return false
      }
    },
    [schedules, describe, reload],
  )

  return { jobs, projectNames, agentNames, error, reload, toggle, runNow, remove }
}
