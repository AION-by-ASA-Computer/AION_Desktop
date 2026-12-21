/**
 * "Automations" page (route `/schedules`): every automation of the user (personal and of projects),
 * with filters, search, run history, create/edit/delete and the notice about when they run.
 *
 * Ported from AION_Agents chat-ui (`components/schedules/SchedulesPanel.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Desktop changes: no feature gate, token or "cron disabled"
 * notice; data comes from `useAutomations` (`schedules` port, live-refreshed by the shell's events); the
 * hard-coded Italian texts went through i18n; the page carries its own title (like Agents/Projects)
 * instead of `setHeader`; and a notice explains that automations only run while AION is open or in the
 * tray, with the "launch at login" switch (`schedules.autostart/setAutostart`) and the next scheduled run.
 * Pure decisions (filter, split, counts) live in `schedules-logic.ts`. Mounted by `screens/Schedules.tsx`.
 */
import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, CheckCircle2, PauseCircle, Plus, Search, X } from 'lucide-react'

import { Switch } from '@/components/ui/Switch'
import { primaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { Automation, AutomationStatus, AutostartStatus } from '@/data/schedules'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

import { DeleteScheduleDialog } from './DeleteScheduleDialog'
import { ScheduleJobCard } from './ScheduleJobCard'
import { ScheduleJobDialog, ScheduleJobRuns } from './ScheduleJobDialog'
import { SchedulesEmptyState } from './SchedulesEmptyState'
import { ScheduleStatsBar } from './ScheduleStatsBar'
import { formatInZone, splitAutomations, visibleCount, type FilterTab } from './schedules-logic'
import { useAutomations } from './useAutomations'

/** The page. */
export function SchedulesPanel() {
  const t = useT()
  const { schedules } = useData()
  const { jobs, projectNames, agentNames, error, toggle, runNow, remove } = useAutomations()
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; job: Automation | null } | null>(null)
  const [dialogSeed, setDialogSeed] = useState<{ name?: string; prompt?: string }>({})
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<FilterTab>('all')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Automation | null>(null)
  const [busyDelete, setBusyDelete] = useState(false)

  /** Scheduler summary (next run) and launch-at-login state, refreshed with the list. */
  const [status, setStatus] = useState<AutomationStatus | null>(null)
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null)
  const [autostartError, setAutostartError] = useState<string | null>(null)

  // The summary and the autostart state depend on the automations: read them again after every change.
  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void schedules
        .status()
        .then((s) => !cancelled && setStatus(s))
        .catch(() => undefined)
      void schedules
        .autostart()
        .then((a) => !cancelled && setAutostart(a))
        .catch(() => undefined)
    }
    refresh()
    const unsubscribe = schedules.subscribe(refresh)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [schedules])

  const list = useMemo(() => jobs ?? [], [jobs])
  const split = useMemo(() => splitAutomations(list, query, projectNames), [list, query, projectNames])
  const activeCount = list.filter((j) => j.enabled).length

  /** Opens the create dialog, optionally seeded by an empty-state template. */
  function openCreate(seed?: { name?: string; prompt?: string }) {
    setDialogSeed(seed ?? {})
    setDialog({ mode: 'create', job: null })
  }

  /** Deletes the confirmed automation and closes its dialog when it worked. */
  async function confirmDelete() {
    if (!deleting) return
    setBusyDelete(true)
    try {
      if (await remove(deleting)) setDeleting(null)
    } finally {
      setBusyDelete(false)
    }
  }

  /** Turns "launch at login" on or off; the shell answers with the new state. */
  async function changeAutostart(enabled: boolean) {
    setAutostartError(null)
    try {
      setAutostart(await schedules.setAutostart(enabled))
    } catch (err) {
      setAutostartError(err instanceof Error ? err.message : t('desktop.schedules.autostart_failed'))
    }
  }

  /** One card with its run history. */
  const renderCard = (job: Automation) => (
    <ScheduleJobCard
      key={job.id}
      job={job}
      agentName={agentNames.get(job.profile_slug)}
      projectName={job.project_id ? projectNames.get(job.project_id) : undefined}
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
  )

  const tabBtn = (id: FilterTab, label: string, count: number, tone: string, icon?: React.ReactNode) => (
    <button
      key={id}
      type="button"
      onClick={() => setTab(id)}
      className={cn(
        'focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition',
        tab === id ? `bg-background dark:bg-zinc-800 shadow-xs border ${tone}` : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {icon}
      <span>{label}</span>
      <span className="rounded-full bg-muted px-1.5 text-[10px] font-bold dark:bg-zinc-700/60">{count}</span>
    </button>
  )

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
        {/* Title and "New" */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-foreground">
              <CalendarClock className="h-6 w-6 text-muted-foreground" aria-hidden />
              {t('schedulesPage.title')}
            </h1>
            <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">{t('desktop.schedules.subtitle')}</p>
          </div>
          {jobs !== null ? (
            <button type="button" onClick={() => openCreate()} className={primaryBtn}>
              <Plus className="h-4 w-4" aria-hidden />
              {t('schedulesPage.new')}
            </button>
          ) : null}
        </div>

        {/* When automations run: only while the app is open or in the tray */}
        <div className="space-y-3 rounded-2xl border border-border/70 bg-card/50 p-4 text-xs dark:border-white/10 sm:text-sm">
          <div>
            <p className="font-semibold text-foreground">{t('desktop.schedules.notice_title')}</p>
            <p className="mt-1 leading-relaxed text-muted-foreground">{t('desktop.schedules.notice_body')}</p>
          </div>
          {autostart ? (
            <div>
              <Switch
                checked={autostart.enabled}
                onChange={(v) => void changeAutostart(v)}
                label={t('desktop.schedules.autostart_label')}
                description={
                  autostart.user_override
                    ? t('desktop.schedules.autostart_manual')
                    : t('desktop.schedules.autostart_auto')
                }
              />
              {autostartError ? <p className="mt-2 text-xs text-destructive">{autostartError}</p> : null}
            </div>
          ) : null}
          {status && status.enabled_count > 0 ? (
            <p className="text-muted-foreground">
              {status.next_run_at
                ? t('desktop.schedules.next_run', { when: formatInZone(status.next_run_at) })
                : null}
              {status.running > 0 ? ` ${t('desktop.schedules.running_now', { n: status.running })}` : ''}
            </p>
          ) : null}
        </div>

        {error ? (
          <div role="alert" className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive sm:text-sm">
            {error}
          </div>
        ) : null}

        {jobs === null ? (
          <p className="text-sm text-muted-foreground">{t('schedulesPage.loading')}</p>
        ) : (
          <>
            <ScheduleStatsBar total={list.length} active={activeCount} paused={list.length - activeCount} />

            {/* Toolbar: filter tabs and search */}
            {list.length > 0 ? (
              <div className="flex flex-col items-stretch justify-between gap-3 border-b border-border/70 pb-2 dark:border-white/10 sm:flex-row sm:items-center">
                <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-border/70 bg-muted/40 p-1 shadow-2xs dark:border-white/10 dark:bg-zinc-900/80">
                  {tabBtn('all', t('schedulesPage.filter_all'), list.length, 'border-border/60 dark:border-white/10 text-foreground')}
                  {tabBtn(
                    'active',
                    t('schedulesPage.filter_active'),
                    activeCount,
                    'border-emerald-500/30 text-emerald-600 dark:text-emerald-400',
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-hidden />,
                  )}
                  {tabBtn(
                    'paused',
                    t('schedulesPage.filter_paused'),
                    list.length - activeCount,
                    'border-amber-500/30 text-amber-600 dark:text-amber-400',
                    <PauseCircle className="h-3.5 w-3.5 text-amber-500" aria-hidden />,
                  )}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('schedulesPage.search_placeholder')}
                    aria-label={t('schedulesPage.search_placeholder')}
                    className="w-full rounded-xl border border-border/80 bg-background/90 py-1.5 pl-9 pr-8 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-zinc-400 focus:ring-2 focus:ring-zinc-400/20 dark:border-white/15 dark:bg-black/40 dark:focus:border-zinc-500"
                  />
                  {query ? (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label={t('schedulesPage.search_clear')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {list.length > 0 && visibleCount(split, tab) === 0 ? (
              <div className="rounded-2xl border border-dashed border-border/80 bg-card/40 py-12 text-center text-sm text-muted-foreground">
                {t('schedulesPage.no_results')}
              </div>
            ) : null}

            {/* Active automations */}
            {tab !== 'paused' && split.active.length > 0 ? (
              <section className="space-y-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden />
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    {t('schedulesPage.section_active_title')}
                  </h2>
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    {split.active.length}
                  </span>
                </div>
                <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2">{split.active.map(renderCard)}</div>
              </section>
            ) : null}

            {/* Paused automations */}
            {tab !== 'active' && split.paused.length > 0 ? (
              <section className="space-y-3">
                <div className="flex items-center gap-2">
                  <PauseCircle className="h-4 w-4 text-amber-500" aria-hidden />
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    {t('schedulesPage.section_paused_title')}
                  </h2>
                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                    {split.paused.length}
                  </span>
                </div>
                <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2">{split.paused.map(renderCard)}</div>
              </section>
            ) : null}

            {list.length === 0 && !error ? (
              <SchedulesEmptyState onCreate={() => openCreate()} onUseTemplate={(prompt, name) => openCreate({ prompt, name })} />
            ) : null}
          </>
        )}

        {dialog ? (
          <ScheduleJobDialog
            mode={dialog.mode}
            job={dialog.job}
            initialName={dialogSeed.name}
            initialPrompt={dialogSeed.prompt}
            projectName={dialog.job?.project_id ? projectNames.get(dialog.job.project_id) : undefined}
            onClose={() => {
              setDialog(null)
              setDialogSeed({})
            }}
          />
        ) : null}

        {deleting ? (
          <DeleteScheduleDialog job={deleting} onClose={() => setDeleting(null)} onConfirm={confirmDelete} deleting={busyDelete} />
        ) : null}
      </div>
    </div>
  )
}
