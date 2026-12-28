/**
 * "Ready" tab: the models already on disk, ready to start.
 *
 * Role: the launch pad. At the top, `Stage` shows the running model and the memory; below, one row per model
 * with its figures, whether there is memory for it now (against FREE memory, not the machine's totals), the
 * context, Start and the advanced launch settings (`AdvancedDialog`: drafter, KV cache, Strata options...).
 * Starting a model of another engine switches the engine by itself. Data from `useModels`; actions call the
 * shell through `modelsApi`. Used by: ModelsSection.
 */
import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, Play, SlidersHorizontal, XCircle } from 'lucide-react'

import { cn } from '@/lib/cn'
import {
  ENGINE_NAME, errorCode, formatBytes, formatContext, modelsApi, type Engine, type LaunchOptions, type ReadyModel, type ResourceCheck,
} from '../../backend/models/api'
import { AdvancedDialog } from './AdvancedDialog'
import { hasCustomOptions, loadOptions } from './launchOptions'
import { sortRows, type SortOrder } from './listSort'
import { ModelRow } from './ModelRow'
import { Stage } from './Stage'
import type { ModelsData } from './useModels'
import { Badge, Btn, Capabilities, Facts, Notice, Pick, SearchField, Status, type T } from './ui'

const LEVEL: Record<ResourceCheck['level'], { color: string; Icon: typeof CheckCircle2 }> = {
  ok: { color: 'text-success', Icon: CheckCircle2 },
  tight: { color: 'text-warning', Icon: AlertTriangle },
  insufficient: { color: 'text-destructive dark:text-red-400', Icon: XCircle },
}

/** Fewer models than this are seen at a glance: the search and the filters would only be in the way. */
const TOOLBAR_FROM = 4

/** Whether there is memory for the model now, with the numbers behind it. */
function CheckLine({ check, t, onSuggest }: { check: ResourceCheck; t: T; onSuggest: (ctx: number) => void }) {
  const { color, Icon } = LEVEL[check.level]
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.93em]">
      <Icon className={cn('h-4 w-4 shrink-0', color)} aria-hidden />
      <span className={cn('font-medium', color)}>{t(`desktop.models.check.${check.level}`)}</span>
      {/* The bar at the top shows what the model needs: the numbers are repeated only when they stop the start. */}
      {check.level === 'insufficient' && check.need_bytes > 0 ? (
        <span className="tabular-nums text-muted-foreground">
          {t('desktop.models.check.numbers', { need: formatBytes(check.need_bytes), free: formatBytes(check.free_bytes), pool: t(`desktop.models.pool.${check.pool}`) })}
        </span>
      ) : null}
      {check.level !== 'ok' && check.suggested_context && check.suggested_context !== check.context_tokens ? (
        <button type="button" className="focus-ring rounded underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground" onClick={() => onSuggest(check.suggested_context!)}>
          {t('desktop.models.check.tryContext', { ctx: formatContext(check.suggested_context) })}
        </button>
      ) : null}
    </p>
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

/** How comfortable the start is, best first. */
const LEVEL_RANK: Record<ResourceCheck['level'], number> = { ok: 0, tight: 1, insufficient: 2 }

const ORDERS: SortOrder<ReadyModel>[] = [
  { id: 'name', by: (m) => m.name, dir: 'asc' },
  { id: 'memory', by: (m) => LEVEL_RANK[m.check.level], dir: 'asc' },
  { id: 'speed', by: (m) => m.est_tokens_per_s, dir: 'desc' },
  { id: 'size', by: (m) => m.size_bytes, dir: 'asc' },
]

export function ReadyTab({ data, t, go }: { data: ModelsData; t: T; go: (tab: 'discover' | 'engines' | 'api') => void }) {
  const { ready, runtime } = data
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Engine | 'all' | 'startable'>('all')
  const [order, setOrder] = useState('name')
  // The model under the pointer or the focus, shown on the memory bar.
  const [pointed, setPointed] = useState<string | null>(null)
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

  /** Starts a model with the saved (or given) settings; errors stay on the row. */
  const launch = async (m: ReadyModel, force: boolean, context = ctxOf(m), options: LaunchOptions = loadOptions(m.model_id, m.quant_id)) => {
    const key = keyOf(m)
    setErrs((p) => ({ ...p, [key]: '' }))
    setStarting((p) => new Set(p).add(key))
    try {
      await modelsApi.runtimeStart(m.model_id, m.quant_id, context, force, options)
    } catch (e) {
      setErrs((p) => ({ ...p, [key]: startMessage(e, t) }))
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
    const shown = (ready ?? []).filter((m) => {
      if (q && !`${m.name} ${m.developer} ${m.quant_id} ${ENGINE_NAME[m.engine]}`.toLowerCase().includes(q)) return false
      if (filter === 'startable') return m.engine_installed && m.launchable && m.check.level !== 'insufficient'
      return filter === 'all' || m.engine === filter
    })
    return sortRows(shown, ORDERS, order)
  }, [ready, query, filter, order])

  const pointedModel = rows.find((m) => keyOf(m) === pointed && !m.running)
  const switching = runtime?.state === 'starting' || runtime?.state === 'ready'

  return (
    <>
      <Stage data={data} t={t} go={go} preview={pointedModel ? { name: pointedModel.name, check: checkOf(pointedModel) } : null} />

      {ready === null ? <p className="mt-6 text-sm text-muted-foreground">{t('desktop.models.loading')}</p> : null}
      {ready && ready.length >= TOOLBAR_FROM ? (
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <SearchField value={query} onChange={setQuery} label={t('desktop.models.search')} />
          <Pick
            className="w-44"
            label={t('desktop.models.filters')}
            value={filter}
            onChange={(v) => setFilter(v as typeof filter)}
            options={[
              { value: 'all', label: t('desktop.models.filterAllEngines') },
              { value: 'startable', label: t('desktop.models.readyFilter.startable') },
              // Only the engines some model of the list uses.
              ...[...new Set(ready.map((m) => m.engine))].map((e) => ({ value: e, label: ENGINE_NAME[e] })),
            ]}
          />
          <Pick className="w-44" label={t('desktop.models.sort.label')} value={order} onChange={setOrder} options={ORDERS.map((o) => ({ value: o.id, label: t(`desktop.models.sort.${o.id}`) }))} />
        </div>
      ) : null}
      {ready?.length && !rows.length ? <p className="st-panel mt-4 px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.models.noResults')}</p> : null}

      {rows.length ? (
        <div className="st-panel mt-4" onPointerLeave={() => setPointed(null)}>
          {rows.map((m) => {
            const key = keyOf(m)
            const check = checkOf(m)
            const busy = starting.has(key)
            // There is a way to run it, only not in the free memory: the user may insist.
            const insist = blocked(m) && check.placement && canStart(m)
            return (
              <ModelRow
                key={key}
                developer={m.developer}
                name={m.name}
                onPoint={() => setPointed(key)}
                marks={
                  <>
                    <Capabilities of={m.capabilities} t={t} />
                    {hasCustomOptions(m.model_id, m.quant_id) ? <Badge>{t('desktop.models.adv.customised')}</Badge> : null}
                  </>
                }
                facts={
                  <Facts
                    items={[
                      m.developer,
                      ENGINE_NAME[m.engine],
                      m.quant_id,
                      formatBytes(m.size_bytes),
                      m.est_tokens_per_s ? `${m.speed_approximate ? '~' : ''}${Math.round(m.est_tokens_per_s)} t/s` : null,
                    ]}
                  />
                }
                actions={
                  m.running ? (
                    <Status tone="good">{t('desktop.models.runtime.active')}</Status>
                  ) : (
                    <div className="flex w-44 flex-col gap-2">
                      <div className="flex gap-2">
                        <Btn
                          size="sm"
                          className="flex-1 whitespace-nowrap"
                          disabled={!canStart(m) || busy || (blocked(m) && !insist)}
                          title={insist ? t('desktop.models.startAnywayHint') : undefined}
                          onClick={() => quickStart(m, !!insist)}
                        >
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : insist ? null : <Play className="h-4 w-4" aria-hidden />}
                          {t(insist ? 'desktop.models.startAnyway' : switching ? 'desktop.models.switchTo' : 'desktop.models.start')}
                        </Btn>
                        <Btn size="icon" variant="ghost" aria-label={t('desktop.models.adv.open')} title={t('desktop.models.adv.open')} onClick={() => setAdvanced(m)}>
                          <SlidersHorizontal className="h-4 w-4" aria-hidden />
                        </Btn>
                      </div>
                      <Pick
                        className="h-9"
                        label={t('desktop.models.contextLabel')}
                        value={String(ctxOf(m))}
                        onChange={(v) => pickContext(m, Number(v))}
                        options={m.context_options.map((c) => ({ value: String(c), label: `${t('desktop.models.contextLabel')} ${formatContext(c)}` }))}
                      />
                    </div>
                  )
                }
              >
                {/* What stops the model comes before the memory, which would then say nothing useful. */}
                {!m.engine_installed ? (
                  <Status tone="warn" className="mt-1.5">{t('desktop.models.engineMissingHint', { engine: ENGINE_NAME[m.engine] })}</Status>
                ) : !m.launchable ? (
                  <Status tone="neutral" className="mt-1.5">{t('desktop.models.hf.strataNoRecipe')}</Status>
                ) : !m.running ? (
                  <CheckLine check={check} t={t} onSuggest={(c) => pickContext(m, c)} />
                ) : null}
                {errs[key] ? <Notice tone="bad" className="mt-2">{errs[key]}</Notice> : null}
              </ModelRow>
            )
          })}
        </div>
      ) : null}

      {advanced && ready ? (
        <AdvancedDialog
          models={ready}
          downloads={data.downloads}
          reload={data.reload}
          initial={advanced}
          context={ctxOf(advanced)}
          t={t}
          onClose={() => setAdvanced(null)}
          onStart={async (m, context, options) => {
            await launch(m, false, context, options)
            setAdvanced(null)
          }}
        />
      ) : null}
    </>
  )
}
