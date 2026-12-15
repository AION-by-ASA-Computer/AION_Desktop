/**
 * "Local models" section of the Models screen: hardware card, recommended catalog and downloads.
 *
 * Role: UI for docs/architettura.md "Modelli locali: schermate" (Hardware, Catalogo, Download).
 * It never decides anything: fit badges, recommended quant, speed and context come from the
 * shell (`models_catalog`), downloads are controlled through `models_download_*` and progress
 * arrives as the `models://download` event (no polling). Rendered by `Models.tsx`.
 */
import { useCallback, useEffect, useState } from 'react'
import { Download, HardDrive, Pause, Play, RefreshCw, Trash2, X } from 'lucide-react'
import {
  formatBytes,
  formatContext,
  modelsApi,
  type CatalogEntry,
  type DownloadProgress,
  type Hardware,
  type QuantAssessment,
} from '../backend/models/api'
import { useDesktopT } from '../i18n/desktop'

type T = ReturnType<typeof useDesktopT>

/** Badge colours per fit class. */
const FIT_STYLE = {
  good: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  slow: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  not_suitable: 'bg-red-500/15 text-red-700 dark:text-red-300',
} as const

/** Card with what the PC offers: memory, graphics, disk, engine, fine-tuning. */
function HardwareCard({ hw, t, onRefresh }: { hw: Hardware; t: T; onRefresh: () => void }) {
  const gpu = hw.gpus[0]
  const memory = gpu?.unified
    ? `${formatBytes(hw.ram_total_bytes)} (${t('desktop.models.local.unified')})`
    : formatBytes(hw.ram_total_bytes)
  return (
    <section className="rounded-2xl border border-border bg-card/60 p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">{t('desktop.models.local.hardware')}</h2>
        <button type="button" onClick={onRefresh} className="focus-ring inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          {t('desktop.models.local.refresh')}
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">CPU</dt>
        <dd>
          {hw.cpu_name}
          {hw.physical_cores ? ` · ${t('desktop.models.local.cores', { n: hw.physical_cores })}` : ''}
        </dd>
        <dt className="text-muted-foreground">{t('desktop.models.local.ram')}</dt>
        <dd>{memory}</dd>
        <dt className="text-muted-foreground">{t('desktop.models.local.gpu')}</dt>
        <dd>
          {gpu
            ? `${gpu.name}${gpu.vram_total_bytes ? ` · ${formatBytes(gpu.vram_total_bytes)} VRAM` : ''}`
            : t('desktop.models.local.noGpu')}
        </dd>
        <dt className="text-muted-foreground">{t('desktop.models.local.disk')}</dt>
        <dd>{formatBytes(hw.disk_free_bytes)}</dd>
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        {t('desktop.models.local.backend', { backend: hw.backend.toUpperCase() })} ·{' '}
        {hw.finetune.eligible ? t('desktop.models.local.finetuneYes') : t('desktop.models.local.finetuneNo')}
      </p>
      {hw.warnings.map((w) => (
        <p key={w} className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          {t(`desktop.models.local.warn_${w}`)}
        </p>
      ))}
    </section>
  )
}

/** Download progress bar with pause/resume/cancel for one quant. */
function ProgressRow({ p, t, entry }: { p: DownloadProgress; t: T; entry: CatalogEntry }) {
  const pct = p.total_bytes ? Math.min(100, (p.downloaded_bytes / p.total_bytes) * 100) : 0
  return (
    <div className="mt-2">
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {p.state === 'verifying'
            ? t('desktop.models.local.verifying')
            : `${formatBytes(p.downloaded_bytes)} / ${formatBytes(p.total_bytes)}`}
        </span>
        {p.state === 'downloading' ? (
          <button type="button" className="focus-ring inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted" onClick={() => void modelsApi.downloadPause(entry.id, p.quant_id)}>
            <Pause className="h-3 w-3" aria-hidden />
            {t('desktop.models.local.pause')}
          </button>
        ) : null}
        {p.state === 'downloading' || p.state === 'paused' ? (
          <button type="button" className="focus-ring inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted" onClick={() => void modelsApi.downloadCancel(entry.id, p.quant_id)}>
            <X className="h-3 w-3" aria-hidden />
            {t('desktop.models.local.cancel')}
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** One catalog row: facts, fit badge, recommended quant and the download controls. */
function ModelCard({
  entry,
  progress,
  t,
  onAction,
  onAskLicense,
}: {
  entry: CatalogEntry
  progress: Record<string, DownloadProgress>
  t: T
  onAction: () => void
  onAskLicense: (entry: CatalogEntry, quantId: string) => void
}) {
  const rec = entry.recommendation
  const chosen: QuantAssessment | undefined = rec.quants.find((q) => q.quant_id === rec.chosen_quant)
  const installed = rec.quants.filter((q) => q.installed)
  const live = chosen ? progress[`${entry.id}/${chosen.quant_id}`] : undefined
  const active = live && (live.state === 'downloading' || live.state === 'paused' || live.state === 'verifying')

  const start = (quantId: string) => {
    if (entry.license.requires_acceptance) onAskLicense(entry, quantId)
    else void modelsApi.downloadStart(entry.id, quantId, false).then(onAction)
  }

  return (
    <li className="rounded-2xl border border-border bg-card/60 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{entry.name}</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${FIT_STYLE[rec.fit]}`}>
          {t(`desktop.models.local.fit_${rec.fit}`)}
        </span>
        {entry.capabilities.includes('tools') ? <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{t('desktop.models.local.tools')}</span> : null}
        {entry.capabilities.includes('reasoning') ? <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{t('desktop.models.local.reasoning')}</span> : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {entry.developer} · {entry.total_params_b}B
        {entry.active_params_b < entry.total_params_b ? ` (${entry.active_params_b}B active)` : ''} ·{' '}
        {t('desktop.models.local.license', { id: entry.license.id })} ·{' '}
        {entry.tool_tested ? t('desktop.models.local.toolsTested') : t('desktop.models.local.toolsUntested')}
      </p>

      {chosen ? (
        <p className="mt-2 text-sm">
          {t('desktop.models.local.chosen', { quant: chosen.quant_id })} · {formatBytes(chosen.size_bytes)}
          {chosen.context_tokens ? ` · ${t('desktop.models.local.context', { ctx: formatContext(chosen.context_tokens) })}` : ''}
          {chosen.placement ? ` · ${t(`desktop.models.local.placement_${chosen.placement}`)}` : ''}
          {' · '}
          {chosen.est_tokens_per_s
            ? t(chosen.speed_approximate ? 'desktop.models.local.speedApprox' : 'desktop.models.local.speed', { n: Math.round(chosen.est_tokens_per_s) })
            : t('desktop.models.local.noSpeed')}
        </p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          {rec.quants.every((q) => q.blocked_by === 'disk')
            ? t('desktop.models.local.blocked_disk')
            : t('desktop.models.local.blocked_memory')}
        </p>
      )}

      {active && live ? <ProgressRow p={live} t={t} entry={entry} /> : null}
      {live?.state === 'failed' ? (
        <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">
          {t('desktop.models.local.failed', { error: live.error ?? '' })}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {chosen && !chosen.installed && !active ? (
          <button type="button" onClick={() => start(chosen.quant_id)} className="focus-ring inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground">
            {live?.state === 'paused' ? <Play className="h-4 w-4" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
            {live?.state === 'paused' ? t('desktop.models.local.resume') : t('desktop.models.local.download')}
          </button>
        ) : null}
        {live?.state === 'paused' && chosen ? (
          <button type="button" onClick={() => start(chosen.quant_id)} className="focus-ring inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground">
            <Play className="h-4 w-4" aria-hidden />
            {t('desktop.models.local.resume')}
          </button>
        ) : null}
        {installed.map((q) => (
          <span key={q.quant_id} className="inline-flex items-center gap-1 rounded-xl bg-muted px-2.5 py-1 text-xs">
            <HardDrive className="h-3.5 w-3.5" aria-hidden />
            {t('desktop.models.local.installed')} · {q.quant_id}
            <button type="button" title={t('desktop.models.local.delete')} aria-label={t('desktop.models.local.delete')} className="focus-ring ml-1 rounded p-0.5 hover:bg-background" onClick={() => void modelsApi.remove(entry.id, q.quant_id).then(onAction)}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        ))}
      </div>
    </li>
  )
}

/** The whole local-models section. */
export default function LocalModels() {
  const t = useDesktopT()
  const [hw, setHw] = useState<Hardware | null>(null)
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Live progress, keyed by `model/quant`; fed by the status call and the event stream.
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({})
  // License the user is being asked to accept before a download can start.
  const [pending, setPending] = useState<{ entry: CatalogEntry; quantId: string } | null>(null)

  /** Reload hardware (optionally re-detecting) and the catalog with its recommendations. */
  const load = useCallback((refresh = false) => {
    Promise.all([modelsApi.hardware(refresh), modelsApi.catalog()])
      .then(([h, c]) => {
        setHw(h)
        setCatalog(c)
        setError(null)
      })
      .catch((e) => setError(String(e instanceof Error ? e.message : e)))
  }, [])

  useEffect(() => {
    load()
    void modelsApi.downloadStatus().then((list) =>
      setProgress(Object.fromEntries(list.map((p) => [`${p.model_id}/${p.quant_id}`, p]))),
    ).catch(() => undefined)
    // Subscribe to live progress; when a download ends, refresh so "Installed" appears.
    let unlisten: (() => void) | undefined
    let cancelled = false
    void modelsApi
      .onDownload((p) => {
        setProgress((prev) => ({ ...prev, [`${p.model_id}/${p.quant_id}`]: p }))
        if (p.state === 'done' || p.state === 'cancelled') load()
      })
      .then((u) => (cancelled ? u() : (unlisten = u)))
      .catch(() => undefined)
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [load])

  if (error) {
    return (
      <p role="alert" className="rounded-lg bg-muted px-3 py-2 text-sm">
        {t('desktop.models.local.error', { error })}
      </p>
    )
  }
  if (!hw || !catalog) return <p className="text-sm text-muted-foreground">{t('desktop.models.local.loading')}</p>

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('desktop.models.local.intro')}</p>
      <HardwareCard hw={hw} t={t} onRefresh={() => load(true)} />
      <ul className="flex flex-col gap-3">
        {catalog.map((entry) => (
          <ModelCard key={entry.id} entry={entry} progress={progress} t={t} onAction={() => load()} onAskLicense={(e, q) => setPending({ entry: e, quantId: q })} />
        ))}
      </ul>

      {pending ? (
        <div role="dialog" aria-modal="true" aria-label={t('desktop.models.local.acceptTitle')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl">
            <h3 className="text-base font-semibold">{t('desktop.models.local.acceptTitle')}</h3>
            <p className="mt-2 text-sm">
              {t('desktop.models.local.acceptBody', { model: pending.entry.name, license: pending.entry.license.id })}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="focus-ring rounded-xl px-3 py-1.5 text-sm hover:bg-muted" onClick={() => setPending(null)}>
                {t('desktop.models.local.dismiss')}
              </button>
              <button
                type="button"
                className="focus-ring rounded-xl bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
                onClick={() => {
                  // The shell re-checks this flag: the dialog only collects the user's consent.
                  void modelsApi.downloadStart(pending.entry.id, pending.quantId, true).then(() => load())
                  setPending(null)
                }}
              >
                {t('desktop.models.local.accept')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
