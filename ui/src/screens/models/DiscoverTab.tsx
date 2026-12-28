/**
 * "Discover" tab: choose and download models.
 *
 * Role: two lists. "Recommended" is AION's catalog, ordered by how well each model fits this computer: every row
 * offers the version recommended here and opens to all of them. "All of Hugging Face" is `HfBrowser`. Downloads
 * show their progress in place (pause, resume, cancel). A model whose license asks for it is downloaded only
 * after the user accepts; the shell enforces it. Used by: ModelsSection.
 */
import { useMemo, useState } from 'react'
import { ChevronDown, Download, Pause, Play, Plus, Scale, Trash2, X } from 'lucide-react'

import { cn } from '@/lib/cn'
import {
  ENGINE_NAME, formatBytes, modelsApi, type CatalogEntry, type DownloadProgress, type Fit, type QuantAssessment,
} from '../../backend/models/api'
import { AddModel } from './AddModel'
import { FIT_TONE } from './fit'
import { HfBrowser } from './HfBrowser'
import { sortRows, type SortOrder } from './listSort'
import { ModelRow, VersionTable } from './ModelRow'
import type { ModelsData } from './useModels'
import { Badge, Bar, Btn, Capabilities, Confirm, Facts, Notice, Pick, SearchField, Status, Tabs, type T } from './ui'

/** Best first. */
const FIT_RANK: Record<Fit, number> = { good: 0, slow: 1, not_suitable: 2 }
const FILTERS = ['all', 'fits', 'installed', 'tools', 'reasoning'] as const
type Filter = (typeof FILTERS)[number]

/** The version recommended for this computer (or none when nothing fits). */
const chosenOf = (e: CatalogEntry): QuantAssessment | undefined => e.recommendation.quants.find((q) => q.quant_id === e.recommendation.chosen_quant)

const ORDERS: SortOrder<CatalogEntry>[] = [
  { id: 'fit', by: (e) => FIT_RANK[e.recommendation.fit], dir: 'asc' },
  { id: 'name', by: (e) => e.name, dir: 'asc' },
  { id: 'speed', by: (e) => chosenOf(e)?.est_tokens_per_s, dir: 'desc' },
  { id: 'size', by: (e) => chosenOf(e)?.size_bytes, dir: 'asc' },
]

/** Progress of a download under way, with its controls. */
export function Progress({ p, onResume, t }: { p: DownloadProgress; onResume?: () => void; t: T }) {
  return (
    <div className="ml-auto w-44">
      <Bar value={p.total_bytes ? p.downloaded_bytes / p.total_bytes : 0} />
      <div className="mt-1 flex items-center justify-between gap-1 text-xs tabular-nums text-muted-foreground">
        <span className="whitespace-nowrap">{p.state === 'verifying' ? t('desktop.models.verifying') : `${formatBytes(p.downloaded_bytes)} / ${formatBytes(p.total_bytes)}`}</span>
        <span className="flex">
          {p.state === 'downloading' ? (
            <Btn size="icon" variant="ghost" className="h-7 w-7" aria-label={t('desktop.models.pause')} title={t('desktop.models.pause')} onClick={() => void modelsApi.downloadPause(p.model_id, p.quant_id)}><Pause className="h-3.5 w-3.5" aria-hidden /></Btn>
          ) : null}
          {p.state === 'paused' && onResume ? (
            <Btn size="icon" variant="ghost" className="h-7 w-7 text-foreground" aria-label={t('desktop.models.resume')} title={t('desktop.models.resume')} onClick={onResume}><Play className="h-3.5 w-3.5" aria-hidden /></Btn>
          ) : null}
          {p.state === 'downloading' || p.state === 'paused' ? (
            <Btn size="icon" variant="ghost" className="h-7 w-7" aria-label={t('desktop.models.cancel')} title={t('desktop.models.cancel')} onClick={() => void modelsApi.downloadCancel(p.model_id, p.quant_id)}><X className="h-3.5 w-3.5" aria-hidden /></Btn>
          ) : null}
        </span>
      </div>
    </div>
  )
}

/** A version of a model, for the actions that need both. */
interface Version {
  e: CatalogEntry
  q: QuantAssessment
}

/** The action of one version: download, progress, or installed (with delete). */
function VersionAction({ v, data, onDownload, onDelete, t }: { v: Version; data: ModelsData; onDownload: (v: Version, accepted?: boolean) => void; onDelete: (v: Version) => void; t: T }) {
  const { e, q } = v
  const live = data.downloads[`${e.id}/${q.quant_id}`]
  if (q.installed) {
    return (
      <span className="inline-flex items-center gap-1">
        <Status tone="good">{t('desktop.models.installed')}</Status>
        <Btn size="icon" variant="ghost" aria-label={`${t('desktop.models.delete')} ${e.name} ${q.quant_id}`} title={t('desktop.models.delete')} onClick={() => onDelete(v)}>
          <Trash2 className="h-4 w-4" aria-hidden />
        </Btn>
      </span>
    )
  }
  // Resuming needs no new consent to the license: it was given when the download started.
  if (live && ['downloading', 'paused', 'verifying'].includes(live.state)) return <Progress p={live} t={t} onResume={() => onDownload(v, true)} />
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Btn size="sm" disabled={!q.fits} onClick={() => onDownload(v)}><Download className="h-4 w-4" aria-hidden />{t('desktop.models.download')}</Btn>
      {live?.state === 'failed' ? <span role="alert" className="max-w-52 text-right text-xs text-destructive dark:text-red-400">{live.error}</span> : null}
    </span>
  )
}

/** Asks to accept the license of a model before its download. */
export function LicenseDialog({ model, license, onAccept, onClose, t }: { model: string; license: string; onAccept: () => void; onClose: () => void; t: T }) {
  return (
    <Confirm
      icon={<Scale className="h-5 w-5" aria-hidden />}
      title={t('desktop.models.license.title')}
      body={t('desktop.models.license.body', { model, license })}
      confirm={t('desktop.models.license.accept')}
      cancel={t('desktop.models.license.dismiss')}
      onConfirm={onAccept}
      onClose={onClose}
    />
  )
}

/** The catalog recommended by AION, plus the models the user added. */
function Catalog({ data, t }: { data: ModelsData; t: T }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [order, setOrder] = useState('fit')
  const [open, setOpen] = useState<string | null>(null)
  const [licensing, setLicensing] = useState<Version | null>(null)
  const [deleting, setDeleting] = useState<Version | null>(null)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const rows = (data.catalog ?? []).filter((e) => {
      if (q && !`${e.name} ${e.developer} ${e.id}`.toLowerCase().includes(q)) return false
      switch (filter) {
        case 'fits': return e.recommendation.fit !== 'not_suitable'
        case 'installed': return e.recommendation.quants.some((x) => x.installed)
        case 'tools': return e.capabilities.includes('tools')
        case 'reasoning': return e.capabilities.includes('reasoning')
        default: return true
      }
    })
    return sortRows(rows, ORDERS, order)
  }, [data.catalog, query, filter, order])

  const download = ({ e, q }: Version, accepted = false) => {
    // The shell checks the acceptance again: the dialog only collects the user's consent.
    if (e.license.requires_acceptance && !accepted) setLicensing({ e, q })
    else void modelsApi.downloadStart(e.id, q.quant_id, accepted).then(data.reload)
  }
  const action = (v: Version) => <VersionAction v={v} data={data} t={t} onDownload={download} onDelete={setDeleting} />

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <SearchField value={query} onChange={setQuery} label={t('desktop.models.search')} />
        <Pick className="w-44" label={t('desktop.models.filters')} value={filter} onChange={(v) => setFilter(v as Filter)} options={FILTERS.map((f) => ({ value: f, label: t(`desktop.models.filter.${f}`) }))} />
        <Pick className="w-44" label={t('desktop.models.sort.label')} value={order} onChange={setOrder} options={ORDERS.map((o) => ({ value: o.id, label: t(`desktop.models.sort.${o.id}`) }))} />
      </div>

      {data.catalog === null ? (
        <p className="mt-6 text-sm text-muted-foreground">{t('desktop.models.loading')}</p>
      ) : shown.length === 0 ? (
        <p className="st-panel mt-4 px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.models.noResults')}</p>
      ) : (
        <div className="st-panel mt-4">
          {shown.map((e) => {
            const chosen = chosenOf(e)
            const { fit, quants, chosen_quant } = e.recommendation
            const expanded = open === e.id
            return (
              <ModelRow
                key={e.id}
                developer={e.developer}
                name={e.name}
                marks={
                  <>
                    <Capabilities of={e.capabilities} t={t} />
                    {e.custom ? <Badge>{t('desktop.models.custom')}</Badge> : null}
                  </>
                }
                facts={
                  <Facts
                    items={[
                      e.developer,
                      `${e.total_params_b}B${e.active_params_b < e.total_params_b ? ` (${e.active_params_b}B ${t('desktop.models.active')})` : ''}`,
                      ENGINE_NAME[e.engine],
                      e.license.id,
                    ]}
                  />
                }
                actions={
                  <div className="flex items-center gap-1">
                    {chosen ? action({ e, q: chosen }) : null}
                    <Btn
                      size="icon"
                      variant="ghost"
                      aria-expanded={expanded}
                      aria-label={`${t('desktop.models.versions')} ${e.name}`}
                      title={t('desktop.models.versions')}
                      onClick={() => setOpen(expanded ? null : e.id)}
                    >
                      <ChevronDown className={cn('h-5 w-5 transition-transform', expanded && 'rotate-180')} aria-hidden />
                    </Btn>
                  </div>
                }
                detail={
                  expanded ? (
                    <>
                      <VersionTable quants={quants} chosen={chosen_quant} t={t} action={(q) => action({ e, q })} />
                      {e.arch_estimated ? <p className="mt-3 text-xs text-muted-foreground">{t('desktop.models.archEstimated')}</p> : null}
                      {e.custom ? (
                        <Btn size="sm" variant="danger" className="-ml-3 mt-2" onClick={() => void modelsApi.customRemove(e.id).then(data.reload)}>
                          <Trash2 className="h-4 w-4" aria-hidden />{t('desktop.models.removeCustom')}
                        </Btn>
                      ) : null}
                    </>
                  ) : null
                }
              >
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[0.93em] tabular-nums">
                  <Status tone={FIT_TONE[fit]}>
                    {chosen ? t(`desktop.models.fit.${fit}`) : t(quants.every((q) => q.blocked_by === 'disk') ? 'desktop.models.blocked.disk' : 'desktop.models.blocked.memory')}
                  </Status>
                  {chosen ? (
                    <span className="text-muted-foreground">
                      {chosen.quant_id} · {formatBytes(chosen.size_bytes)}{chosen.est_tokens_per_s ? ` · ~${Math.round(chosen.est_tokens_per_s)} t/s` : ''}
                    </span>
                  ) : null}
                </p>
              </ModelRow>
            )
          })}
        </div>
      )}

      {licensing ? (
        <LicenseDialog t={t} model={licensing.e.name} license={licensing.e.license.id} onClose={() => setLicensing(null)} onAccept={() => { download(licensing, true); setLicensing(null) }} />
      ) : null}
      {deleting ? (
        <Confirm
          danger
          icon={<Trash2 className="h-5 w-5" aria-hidden />}
          title={t('desktop.models.deleteTitle')}
          body={t('desktop.models.deleteBody', { model: `${deleting.e.name} ${deleting.q.quant_id}`, size: formatBytes(deleting.q.size_bytes) })}
          confirm={t('desktop.models.delete')}
          cancel={t('desktop.models.cancel')}
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            void modelsApi.remove(deleting.e.id, deleting.q.quant_id).then(data.reload)
            setDeleting(null)
          }}
        />
      ) : null}
    </>
  )
}

export function DiscoverTab({ data, t }: { data: ModelsData; t: T }) {
  const [source, setSource] = useState<'curated' | 'hf'>('curated')
  const [adding, setAdding] = useState(false)
  const { hardware } = data
  const gpu = hardware?.gpus[0]

  return (
    <>
      {/* The verdicts of the lists depend on it. */}
      {hardware ? (
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t('desktop.models.computer', {
            specs: [
              gpu?.unified ? hardware.cpu_name : [hardware.cpu_name, gpu && `${gpu.name}${gpu.vram_total_bytes ? ` (${formatBytes(gpu.vram_total_bytes)})` : ''}`].filter(Boolean).join(' + '),
              t('desktop.models.computerMemory', { size: formatBytes(hardware.ram_total_bytes) }),
              t('desktop.models.stage.disk', { size: formatBytes(hardware.disk_free_bytes) }),
            ].join(', '),
          })}
        </p>
      ) : null}
      {hardware?.warnings.map((w) => <Notice key={w} tone="warn" className="mt-3">{t(`desktop.models.warn.${w}`)}</Notice>)}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <Tabs label={t('desktop.models.source.label')} value={source} onChange={setSource} tabs={(['curated', 'hf'] as const).map((id) => ({ id, label: t(`desktop.models.source.${id}`) }))} />
        <Btn variant="ghost" onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden />{t('desktop.models.add.button')}</Btn>
      </div>
      {source === 'hf' ? <HfBrowser data={data} t={t} /> : <Catalog data={data} t={t} />}
      {adding ? <AddModel t={t} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); data.reload() }} /> : null}
    </>
  )
}
