/**
 * "Automations" page (route `/schedules`): a grid of posters, one per automation of the user (personal and of projects).
 *
 * Role: lists the automations with the next to run first (double width) and the paused ones last, filters and searches
 * them, and creates new ones; the actions of a poster live in `AutomationGrid`. Under the grid, a note says that they run
 * only while AION is open or in the tray, with the "launch at login" switch. With no automation the page shows ready
 * examples. Ported from AION_Agents (`components/schedules/SchedulesPanel.tsx`, see docs/ui-port-manifest.md) and then
 * redrawn after the Agents page.
 * Data: `useAutomations` (live-refreshed by the shell's events). Pure decisions live in `schedules-logic.ts`.
 * Mounted by `screens/Schedules.tsx`.
 */
import { AlertTriangle, Loader2, Plus, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import '@/components/poster/styles'
import { Switch } from '@/components/ui/Switch'
import { useData } from '@/data/data-context'
import type { AutostartStatus } from '@/data/schedules'
import { useT } from '@/i18n/use-t'
import { AutomationGrid } from './AutomationGrid'
import { ScheduleJobDialog } from './ScheduleJobDialog'
import { SchedulesEmptyState } from './SchedulesEmptyState'
import { splitAutomations, type AutomationSeed, type FilterTab } from './schedules-logic'
import { useAutomations } from './useAutomations'

const TABS: FilterTab[] = ['all', 'active', 'paused']

/** When automations run, and the switch that opens AION at login. */
function RunsNote() {
  const t = useT()
  const { schedules } = useData()
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  // The automations can turn the switch on by themselves: read it again after every change.
  useEffect(() => {
    let alive = true
    const refresh = () =>
      void schedules
        .autostart()
        .then((a) => alive && setAutostart(a))
        .catch(() => undefined)
    refresh()
    const unsubscribe = schedules.subscribe(refresh)
    return () => {
      alive = false
      unsubscribe()
    }
  }, [schedules])

  /** The shell answers with the new state. */
  const change = async (enabled: boolean) => {
    setError(null)
    try {
      setAutostart(await schedules.setAutostart(enabled))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('desktop.schedules.autostart_failed'))
    }
  }

  return (
    <div className="po-note">
      <div>
        <b>{t('desktop.schedules.notice_title')}</b>
        <p>{t('desktop.schedules.notice_body')}</p>
      </div>
      {autostart ? (
        <div>
          <Switch
            checked={autostart.enabled}
            onChange={(v) => void change(v)}
            label={t('desktop.schedules.autostart_label')}
            // Said only when it is true: with the switch off, nothing turned it on.
            description={autostart.user_override ? t('desktop.schedules.autostart_manual') : autostart.enabled ? t('desktop.schedules.autostart_auto') : undefined}
          />
          {error ? (
            <p role="alert" className="ag-err">
              <AlertTriangle aria-hidden />
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** The page. */
export function SchedulesPanel() {
  const t = useT()
  const api = useAutomations()
  const { jobs, projectNames, error } = api
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<FilterTab>('all')
  /** Seed of the open creation dialog (empty for a blank one); null when closed. */
  const [creating, setCreating] = useState<AutomationSeed | null>(null)

  const list = useMemo(() => jobs ?? [], [jobs])
  const split = useMemo(() => splitAutomations(list, query, projectNames), [list, query, projectNames])
  const visible = [...(tab === 'paused' ? [] : split.active), ...(tab === 'active' ? [] : split.paused)]
  const active = list.filter((j) => j.enabled).length
  const counts: Record<FilterTab, number> = { all: list.length, active, paused: list.length - active }
  const narrowed = tab !== 'all' || query.trim() !== ''
  const first = jobs !== null && list.length === 0 && !error

  return (
    <div className="ag-page ag-scope">
      <div className="ag-wr">
        <div className="ag-h">
          <div>
            <h1>{t('schedulesPage.title')}</h1>
            <p>{t('desktop.schedules.subtitle')}</p>
          </div>
          {list.length > 0 ? (
            <button type="button" className="ag-btn pri" onClick={() => setCreating({})}>
              <Plus aria-hidden />
              {t('schedulesPage.new')}
            </button>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="ag-err-banner">
            <AlertTriangle aria-hidden />
            {error}
          </p>
        ) : null}

        {jobs === null ? (
          <p className="ag-none">
            <Loader2 className="mx-auto mb-2 animate-spin" size={16} aria-hidden />
            {t('schedulesPage.loading')}
          </p>
        ) : null}

        {first ? <SchedulesEmptyState onCreate={(seed) => setCreating(seed ?? {})} /> : null}

        {/* With a single automation there is nothing to filter. */}
        {list.length > 1 ? (
          <div className="po-bar">
            <div className="po-seg" role="group" aria-label={t('desktop.schedules.filter_label')}>
              {TABS.map((id) => (
                <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
                  {t(`schedulesPage.filter_${id}`)}
                  <span>{counts[id]}</span>
                </button>
              ))}
            </div>
            <label className="ag-find">
              <Search aria-hidden />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('schedulesPage.search_placeholder')} aria-label={t('schedulesPage.search_placeholder')} />
            </label>
          </div>
        ) : null}

        {list.length > 0 && visible.length === 0 ? <p className="ag-none">{t('schedulesPage.no_results')}</p> : null}
        {/* Mounted with an empty list too: the message after deleting the last automation lives in the grid. The wide
            poster and the "new" tile belong to the whole list, not to a search. */}
        {jobs !== null ? <AutomationGrid jobs={visible} api={api} featured={!narrowed} onCreate={narrowed || list.length === 0 ? undefined : () => setCreating({})} /> : null}

        {jobs !== null ? <RunsNote /> : null}
      </div>

      {creating ? <ScheduleJobDialog mode="create" job={null} seed={creating} onClose={() => setCreating(null)} /> : null}
    </div>
  )
}
