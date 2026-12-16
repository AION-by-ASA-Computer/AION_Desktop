/**
 * "Ready" tab: the models already on disk that can be started now, as a table.
 *
 * Role: the launch pad. A sortable, filterable table (name, engine, version, size, context, speed,
 * memory check) with a Start button per row and an "Advanced" button that opens the full launch
 * settings (drafter, KV cache, Strata options...). The memory check is against FREE memory (not
 * just the machine's totals); starting a model of another engine switches the engine by itself.
 * A panel at the top shows the running model: state, footprint, measured-vs-estimated speed
 * (benchmark) and the engine log. Everything is driven by `useModels` data; actions call the
 * shell through `modelsApi`. Used by: ModelsPage.
 */
import { useEffect, useMemo, useState } from 'react'
import { Activity, AlertTriangle, CheckCircle2, Gauge, Loader2, Play, Plug, ScrollText, Search, SlidersHorizontal, Square, XCircle } from 'lucide-react'
import { ENGINE_NAME, errorCode, formatBytes, formatContext, modelsApi, type Benchmark, type Engine, type LaunchOptions, type ReadyModel, type ResourceCheck } from '../../backend/models/api'
import { useT } from '@/i18n/use-t'
import type { ModelsData } from './useModels'
import { cn } from '@/lib/cn'
import { AdvancedDialog } from './AdvancedDialog'
import { DataTable } from './DataTable'
import type { Column } from './tableSort'
import { hasCustomOptions, loadOptions } from './launchOptions'
import { Badge, Btn, Dot, EngineBadge, type Tone } from './ui'

type T = ReturnType<typeof useT>

const LEVEL: Record<ResourceCheck['level'], { tone: Tone; Icon: typeof CheckCircle2 }> = {
  ok: { tone: 'good', Icon: CheckCircle2 },
  tight: { tone: 'warn', Icon: AlertTriangle },
  insufficient: { tone: 'bad', Icon: XCircle },
}

/** One-line explanation of the resource check, with the numbers behind it. */
function CheckLine({ check, t, onSuggest }: { check: ResourceCheck; t: T; onSuggest: (ctx: number) => void }) {
  const { tone, Icon } = LEVEL[check.level]
  const color = { good: 'text-success', warn: 'text-warning', bad: 'text-destructive', neutral: '', info: '' }[tone]
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <Icon className={`h-4 w-4 shrink-0 ${color}`} aria-hidden />
      <span className={color}>{t(`desktop.models.check.${check.level}`)}</span>
      {check.need_bytes > 0 ? (
        <span className="text-muted-foreground tabular-nums">
          {t('desktop.models.check.numbers', { need: formatBytes(check.need_bytes), free: formatBytes(check.free_bytes), pool: t(`desktop.models.pool.${check.pool}`) })}
        </span>
      ) : null}
      {check.level !== 'ok' && check.suggested_context ? (
        <button type="button" className="focus-ring rounded text-primary underline-offset-2 hover:underline" onClick={() => onSuggest(check.suggested_context!)}>
          {t('desktop.models.check.tryContext', { ctx: formatContext(check.suggested_context) })}
        </button>
      ) : null}
    </div>
  )
}

/** Panel for the model that is loading or running. */
function RunningPanel({ data, t, goApi }: { data: ModelsData; t: T; goApi: () => void }) {
  const { runtime, resources, ready } = data
  // Result tagged with the engine pid it was measured on, so a restarted engine hides it.
  const [measured, setMeasured] = useState<{ pid: number | null; result: Benchmark } | null>(null)
  const [benching, setBenching] = useState(false)
  const [logs, setLogs] = useState<string[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // While the log is open, refresh it when the state changes (loading -> ready / failed).
  useEffect(() => {
    if (logs) void modelsApi.runtimeLogs().then(setLogs)
  }, [runtime?.state]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!runtime || runtime.state === 'stopped') return null
  const bench = measured && measured.pid === runtime.pid ? measured.result : null
  const model = ready?.find((m) => m.running) ?? ready?.find((m) => m.model_id === runtime.model_id && m.quant_id === runtime.quant_id)
  const tone: Tone = runtime.state === 'ready' ? 'good' : runtime.state === 'failed' ? 'bad' : 'warn'
  const busy = runtime.state === 'starting' || runtime.state === 'stopping'

  const runBench = () => {
    setBenching(true)
    setErr(null)
    modelsApi.benchmark().then((result) => setMeasured({ pid: runtime?.pid ?? null, result })).catch((e) => setErr(errorCode(e).text)).finally(() => setBenching(false))
  }

  return (
    <section className="rounded-2xl border border-success/40 bg-success/[0.05] p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Dot tone={tone} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {model?.name ?? runtime.model_id} <span className="font-normal text-muted-foreground">· {runtime.quant_id}</span>
            {runtime.engine ? <EngineBadge engine={runtime.engine} className="ml-2 align-middle" /> : null}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t(`desktop.models.runtime.${runtime.state}`)}
            {runtime.context_tokens ? ` · ${t('desktop.models.context', { ctx: formatContext(runtime.context_tokens) })}` : ''}
            {resources?.engine_rss_bytes ? ` · ${t('desktop.models.runtime.using', { size: formatBytes(resources.engine_rss_bytes) })}` : ''}
            {runtime.port ? ` · 127.0.0.1:${runtime.port}` : ''}
          </p>
        </div>
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden /> : null}
        {runtime.state === 'ready' ? (
          <Btn size="sm" onClick={runBench} disabled={benching}>
            {benching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Gauge className="h-3.5 w-3.5" aria-hidden />}
            {t('desktop.models.runtime.benchmark')}
          </Btn>
        ) : null}
        <Btn size="sm" onClick={() => void modelsApi.runtimeStop()} disabled={runtime.state === 'stopping'}>
          <Square className="h-3.5 w-3.5" aria-hidden />
          {t('desktop.models.runtime.stop')}
        </Btn>
        {/* The endpoint is fixed and has its own tab: this is only the way there. */}
        {runtime.state === 'ready' ? (
          <Btn size="sm" variant="ghost" onClick={goApi}>
            <Plug className="h-3.5 w-3.5" aria-hidden />
            {t('desktop.models.runtime.useApi')}
          </Btn>
        ) : null}
        <Btn size="sm" variant="ghost" onClick={() => (logs ? setLogs(null) : void modelsApi.runtimeLogs().then(setLogs))} aria-pressed={!!logs}>
          <ScrollText className="h-3.5 w-3.5" aria-hidden />
          {t('desktop.models.runtime.log')}
        </Btn>
      </div>

      {runtime.error ? <p role="alert" className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{runtime.error}</p> : null}
      {err ? <p role="alert" className="mt-3 text-xs text-destructive">{err}</p> : null}
      {bench ? (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <Activity className="h-4 w-4 text-primary" aria-hidden />
          <strong>{t('desktop.models.runtime.measured', { n: bench.generation_tokens_per_s.toFixed(1) })}</strong>
          <span className="text-muted-foreground">
            {t('desktop.models.runtime.prompt', { n: Math.round(bench.prompt_tokens_per_s) })}
            {model?.est_tokens_per_s ? ` · ${t('desktop.models.runtime.estimated', { n: Math.round(model.est_tokens_per_s) })}` : ''}
          </span>
        </p>
      ) : null}
      {logs ? <pre className="mt-3 max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed">{logs.length ? logs.join('\n') : t('desktop.models.runtime.noLog')}</pre> : null}
    </section>
  )
}

const keyOf = (m: ReadyModel) => `${m.model_id}/${m.quant_id}`

/** Translated message for a start error code (`engine_missing:strata: ...`). */
function startMessage(e: unknown, t: T): string {
  const { code, param, text } = errorCode(e)
  const known = ['engine_missing', 'unsupported_arch', 'unsupported_platform', 'not_launchable', 'not_installed', 'does_not_fit', 'insufficient_memory']
  if (known.includes(code)) return t(`desktop.models.startError.${code}`, { engine: ENGINE_NAME[param as Engine] ?? param, arch: param })
  return text
}

type StatusFilter = 'all' | 'startable'

export function ReadyTab({ data, t, goDiscover, goApi }: { data: ModelsData; t: T; goDiscover: () => void; goApi: () => void }) {
  const { ready, runtime } = data
  const [query, setQuery] = useState('')
  const [engineFilter, setEngineFilter] = useState<Engine | 'all'>('all')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  // Per-row launch state, keyed by model/version: the chosen context, its memory check, errors, busy flag.
  const [ctxs, setCtxs] = useState<Record<string, number>>({})
  const [checks, setChecks] = useState<Record<string, ResourceCheck>>({})
  const [errs, setErrs] = useState<Record<string, string>>({})
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set())
  const [advanced, setAdvanced] = useState<ReadyModel | null>(null)

  const ctxOf = (m: ReadyModel) => ctxs[keyOf(m)] ?? m.default_context
  const checkOf = (m: ReadyModel) => {
    const own = checks[keyOf(m)]
    return own && own.context_tokens === ctxOf(m) ? own : m.check
  }
  // Strata does its own fitting, so the memory check never blocks it.
  const blocked = (m: ReadyModel) => checkOf(m).level === 'insufficient' && m.engine !== 'strata'
  const canStart = (m: ReadyModel) => m.engine_installed && m.launchable

  const pickContext = (m: ReadyModel, c: number) => {
    setCtxs((p) => ({ ...p, [keyOf(m)]: c }))
    void modelsApi.resourceCheck(m.model_id, m.quant_id, c).then((r) => setChecks((p) => ({ ...p, [keyOf(m)]: r }))).catch(() => undefined)
  }

  /** Starts a model with the saved (or given) settings; errors stay on the row and open its detail. */
  const launch = async (m: ReadyModel, force: boolean, context = ctxOf(m), options: LaunchOptions = loadOptions(m.model_id, m.quant_id)) => {
    const key = keyOf(m)
    setErrs((p) => ({ ...p, [key]: '' }))
    setStarting((p) => new Set(p).add(key))
    try {
      await modelsApi.runtimeStart(m.model_id, m.quant_id, context, force, options)
    } catch (e) {
      setErrs((p) => ({ ...p, [key]: startMessage(e, t) }))
      setExpanded((p) => new Set(p).add(key))
      // The dialog (if open) shows the same translated message.
      throw new Error(startMessage(e, t), { cause: e })
    } finally {
      setStarting((p) => {
        const n = new Set(p)
        n.delete(key)
        return n
      })
    }
  }
  const quickStart = (m: ReadyModel, force = false) => {
    // Strata may download many gigabytes on its first start: show that plan first, never silently.
    if (m.engine === 'strata') setAdvanced(m)
    else void launch(m, force).catch(() => undefined)
  }

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (ready ?? []).filter((m) => {
      if (q && !`${m.name} ${m.developer} ${m.quant_id} ${ENGINE_NAME[m.engine]}`.toLowerCase().includes(q)) return false
      if (engineFilter !== 'all' && m.engine !== engineFilter) return false
      if (status === 'startable' && !(m.engine_installed && m.launchable && m.check.level !== 'insufficient')) return false
      return true
    })
  }, [ready, query, engineFilter, status])

  const toggle = (k: string) => setExpanded((p) => {
    const n = new Set(p)
    if (n.has(k)) n.delete(k)
    else n.add(k)
    return n
  })

  const columns: Column<ReadyModel>[] = [
    {
      id: 'name', header: t('desktop.models.col.model'), sort: (m) => m.name,
      render: (m) => (
        <div className="min-w-[10rem]">
          <div className="font-medium">{m.name}</div>
          <div className="text-xs text-muted-foreground">{m.developer}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {m.custom ? <Badge>{t('desktop.models.custom')}</Badge> : null}
            {m.capabilities.includes('tools') ? <Badge tone="info">{t('desktop.models.cap.tools')}</Badge> : null}
            {m.capabilities.includes('reasoning') ? <Badge tone="info">{t('desktop.models.cap.reasoning')}</Badge> : null}
            {hasCustomOptions(m.model_id, m.quant_id) ? <Badge tone="warn" className="gap-1"><SlidersHorizontal className="h-3 w-3" aria-hidden />{t('desktop.models.adv.customised')}</Badge> : null}
          </div>
        </div>
      ),
    },
    { id: 'engine', header: t('desktop.models.col.engine'), sort: (m) => ENGINE_NAME[m.engine], render: (m) => <EngineBadge engine={m.engine} /> },
    { id: 'quant', priority: 'mid', header: t('desktop.models.col.quant'), sort: (m) => m.quant_id, render: (m) => <Badge>{m.quant_id}</Badge> },
    { id: 'size', priority: 'low', header: t('desktop.models.col.size'), sort: (m) => m.size_bytes, align: 'right', render: (m) => formatBytes(m.size_bytes) },
    {
      id: 'context', priority: 'mid', header: t('desktop.models.col.context'), sort: (m) => ctxOf(m),
      render: (m) => (
        <select aria-label={t('desktop.models.contextLabel')} value={ctxOf(m)} onChange={(e) => pickContext(m, Number(e.target.value))} className="focus-ring h-8 rounded-lg border border-border bg-background px-1.5 text-xs tabular-nums">
          {m.context_options.map((c) => <option key={c} value={c}>{formatContext(c)}</option>)}
        </select>
      ),
    },
    {
      id: 'speed', priority: 'mid', header: t('desktop.models.col.speed'), sort: (m) => m.est_tokens_per_s, align: 'right',
      render: (m) => (m.est_tokens_per_s ? `${m.speed_approximate ? '~' : ''}${Math.round(m.est_tokens_per_s)} t/s` : '–'),
    },
    {
      id: 'memory', header: t('desktop.models.col.memory'),
      // Order by how comfortable the start is: ok first, then tight, then insufficient.
      sort: (m) => ({ ok: 0, tight: 1, insufficient: 2 })[checkOf(m).level],
      render: (m) => {
        const { tone, Icon } = LEVEL[checkOf(m).level]
        return <Badge tone={tone} className="whitespace-nowrap"><Icon className="h-3 w-3" aria-hidden />{t(`desktop.models.checkShort.${checkOf(m).level}`)}</Badge>
      },
    },
    {
      id: 'actions', header: '', className: 'sticky right-0 bg-card text-right shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.25)]',
      render: (m) => {
        const key = keyOf(m)
        if (m.running) return <Badge tone="good"><Dot tone="good" />{t('desktop.models.runtime.active')}</Badge>
        return (
          <div className="flex items-center justify-end gap-1.5">
            <Btn size="sm" variant="ghost" aria-label={t('desktop.models.adv.open')} title={t('desktop.models.adv.open')} onClick={() => setAdvanced(m)}>
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
            </Btn>
            <Btn size="sm" variant="primary" disabled={!canStart(m) || starting.has(key) || blocked(m)} onClick={() => quickStart(m)}>
              {starting.has(key) ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
              {runtime && (runtime.state === 'starting' || runtime.state === 'ready') ? t('desktop.models.switchTo') : t('desktop.models.start')}
            </Btn>
          </div>
        )
      },
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <RunningPanel data={data} t={t} goApi={goApi} />
      {ready === null ? (
        <p className="text-sm text-muted-foreground">{t('desktop.models.loading')}</p>
      ) : ready.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border px-6 py-10 text-center">
          <p className="text-sm font-medium">{t('desktop.models.ready.emptyTitle')}</p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">{t('desktop.models.ready.emptyBody')}</p>
          <Btn variant="primary" className="mt-4" onClick={goDiscover}>{t('desktop.models.ready.discover')}</Btn>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[12rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('desktop.models.search')} aria-label={t('desktop.models.search')} className="focus-ring h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm" />
            </div>
            <select aria-label={t('desktop.models.col.engine')} value={engineFilter} onChange={(e) => setEngineFilter(e.target.value as Engine | 'all')} className="focus-ring h-9 rounded-lg border border-border bg-background px-2 text-sm">
              <option value="all">{t('desktop.models.filterAllEngines')}</option>
              {(Object.keys(ENGINE_NAME) as Engine[]).map((e) => <option key={e} value={e}>{ENGINE_NAME[e]}</option>)}
            </select>
            <div role="group" aria-label={t('desktop.models.filters')} className="inline-flex rounded-lg border border-border p-0.5">
              {(['all', 'startable'] as const).map((s) => (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
                  className={cn('focus-ring rounded-md px-3 py-1 text-xs font-medium transition', status === s ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                  {t(`desktop.models.readyFilter.${s}`)}
                </button>
              ))}
            </div>
          </div>
          {rows.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.models.noResults')}</p>
          ) : (
            <DataTable
              label={t('desktop.models.ready.table')}
              rows={rows}
              columns={columns}
              rowKey={keyOf}
              rowLabel={(m) => m.name}
              initialSort={{ column: 'name', dir: 'asc' }}
              expanded={new Set([...expanded, ...Object.entries(errs).filter(([, v]) => v).map(([k]) => k)])}
              onToggle={toggle}
              rowClassName={(m) => (m.running ? 'bg-success/[0.05]' : undefined)}
              renderExpanded={(m) => (
                <div className="flex flex-col gap-1.5 pt-1">
                  <CheckLine check={checkOf(m)} t={t} onSuggest={(c) => pickContext(m, c)} />
                  {checkOf(m).level === 'insufficient' && checkOf(m).placement && m.engine !== 'strata' && canStart(m) ? (
                    <div><Btn size="sm" variant="ghost" disabled={starting.has(keyOf(m))} title={t('desktop.models.startAnywayHint')} onClick={() => quickStart(m, true)}>{t('desktop.models.startAnyway')}</Btn></div>
                  ) : null}
                  {m.arch_estimated ? <p className="text-[11px] text-muted-foreground">{t('desktop.models.archEstimated')}</p> : null}
                  {!m.engine_installed ? <p role="note" className="text-xs text-warning">{t('desktop.models.engineMissingHint', { engine: ENGINE_NAME[m.engine] })}</p> : null}
                  {m.engine === 'strata' ? <p className="text-[11px] text-muted-foreground">{t('desktop.models.strataFirstLaunch')}</p> : null}
                  {!m.launchable ? <p role="note" className="text-xs text-muted-foreground">{t('desktop.models.hf.strataNoRecipe')}</p> : null}
                  {errs[keyOf(m)] ? <p role="alert" className="text-xs text-destructive">{errs[keyOf(m)]}</p> : null}
                  <p className="break-all text-[11px] text-muted-foreground">{m.path}</p>
                </div>
              )}
            />
          )}
        </>
      )}
      {advanced && ready ? (
        <AdvancedDialog
          models={ready}
          downloads={data.downloads}
          reload={data.reload}
          initial={advanced}
          t={t}
          onClose={() => setAdvanced(null)}
          onStart={async (m, context, options) => {
            await launch(m, false, context, options)
            setAdvanced(null)
          }}
        />
      ) : null}
    </div>
  )
}
