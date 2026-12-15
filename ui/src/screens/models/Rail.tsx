/**
 * Side rail of the Models screen: live resources, engine status and hardware summary.
 *
 * Role: the "check delle risorse" the user sees at all times. The meters are fed by the shell's
 * `models://resources` events (every 2 s while the screen is open): memory used by the engine,
 * by everything else, and free; VRAM when a discrete GPU reports it; free disk. Below, the
 * engine state (found / running / missing) and what was detected about this computer.
 * Used by: ModelsPage.
 */
import { Cpu, RefreshCw, TerminalSquare } from 'lucide-react'
import { formatBytes, type EngineInfo, type Hardware, type LiveResources, type RuntimeStatus } from '../../backend/models/api'
import { useDesktopT } from '../../i18n/desktop'
import { Badge, Btn, Dot, Eyebrow, Meter, type Tone } from './ui'

type T = ReturnType<typeof useDesktopT>

/** Memory meter: engine (accent), other apps (grey), free (empty track). */
function memoryMeter(t: T, label: string, total: number, available: number, engine: number | null) {
  const used = Math.max(0, total - available)
  const eng = Math.min(engine ?? 0, used)
  return (
    <Meter
      label={label}
      value={`${formatBytes(used)} / ${formatBytes(total)}`}
      segments={[
        { fraction: eng / total, className: 'bg-primary', title: t('desktop.models.rail.engineUse') },
        { fraction: (used - eng) / total, className: 'bg-muted-foreground/40', title: t('desktop.models.rail.otherUse') },
      ]}
    />
  )
}

const STATE_TONE: Record<RuntimeStatus['state'], Tone> = { stopped: 'neutral', starting: 'warn', ready: 'good', stopping: 'warn', failed: 'bad' }

export function Rail({
  hardware, resources, engine, runtime, onRedetect, goEngines, t,
}: {
  hardware: Hardware | null
  resources: LiveResources | null
  engine: EngineInfo | null
  runtime: RuntimeStatus | null
  onRedetect: () => void
  /** Opens the Engines tab, where the engine can be installed. */
  goEngines: () => void
  t: T
}) {
  const gpu = hardware?.gpus[0]
  const unified = !!gpu?.unified
  return (
    <aside className="order-first flex flex-col gap-5 rounded-2xl border border-border bg-card/50 p-4 md:grid md:grid-cols-3 md:gap-6 2xl:sticky 2xl:top-4 2xl:order-none 2xl:flex 2xl:flex-col 2xl:gap-5 2xl:self-start">
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <Eyebrow>{t('desktop.models.rail.resources')}</Eyebrow>
          <Btn variant="ghost" size="sm" onClick={onRedetect} aria-label={t('desktop.models.rail.redetect')} title={t('desktop.models.rail.redetect')}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          </Btn>
        </div>
        {resources ? (
          <>
            {memoryMeter(t, unified ? t('desktop.models.rail.unified') : t('desktop.models.rail.ram'), resources.ram_total_bytes, resources.ram_available_bytes, unified ? resources.engine_rss_bytes : null)}
            {resources.vram_total_bytes != null && resources.vram_free_bytes != null
              ? memoryMeter(t, 'VRAM', resources.vram_total_bytes, resources.vram_free_bytes, resources.engine_rss_bytes)
              : null}
            {hardware ? (
              <div className="flex items-baseline justify-between text-xs">
                <span className="text-muted-foreground">{t('desktop.models.rail.disk')}</span>
                <span className="tabular-nums">{t('desktop.models.rail.free', { size: formatBytes(hardware.disk_free_bytes) })}</span>
              </div>
            ) : null}
            <p className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-primary" />{t('desktop.models.rail.engineUse')}</span>
              <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-muted-foreground/40" />{t('desktop.models.rail.otherUse')}</span>
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">{t('desktop.models.rail.loading')}</p>
        )}
      </section>

      <section className="flex flex-col gap-2 border-t border-border pt-4 md:border-l md:border-t-0 md:pl-6 md:pt-0 2xl:border-l-0 2xl:border-t 2xl:pl-0 2xl:pt-4">
        <Eyebrow>{t('desktop.models.rail.engine')}</Eyebrow>
        {engine && !engine.found ? (
          <div className="flex flex-col gap-2 text-xs">
            <p className="flex items-center gap-2 font-medium"><Dot tone="bad" />{t('desktop.models.rail.engineMissing')}</p>
            <p className="text-muted-foreground">{t('desktop.models.rail.engineHelp')}</p>
            <Btn size="sm" variant="primary" onClick={goEngines}>{t('desktop.models.rail.installEngine')}</Btn>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 text-xs">
            <p className="flex items-center gap-2">
              <Dot tone={runtime ? STATE_TONE[runtime.state] : 'neutral'} />
              <span className="font-medium">{t(`desktop.models.runtime.${runtime?.state ?? 'stopped'}`)}</span>
              {runtime?.state === 'ready' && runtime.port ? <Badge>:{runtime.port}</Badge> : null}
            </p>
            {engine?.path ? <p className="flex items-center gap-1.5 break-all text-muted-foreground"><TerminalSquare className="h-3.5 w-3.5 shrink-0" aria-hidden />{engine.path}</p> : null}
          </div>
        )}
      </section>

      {hardware ? (
        <section className="flex flex-col gap-2 border-t border-border pt-4 md:border-l md:border-t-0 md:pl-6 md:pt-0 2xl:border-l-0 2xl:border-t 2xl:pl-0 2xl:pt-4">
          <Eyebrow>{t('desktop.models.rail.computer')}</Eyebrow>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">CPU</dt>
            <dd className="text-right">{hardware.cpu_name}{hardware.physical_cores ? ` · ${t('desktop.models.rail.cores', { n: hardware.physical_cores })}` : ''}</dd>
            <dt className="text-muted-foreground">{t('desktop.models.rail.graphics')}</dt>
            <dd className="text-right">{gpu ? `${gpu.name}${gpu.vram_total_bytes ? ` · ${formatBytes(gpu.vram_total_bytes)}` : ''}` : t('desktop.models.rail.noGpu')}</dd>
            <dt className="text-muted-foreground">{t('desktop.models.rail.backend')}</dt>
            <dd className="text-right"><Badge tone="info"><Cpu className="h-3 w-3" aria-hidden />{hardware.backend.toUpperCase()}</Badge></dd>
            <dt className="text-muted-foreground">{t('desktop.models.rail.finetune')}</dt>
            <dd className="text-right">{hardware.finetune.eligible ? <Badge tone="good">{t('desktop.models.rail.yes')}</Badge> : <Badge>{t('desktop.models.rail.no')}</Badge>}</dd>
          </dl>
          {hardware.warnings.map((w) => (
            <p key={w} className="rounded-md bg-warning/10 px-2 py-1.5 text-[11px] text-warning">{t(`desktop.models.warn.${w}`)}</p>
          ))}
        </section>
      ) : null}
    </aside>
  )
}
