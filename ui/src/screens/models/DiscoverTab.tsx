/**
 * "Discover" tab: the whole catalog, ordered by how well each model fits this computer.
 *
 * Role: choose and download models. A toolbar filters and searches; every row shows the fit
 * badge, the recommended quantization with size/context/speed, and expands to the full ladder
 * of quantizations (so the user can pick a bigger or smaller one than recommended). Downloads
 * show progress inline (pause / resume / cancel). The license dialog collects acceptance for
 * models that need it; the shell enforces it. Used by: ModelsPage.
 */
import { useMemo, useState } from 'react'
import { Download, HardDrive, Pause, Play, Plus, Search, Trash2, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import {
  formatBytes, formatContext, modelsApi, type CatalogEntry, type DownloadProgress, type Fit, type QuantAssessment,
} from '../../backend/models/api'
import { useDesktopT } from '../../i18n/desktop'
import { AddModel } from './AddModel'
import { HfBrowser } from './HfBrowser'
import type { ModelsData } from './useModels'
import { DataTable } from './DataTable'
import type { Column } from './tableSort'
import { Badge, Btn, EngineBadge, type Tone } from './ui'

type T = ReturnType<typeof useDesktopT>

const FIT_TONE: Record<Fit, Tone> = { good: 'good', slow: 'warn', not_suitable: 'bad' }
type Filter = 'all' | 'fits' | 'installed' | 'tools' | 'reasoning'
const FILTERS: Filter[] = ['all', 'fits', 'installed', 'tools', 'reasoning']

/** Inline progress bar with controls. */
export function Progress({ p, t }: { p: DownloadProgress; t: T }) {
  const pct = p.total_bytes ? Math.min(100, (p.downloaded_bytes / p.total_bytes) * 100) : 0
  return (
    <div className="flex min-w-[11rem] flex-col gap-1">
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground tabular-nums">
        <span>{p.state === 'verifying' ? t('desktop.models.verifying') : `${formatBytes(p.downloaded_bytes)} / ${formatBytes(p.total_bytes)}`}</span>
        <span className="flex items-center">
          {p.state === 'downloading' ? (
            <Btn size="sm" variant="ghost" className="h-6 px-1.5" aria-label={t('desktop.models.pause')} onClick={() => void modelsApi.downloadPause(p.model_id, p.quant_id)}><Pause className="h-3 w-3" aria-hidden /></Btn>
          ) : null}
          {p.state === 'downloading' || p.state === 'paused' ? (
            <Btn size="sm" variant="ghost" className="h-6 px-1.5" aria-label={t('desktop.models.cancel')} onClick={() => void modelsApi.downloadCancel(p.model_id, p.quant_id)}><X className="h-3 w-3" aria-hidden /></Btn>
          ) : null}
        </span>
      </div>
    </div>
  )
}

/** Action cell for one quant: download / progress / installed + delete. */
/** `emphasis` marks the recommended download (brand-coloured); other versions use a quiet button. */
function QuantAction({ e, q, data, t, onLicense, emphasis = false }: { e: CatalogEntry; q: QuantAssessment; data: ModelsData; t: T; onLicense: (e: CatalogEntry, quant: string) => void; emphasis?: boolean }) {
  const live = data.downloads[`${e.id}/${q.quant_id}`]
  const active = live && ['downloading', 'paused', 'verifying'].includes(live.state)
  if (q.installed) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Badge tone="good"><HardDrive className="h-3 w-3" aria-hidden />{t('desktop.models.installed')}</Badge>
        <Btn size="sm" variant="danger" className="h-7 px-2" aria-label={t('desktop.models.delete')} title={t('desktop.models.delete')} onClick={() => void modelsApi.remove(e.id, q.quant_id).then(data.reload)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </Btn>
      </span>
    )
  }
  if (active && live) {
    return live.state === 'paused' ? (
      <span className="inline-flex items-center gap-2">
        <Btn size="sm" variant="primary" onClick={() => start(e, q.quant_id, data, onLicense)}><Play className="h-3.5 w-3.5" aria-hidden />{t('desktop.models.resume')}</Btn>
        <Progress p={live} t={t} />
      </span>
    ) : <Progress p={live} t={t} />
  }
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Btn size="sm" variant={emphasis ? 'primary' : 'secondary'} disabled={!q.fits} onClick={() => start(e, q.quant_id, data, onLicense)}>
        <Download className="h-3.5 w-3.5" aria-hidden />{t('desktop.models.download')}
      </Btn>
      {live?.state === 'failed' ? <span role="alert" className="max-w-[16rem] text-right text-[11px] text-destructive">{live.error}</span> : null}
    </span>
  )
}

/** Starts a download, asking for license acceptance first when the model requires it. */
function start(e: CatalogEntry, quant: string, data: ModelsData, onLicense: (e: CatalogEntry, quant: string) => void) {
  if (e.license.requires_acceptance) onLicense(e, quant)
  else void modelsApi.downloadStart(e.id, quant, false).then(data.reload)
}

/** Table with every quantization of one model. */
function Ladder({ e, data, t, onLicense }: { e: CatalogEntry; data: ModelsData; t: T; onLicense: (e: CatalogEntry, quant: string) => void }) {
  const chosen = e.recommendation.chosen_quant
  return (
    <div className="overflow-x-auto border-t border-border/60 bg-muted/30 px-4 py-3">
      <table className="w-full text-xs tabular-nums">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.quant')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.size')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.context')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.where')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.speed')}</th>
            <th className="py-1 text-right font-medium" />
          </tr>
        </thead>
        <tbody>
          {e.recommendation.quants.map((q) => (
            <tr key={q.quant_id} className={cn('border-t border-border/40', !q.fits && !q.installed && 'text-muted-foreground')}>
              <td className="py-2 pr-3 font-medium">
                {q.quant_id} {q.quant_id === chosen ? <Badge tone="info" className="ml-1">{t('desktop.models.recommended')}</Badge> : null}
              </td>
              <td className="py-2 pr-3">{formatBytes(q.size_bytes)}</td>
              <td className="py-2 pr-3">{q.context_tokens ? formatContext(q.context_tokens) : '–'}</td>
              <td className="py-2 pr-3">{q.placement ? t(`desktop.models.placement.${q.placement}`) : q.blocked_by ? t(`desktop.models.blocked.${q.blocked_by}`) : '–'}</td>
              <td className="py-2 pr-3">{q.est_tokens_per_s ? `~${Math.round(q.est_tokens_per_s)} t/s` : '–'}</td>
              <td className="py-2 text-right"><QuantAction e={e} q={q} data={data} t={t} onLicense={onLicense} emphasis={q.quant_id === chosen} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      {e.custom ? (
        <div className="mt-2 flex justify-end">
          <Btn size="sm" variant="danger" onClick={() => void modelsApi.customRemove(e.id).then(data.reload)}><Trash2 className="h-3.5 w-3.5" aria-hidden />{t('desktop.models.removeCustom')}</Btn>
        </div>
      ) : null}
    </div>
  )
}

/** Order of the fit badges when sorting: best first. */
const FIT_RANK: Record<Fit, number> = { good: 0, slow: 1, not_suitable: 2 }

/** The version recommended for this computer (or none when nothing fits). */
const chosenOf = (e: CatalogEntry): QuantAssessment | undefined => e.recommendation.quants.find((q) => q.quant_id === e.recommendation.chosen_quant)

/** Columns of the recommended-models table. The action cell downloads the recommended version. */
function columnsFor(t: T, data: ModelsData, onLicense: (e: CatalogEntry, quant: string) => void): Column<CatalogEntry>[] {
  return [
    {
      id: 'name', header: t('desktop.models.col.model'), sort: (e) => e.name,
      render: (e) => (
        <div className="min-w-[10rem]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{e.name}</span>
            {e.custom ? <Badge>{t('desktop.models.custom')}</Badge> : null}
            {e.capabilities.includes('tools') ? <Badge tone="info">{t('desktop.models.cap.tools')}</Badge> : null}
            {e.capabilities.includes('reasoning') ? <Badge tone="info">{t('desktop.models.cap.reasoning')}</Badge> : null}
          </div>
          <div className="text-xs text-muted-foreground">{e.developer} · {e.license.id}</div>
        </div>
      ),
    },
    { id: 'engine', header: t('desktop.models.col.engine'), sort: (e) => e.engine, render: (e) => <EngineBadge engine={e.engine} /> },
    {
      id: 'params', priority: 'low', header: t('desktop.models.col.params'), sort: (e) => e.total_params_b, align: 'right',
      render: (e) => <>{e.total_params_b}B{e.active_params_b < e.total_params_b ? <span className="block text-[11px] text-muted-foreground">{e.active_params_b}B {t('desktop.models.active')}</span> : null}</>,
    },
    { id: 'fit', header: t('desktop.models.col.fit'), sort: (e) => FIT_RANK[e.recommendation.fit], render: (e) => <Badge tone={FIT_TONE[e.recommendation.fit]}>{t(`desktop.models.fit.${e.recommendation.fit}`)}</Badge> },
    { id: 'quant', priority: 'mid', header: t('desktop.models.col.quant'), sort: (e) => chosenOf(e)?.quant_id, render: (e) => chosenOf(e)?.quant_id ?? '–' },
    { id: 'size', priority: 'low', header: t('desktop.models.col.size'), sort: (e) => chosenOf(e)?.size_bytes, align: 'right', render: (e) => { const c = chosenOf(e); return c ? formatBytes(c.size_bytes) : '–' } },
    { id: 'context', priority: 'low', header: t('desktop.models.col.context'), sort: (e) => chosenOf(e)?.context_tokens, align: 'right', render: (e) => { const c = chosenOf(e); return c?.context_tokens ? formatContext(c.context_tokens) : '–' } },
    { id: 'speed', priority: 'mid', header: t('desktop.models.col.speed'), sort: (e) => chosenOf(e)?.est_tokens_per_s, align: 'right', render: (e) => { const c = chosenOf(e); return c?.est_tokens_per_s ? `~${Math.round(c.est_tokens_per_s)} t/s` : '–' } },
    {
      id: 'actions', header: '', className: 'text-right',
      render: (e) => {
        const c = chosenOf(e)
        if (!c) return <span className="text-xs text-muted-foreground">{t(e.recommendation.quants.every((q) => q.blocked_by === 'disk') ? 'desktop.models.blocked.disk' : 'desktop.models.blocked.memory')}</span>
        return <QuantAction e={e} q={c} data={data} t={t} onLicense={onLicense} emphasis />
      },
    },
  ]
}

export function DiscoverTab({ data, t }: { data: ModelsData; t: T }) {
  const [source, setSource] = useState<'curated' | 'hf'>('curated')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState<{ e: CatalogEntry; quant: string } | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const columns = useMemo(() => columnsFor(t, data, (en, quant) => setPending({ e: en, quant })), [t, data])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (data.catalog ?? []).filter((e) => {
      if (q && !`${e.name} ${e.developer} ${e.id}`.toLowerCase().includes(q)) return false
      switch (filter) {
        case 'fits': return e.recommendation.fit !== 'not_suitable'
        case 'installed': return e.recommendation.quants.some((x) => x.installed)
        case 'tools': return e.capabilities.includes('tools')
        case 'reasoning': return e.capabilities.includes('reasoning')
        default: return true
      }
    })
  }, [data.catalog, query, filter])

  const switcher = (
    <div role="group" aria-label={t('desktop.models.source.label')} className="inline-flex self-start rounded-lg border border-border p-0.5">
      {(['curated', 'hf'] as const).map((id) => (
        <button key={id} type="button" aria-pressed={source === id} onClick={() => setSource(id)}
          className={cn('focus-ring rounded-md px-3 py-1 text-xs font-medium transition', source === id ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground hover:text-foreground')}>
          {t(`desktop.models.source.${id}`)}
        </button>
      ))}
    </div>
  )
  if (source === 'hf') {
    return (
      <div className="flex flex-col gap-4">
        {switcher}
        <HfBrowser data={data} t={t} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {switcher}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            placeholder={t('desktop.models.search')}
            aria-label={t('desktop.models.search')}
            className="focus-ring h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm"
          />
        </div>
        <Btn onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden />{t('desktop.models.add.button')}</Btn>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('desktop.models.filters')}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={cn('focus-ring rounded-full border px-3 py-1 text-xs font-medium transition', filter === f ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-muted')}
          >
            {t(`desktop.models.filter.${f}`)}
          </button>
        ))}
      </div>

      {data.catalog === null ? (
        <p className="text-sm text-muted-foreground">{t('desktop.models.loading')}</p>
      ) : shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.models.noResults')}</p>
      ) : (
        <DataTable
          label={t('desktop.models.catalogTable')}
          rows={shown}
          columns={columns}
          rowKey={(e) => e.id}
          rowLabel={(e) => e.name}
          initialSort={{ column: 'fit', dir: 'asc' }}
          expanded={open}
          onToggle={(k) => setOpen((p) => {
            const n = new Set(p)
            if (n.has(k)) n.delete(k)
            else n.add(k)
            return n
          })}
          renderExpanded={(e) => <Ladder e={e} data={data} t={t} onLicense={(en, quant) => setPending({ e: en, quant })} />}
        />
      )}

      {adding ? <AddModel t={t} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); data.reload() }} /> : null}
      {pending ? (
        <div role="dialog" aria-modal="true" aria-label={t('desktop.models.license.title')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl">
            <h3 className="text-base font-semibold">{t('desktop.models.license.title')}</h3>
            <p className="mt-2 text-sm">{t('desktop.models.license.body', { model: pending.e.name, license: pending.e.license.id })}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" onClick={() => setPending(null)}>{t('desktop.models.license.dismiss')}</Btn>
              <Btn variant="primary" onClick={() => {
                // The shell re-checks this flag: the dialog only collects the user's consent.
                void modelsApi.downloadStart(pending.e.id, pending.quant, true).then(data.reload)
                setPending(null)
              }}>{t('desktop.models.license.accept')}</Btn>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
