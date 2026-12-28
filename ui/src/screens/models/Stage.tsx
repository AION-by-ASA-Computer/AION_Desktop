/**
 * Top of the "Ready" tab: the model that is running and the memory of this computer.
 *
 * Role: answers "what is running?" and "is there room for another one?" in one place. The memory bar is fed by
 * the shell's `models://resources` events (every 2 s while the section is open). When the user points at a model
 * of the list below, the bar also shows, hatched, the room that model would take. The controls of the running
 * model are here: stop, speed test, engine log, the way to the local API.
 * Used by: ReadyTab.
 */
import { useEffect, useState } from 'react'
import { Download, Gauge, Loader2, Plug, ScrollText, Square } from 'lucide-react'

import { cn } from '@/lib/cn'
import {
  ENGINE_NAME, errorCode, formatBytes, formatContext, modelsApi, type Benchmark, type LiveResources, type ReadyModel, type ResourceCheck, type RuntimeStatus,
} from '../../backend/models/api'
import type { ModelsData } from './useModels'
import { Btn, Facts, Notice, Status, type T, type Tone } from './ui'
import './models.css'

/** The model the user is pointing at, and what it needs. */
export interface Preview {
  name: string
  check: ResourceCheck
}

const STATE_TONE: Record<RuntimeStatus['state'], Tone> = { stopped: 'neutral', starting: 'warn', ready: 'good', stopping: 'warn', failed: 'bad' }

/** One pool of memory (RAM, unified or VRAM). */
function MemoryBar({ label, total, available, engine, preview, t }: {
  label: string
  total: number
  available: number
  /** Memory of the running model, when it can be told from the rest. */
  engine: number | null
  preview: Preview | null
  t: T
}) {
  const used = Math.max(0, total - available)
  const own = Math.min(engine ?? 0, used)
  const pct = (bytes: number) => `${Math.min(100, Math.max(0, (bytes / total) * 100))}%`
  // Starting a model stops the running one, so the new one takes its place: the preview begins where the other apps end.
  const start = used - own
  const need = preview && preview.check.need_bytes > 0 ? preview.check.need_bytes : 0
  return (
    <div>
      <p className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 text-[0.93em] tabular-nums">
        <span>
          <span className="font-medium">{label}</span> <span className="text-muted-foreground">{formatBytes(used)} / {formatBytes(total)}</span>
        </span>
        <span className="text-muted-foreground">
          {preview && need ? t('desktop.models.stage.needs', { name: preview.name, need: formatBytes(need) }) : t('desktop.models.rail.free', { size: formatBytes(available) })}
        </span>
      </p>
      {/* The words above say the same thing. */}
      <div aria-hidden className="md-bar">
        <span className="other" style={{ width: pct(start) }} />
        <span className="engine" style={{ width: pct(own) }} />
        {preview && need ? <span className={cn('md-need', preview.check.level)} style={{ left: pct(start), width: pct(Math.min(need, total - start)) }} /> : null}
      </div>
    </div>
  )
}

function Memory({ resources, unified, disk, preview, t }: { resources: LiveResources | null; unified: boolean; disk: number | undefined; preview: Preview | null; t: T }) {
  if (!resources) return <p className="text-sm text-muted-foreground">{t('desktop.models.rail.loading')}</p>
  const { ram_total_bytes, ram_available_bytes, vram_total_bytes, vram_free_bytes, engine_rss_bytes } = resources
  const hasVram = vram_total_bytes != null && vram_free_bytes != null
  // Each preview goes on the bar of the memory it was checked against.
  const onVram = hasVram && preview?.check.pool === 'vram'
  const legend = (color: string, label: string) => (
    <span className="inline-flex items-center gap-1.5"><span aria-hidden className={cn('h-2.5 w-2.5 rounded-[3px]', color)} />{label}</span>
  )
  return (
    <div className="flex flex-col gap-4">
      <MemoryBar t={t} label={t(unified ? 'desktop.models.rail.unified' : 'desktop.models.rail.ram')} total={ram_total_bytes} available={ram_available_bytes} engine={hasVram ? null : engine_rss_bytes} preview={onVram ? null : preview} />
      {hasVram ? <MemoryBar t={t} label="VRAM" total={vram_total_bytes} available={vram_free_bytes} engine={engine_rss_bytes} preview={onVram ? preview : null} /> : null}
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        {engine_rss_bytes ? legend('bg-primary', t('desktop.models.rail.engineUse')) : null}
        {legend('bg-foreground/40', t('desktop.models.rail.otherUse'))}
        {disk != null ? <span className="ml-auto tabular-nums">{t('desktop.models.stage.disk', { size: formatBytes(disk) })}</span> : null}
      </p>
    </div>
  )
}

/**
 * @param preview model pointed at in the list, or null
 * @param go opens another tab of the section
 */
export function Stage({ data, preview, go, t }: { data: ModelsData; preview: Preview | null; go: (tab: 'discover' | 'engines' | 'api') => void; t: T }) {
  const { runtime, resources, ready, hardware, engine } = data
  // Result tagged with the engine pid it was measured on, so a restarted engine hides it.
  const [measured, setMeasured] = useState<{ pid: number | null; result: Benchmark } | null>(null)
  const [benching, setBenching] = useState(false)
  const [logs, setLogs] = useState<string[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // While the log is open, refresh it when the state changes (loading -> ready / failed).
  useEffect(() => {
    if (logs) void modelsApi.runtimeLogs().then(setLogs)
  }, [runtime?.state]) // eslint-disable-line react-hooks/exhaustive-deps

  const state = runtime?.state ?? 'stopped'
  const idle = state === 'stopped'
  const model: ReadyModel | undefined = ready?.find((m) => m.running) ?? ready?.find((m) => m.model_id === runtime?.model_id && m.quant_id === runtime?.quant_id)
  const bench = measured && measured.pid === runtime?.pid ? measured.result : null
  const empty = ready?.length === 0

  const runBench = () => {
    setBenching(true)
    setErr(null)
    modelsApi.benchmark().then((result) => setMeasured({ pid: runtime?.pid ?? null, result })).catch((e) => setErr(errorCode(e).text)).finally(() => setBenching(false))
  }

  return (
    <section className="st-stage px-7 py-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-56 flex-1">
          {idle ? (
            <>
              <h2 className="text-xl font-bold tracking-tight">{t(empty ? 'desktop.models.ready.emptyTitle' : 'desktop.models.stage.idle')}</h2>
              <p className="mt-1 max-w-[52ch] text-sm leading-relaxed text-foreground/75">{t(empty ? 'desktop.models.ready.emptyBody' : 'desktop.models.stage.idleHint')}</p>
            </>
          ) : (
            <>
              <Status tone={STATE_TONE[state]}>{t(`desktop.models.runtime.${state}`)}</Status>
              <h2 className="mt-1 text-xl font-bold tracking-tight [overflow-wrap:anywhere]">{model?.name ?? runtime?.model_id}</h2>
              <Facts
                items={[
                  runtime?.quant_id,
                  runtime?.engine && ENGINE_NAME[runtime.engine],
                  runtime?.context_tokens ? t('desktop.models.context', { ctx: formatContext(runtime.context_tokens) }) : null,
                  resources?.engine_rss_bytes ? t('desktop.models.runtime.using', { size: formatBytes(resources.engine_rss_bytes) }) : null,
                ]}
              />
            </>
          )}
        </div>
        {empty && idle ? <Btn variant="primary" onClick={() => go('discover')}>{t('desktop.models.ready.discover')}</Btn> : null}
        {!idle ? (
          <Btn variant="primary" onClick={() => void modelsApi.runtimeStop()} disabled={state === 'stopping'}>
            {state === 'ready' || state === 'failed' ? <Square className="h-4 w-4" aria-hidden /> : <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {t('desktop.models.runtime.stop')}
          </Btn>
        ) : null}
      </div>

      <Memory resources={resources} unified={!!hardware?.gpus[0]?.unified} disk={hardware?.disk_free_bytes} preview={preview} t={t} />

      {/* Said here too, because without it nothing of the list below that needs it can start. */}
      {engine && !engine.found ? (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-background/60 px-5 py-4">
          <p className="min-w-56 flex-1 text-sm">
            <span className="block font-semibold">{t('desktop.models.rail.engineMissing')}</span>
            <span className="text-muted-foreground">{t('desktop.models.stage.engineHelp')}</span>
          </p>
          <Btn variant="primary" onClick={() => go('engines')}><Download className="h-4 w-4" aria-hidden />{t('desktop.models.rail.installEngine')}</Btn>
        </div>
      ) : null}

      {!idle ? (
        <div className="-mx-3 mt-4 flex flex-wrap items-center gap-1">
          {state === 'ready' ? (
            <>
              <Btn size="sm" variant="ghost" onClick={runBench} disabled={benching}>
                {benching ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Gauge className="h-4 w-4" aria-hidden />}
                {t('desktop.models.runtime.benchmark')}
              </Btn>
              {/* The endpoint is fixed and has its own tab: this is only the way there. */}
              <Btn size="sm" variant="ghost" onClick={() => go('api')}><Plug className="h-4 w-4" aria-hidden />{t('desktop.models.runtime.useApi')}</Btn>
            </>
          ) : null}
          <Btn size="sm" variant="ghost" aria-expanded={!!logs} onClick={() => (logs ? setLogs(null) : void modelsApi.runtimeLogs().then(setLogs))}>
            <ScrollText className="h-4 w-4" aria-hidden />{t('desktop.models.runtime.log')}
          </Btn>
        </div>
      ) : null}

      {bench ? (
        <p role="status" className="mt-3 text-sm tabular-nums">
          <strong>{t('desktop.models.runtime.measured', { n: bench.generation_tokens_per_s.toFixed(1) })}</strong>
          <span className="text-muted-foreground">
            {' · '}{t('desktop.models.runtime.prompt', { n: Math.round(bench.prompt_tokens_per_s) })}
            {model?.est_tokens_per_s ? ` · ${t('desktop.models.runtime.estimated', { n: Math.round(model.est_tokens_per_s) })}` : ''}
          </span>
        </p>
      ) : null}
      {runtime?.error || err ? <Notice tone="bad" className="mt-3">{runtime?.error ?? err}</Notice> : null}
      {logs ? <pre className="mt-3 max-h-56 overflow-auto rounded-2xl bg-background/70 p-4 font-mono text-xs leading-relaxed">{logs.length ? logs.join('\n') : t('desktop.models.runtime.noLog')}</pre> : null}
    </section>
  )
}
