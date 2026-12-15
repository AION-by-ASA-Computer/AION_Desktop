/**
 * Hugging Face browser: every model on the Hub that AION can run, with how well it would run here.
 *
 * Role: the "find anything" half of Discover. Three families are listed, each served by its own
 * engine: GGUF (llama.cpp), MLX (oMLX, Apple Silicon) and Strata packs (Strata); the engine is
 * chosen from what the model needs, never by the user. A listing sorted by trending / downloads / likes /
 * recent, a name search and an "only what fits my computer" switch (the shell keeps scanning
 * pages until it has enough matches). Each card shows an *estimated* fit from the repository's
 * metadata; opening it asks the shell for the exact figures from the real files, and a version
 * can then be downloaded (the shell registers the model and starts the verified download).
 * Used by: DiscoverTab.
 */
import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2, Lock, Search } from 'lucide-react'
import { cn } from '@/lib/cn'
import {
  ENGINE_NAME, errorCode, formatBytes, formatContext, formatCount, modelsApi, type BrowsePage, type Fit, type HfAssessment, type HfCard, type Listing, type SortKey,
} from '../../backend/models/api'
import { useDesktopT } from '../../i18n/desktop'
import { Progress } from './DiscoverTab'
import type { ModelsData } from './useModels'
import { DataTable } from './DataTable'
import type { Column } from './tableSort'
import { Badge, Btn, EngineBadge, type Tone } from './ui'

type T = ReturnType<typeof useDesktopT>
const FIT_TONE: Record<Fit, Tone> = { good: 'good', slow: 'warn', not_suitable: 'bad' }
const SORTS: SortKey[] = ['trending', 'downloads', 'likes', 'recent']
const LISTINGS: Listing[] = ['gguf', 'mlx', 'strata']
/** Order of the fit badges when sorting: best first. */
const FIT_RANK: Record<Fit, number> = { good: 0, slow: 1, not_suitable: 2 }
type CapFilter = 'all' | 'tools' | 'reasoning'

/** Columns of the Hugging Face table. Sorting reorders the loaded rows; the sort chooser above picks what the Hub returns. */
function columnsFor(t: T): Column<HfCard>[] {
  return [
    {
      id: 'name', header: t('desktop.models.col.model'), sort: (c) => c.name,
      render: (c) => (
        <div className="min-w-[10rem]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="break-all font-medium">{c.name}</span>
            {c.gated ? <Badge tone="warn"><Lock className="h-3 w-3" aria-hidden />{t('desktop.models.add.gated')}</Badge> : null}
            {c.capabilities.includes('tools') ? <Badge tone="info">{t('desktop.models.cap.tools')}</Badge> : null}
            {c.capabilities.includes('reasoning') ? <Badge tone="info">{t('desktop.models.cap.reasoning')}</Badge> : null}
          </div>
          <div className="text-xs text-muted-foreground">{c.developer} · {c.license}</div>
        </div>
      ),
    },
    { id: 'engine', header: t('desktop.models.col.engine'), sort: (c) => c.engine, render: (c) => <EngineBadge engine={c.engine} /> },
    {
      id: 'params', priority: 'mid', header: t('desktop.models.col.params'), sort: (c) => c.params_b, align: 'right',
      render: (c) => <>{c.params_b}B{c.moe ? <span className="block text-[11px] text-muted-foreground">{c.active_params_b}B {t('desktop.models.active')}</span> : null}</>,
    },
    {
      id: 'fit', header: t('desktop.models.col.fit'), sort: (c) => (c.arch_supported ? FIT_RANK[c.estimate.fit] : 3),
      render: (c) => (c.arch_supported ? <Badge tone={FIT_TONE[c.estimate.fit]}>{t(`desktop.models.fit.${c.estimate.fit}`)}</Badge> : <Badge tone="warn">{t('desktop.models.hf.unsupported')}</Badge>),
    },
    {
      id: 'estimate', priority: 'low', header: t('desktop.models.col.estimate'), sort: (c) => c.estimate.size_bytes,
      render: (c) => (c.estimate.quant ? (
        <span className="text-xs tabular-nums"><span className="font-medium">{c.estimate.quant}</span> · {c.estimate.size_bytes ? formatBytes(c.estimate.size_bytes) : ''}{c.estimate.context_tokens ? ` · ${formatContext(c.estimate.context_tokens)}` : ''}</span>
      ) : <span className="text-xs text-muted-foreground">{t('desktop.models.blocked.memory')}</span>),
    },
    { id: 'speed', header: t('desktop.models.col.speed'), sort: (c) => c.estimate.tokens_per_s, align: 'right', render: (c) => (c.estimate.tokens_per_s ? `~${Math.round(c.estimate.tokens_per_s)} t/s` : '–') },
    { id: 'downloads', priority: 'mid', header: t('desktop.models.col.downloads'), sort: (c) => c.downloads, align: 'right', render: (c) => formatCount(c.downloads) },
    { id: 'likes', priority: 'low', header: t('desktop.models.col.likes'), sort: (c) => c.likes, align: 'right', render: (c) => formatCount(c.likes) },
    { id: 'updated', priority: 'low', header: t('desktop.models.col.updated'), sort: (c) => c.updated, render: (c) => c.updated.slice(0, 10) },
  ]
}

/** Exact versions of one repository, with download buttons. */
function Detail({ card, data, t }: { card: HfCard; data: ModelsData; t: T }) {
  const [a, setA] = useState<HfAssessment | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [accept, setAccept] = useState<string | null>(null)

  useEffect(() => {
    modelsApi.hfAssess(card.repo).then(setA).catch((e) => setErr(errorCode(e).text))
  }, [card.repo])

  /** Registers the file as a custom model, then starts its (verified) download. */
  const download = (quantId: string, acceptLicense: boolean) => {
    if (!a) return
    const file = a.files.find((f) => f.quant_id === quantId)
    if (!file) return
    setPending(quantId)
    setErr(null)
    modelsApi
      .customAddHf(card.repo, [file.path])
      // Strata fetches its own files when the model is launched: adding it is all there is to do.
      .then((modelId) => (a.engine === 'strata' ? undefined : modelsApi.downloadStart(modelId, quantId, acceptLicense)))
      .then(data.reload)
      .catch((e) => setErr(errorCode(e).text))
      .finally(() => setPending(null))
  }

  if (err && !a) return <p role="alert" className="border-t border-border/60 px-4 py-3 text-xs text-destructive">{err}</p>
  if (!a) return <p className="border-t border-border/60 px-4 py-3 text-xs text-muted-foreground"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" aria-hidden />{t('desktop.models.hf.reading')}</p>
  const chosen = a.entry.recommendation.chosen_quant
  const blocked = !a.arch_supported || !a.runnable_here
  // A model added earlier (Strata keeps no files) shows as added instead of offering the button again.
  const added = (quantId: string) => a.engine === 'strata' && data.ready?.some((r) => r.model_id === a.entry.id && r.quant_id === quantId)
  return (
    <div className="overflow-x-auto border-t border-border/60 bg-muted/30 px-4 py-3">
      {!a.arch_supported ? (
        <p role="note" className="mb-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">{t('desktop.models.hf.unsupportedArch', { arch: a.architecture ?? '?' })}</p>
      ) : !a.runnable_here ? (
        <p role="note" className="mb-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">{t('desktop.models.hf.unsupportedPlatform', { engine: ENGINE_NAME[a.engine] })}</p>
      ) : null}
      {a.engine === 'strata' ? <p className="mb-2 text-[11px] text-muted-foreground">{t(a.launchable ? 'desktop.models.hf.strataHelp' : 'desktop.models.hf.strataNoRecipe')}</p> : null}
      {a.engine === 'omlx' ? <p className="mb-2 text-[11px] text-muted-foreground">{t('desktop.models.hf.mlxHelp')}</p> : null}
      {a.entry.arch_estimated ? <p className="mb-2 text-[11px] text-muted-foreground">{t('desktop.models.archEstimated')}</p> : null}
      <table className="w-full text-xs tabular-nums">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.quant')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.size')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.context')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.where')}</th>
            <th className="py-1 pr-3 font-medium">{t('desktop.models.col.speed')}</th>
            <th className="py-1" />
          </tr>
        </thead>
        <tbody>
          {a.entry.recommendation.quants.map((q) => {
            const live = data.downloads[`${a.entry.id}/${q.quant_id}`]
            const active = live && ['downloading', 'paused', 'verifying'].includes(live.state)
            return (
              <tr key={q.quant_id} className={cn('border-t border-border/40', !q.fits && !q.installed && 'text-muted-foreground')}>
                <td className="py-2 pr-3 font-medium">{q.quant_id} {q.quant_id === chosen ? <Badge tone="info" className="ml-1">{t('desktop.models.recommended')}</Badge> : null}</td>
                <td className="py-2 pr-3">{formatBytes(q.size_bytes)}</td>
                <td className="py-2 pr-3">{q.context_tokens ? formatContext(q.context_tokens) : '–'}</td>
                <td className="py-2 pr-3">{q.placement ? t(`desktop.models.placement.${q.placement}`) : q.blocked_by ? t(`desktop.models.blocked.${q.blocked_by}`) : '–'}</td>
                <td className="py-2 pr-3">{q.est_tokens_per_s ? `~${Math.round(q.est_tokens_per_s)} t/s` : '–'}</td>
                <td className="py-2 text-right">
                  {added(q.quant_id) ? <Badge tone="good">{t('desktop.models.hf.added')}</Badge>
                    : a.engine !== 'strata' && (q.installed || live?.state === 'done') ? <Badge tone="good">{t('desktop.models.installed')}</Badge>
                    : active && live ? <Progress p={live} t={t} />
                    : (
                      <Btn size="sm" variant={q.quant_id === chosen ? 'primary' : 'secondary'} disabled={blocked || (a.engine !== 'strata' && !q.fits) || !a.launchable || a.gated || pending === q.quant_id}
                        onClick={() => (a.entry.license.requires_acceptance ? setAccept(q.quant_id) : download(q.quant_id, false))}>
                        {pending === q.quant_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
                        {a.engine === 'strata' ? t('desktop.models.hf.add') : t('desktop.models.download')}
                      </Btn>
                    )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {a.gated ? <p className="mt-2 text-[11px] text-warning">{t('desktop.models.hf.gatedHelp')}</p> : null}
      {err ? <p role="alert" className="mt-2 text-xs text-destructive">{err}</p> : null}
      {accept ? (
        <div role="dialog" aria-modal="true" aria-label={t('desktop.models.license.title')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl">
            <h3 className="text-base font-semibold">{t('desktop.models.license.title')}</h3>
            <p className="mt-2 text-sm">{t('desktop.models.license.body', { model: card.name, license: a.entry.license.id })}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" onClick={() => setAccept(null)}>{t('desktop.models.license.dismiss')}</Btn>
              <Btn variant="primary" onClick={() => { download(accept, true); setAccept(null) }}>{t('desktop.models.license.accept')}</Btn>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function HfBrowser({ data, t }: { data: ModelsData; t: T }) {
  const [sort, setSort] = useState<SortKey>('trending')
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [onlyFitting, setOnlyFitting] = useState(true)
  const [listing, setListing] = useState<Listing>('gguf')
  // Filters applied to the rows already loaded (the Hub cannot filter by these).
  const [cap, setCap] = useState<CapFilter>('all')
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set())
  // The listing of one query, tagged with the query's key: while the key of the state differs
  // from the current one, the new query is still loading (no setState needed to say so).
  const key = `${listing}|${sort}|${search}|${onlyFitting}`
  const [result, setResult] = useState<{ key: string; items: HfCard[]; cursor: string | null; error: string | null } | null>(null)
  const [moreBusy, setMoreBusy] = useState(false)

  // A change of sort, search or filter fetches the first page again; an older answer that
  // arrives late is dropped (`cancelled`).
  useEffect(() => {
    let cancelled = false
    modelsApi
      .hfBrowse({ sort, search, onlyFitting, listing })
      .then((p: BrowsePage) => !cancelled && setResult({ key, items: p.items, cursor: p.next_cursor, error: null }))
      .catch((e) => !cancelled && setResult({ key, items: [], cursor: null, error: errorCode(e).text }))
    return () => {
      cancelled = true
    }
  }, [key, listing, sort, search, onlyFitting])

  const current = result?.key === key ? result : null
  const loading = current === null
  const items = useMemo(() => current?.items ?? [], [current])
  const cursor = current?.cursor ?? null
  const err = current?.error ?? null
  const shown = useMemo(() => items.filter((c) => cap === 'all' || c.capabilities.includes(cap)), [items, cap])
  const columns = useMemo(() => columnsFor(t), [t])

  /** Appends the next page to the current listing. */
  const loadMore = () => {
    if (!cursor) return
    setMoreBusy(true)
    modelsApi
      .hfBrowse({ sort, search, onlyFitting, listing, cursor })
      .then((p) => setResult((prev) => (prev && prev.key === key ? { ...prev, items: [...prev.items, ...p.items], cursor: p.next_cursor } : prev)))
      .catch((e) => setResult((prev) => (prev && prev.key === key ? { ...prev, error: errorCode(e).text } : prev)))
      .finally(() => setMoreBusy(false))
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label={t('desktop.models.hf.family')} className="flex flex-wrap gap-1.5">
        {LISTINGS.map((l) => (
          <button key={l} type="button" role="tab" aria-selected={listing === l} onClick={() => setListing(l)}
            className={cn('focus-ring rounded-lg border px-3 py-1.5 text-left text-sm transition', listing === l ? 'border-foreground/40 bg-foreground/10 font-medium' : 'border-border text-muted-foreground hover:bg-muted')}>
            {t(`desktop.models.hf.family_${l}`)}
          </button>
        ))}
      </div>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(ev) => { ev.preventDefault(); setSearch(input.trim()) }}>
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input value={input} onChange={(ev) => setInput(ev.target.value)} placeholder={t('desktop.models.hf.search')} aria-label={t('desktop.models.hf.search')} className="focus-ring h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm" />
        </div>
        <select value={sort} onChange={(ev) => setSort(ev.target.value as SortKey)} aria-label={t('desktop.models.hf.sort')} className="focus-ring h-9 rounded-lg border border-border bg-background px-2 text-sm">
          {SORTS.map((s) => <option key={s} value={s}>{t(`desktop.models.hf.sortBy.${s}`)}</option>)}
        </select>
        <select value={cap} onChange={(ev) => setCap(ev.target.value as CapFilter)} aria-label={t('desktop.models.hf.capability')} className="focus-ring h-9 rounded-lg border border-border bg-background px-2 text-sm">
          {(['all', 'tools', 'reasoning'] as const).map((c) => <option key={c} value={c}>{t(`desktop.models.hf.cap_${c}`)}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyFitting} onChange={(ev) => setOnlyFitting(ev.target.checked)} />
          {t('desktop.models.hf.onlyFitting')}
        </label>
      </form>
      <p className="text-xs text-muted-foreground">{t(`desktop.models.hf.help_${listing}`)}</p>

      {err ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{err}</p> : null}
      {items.length === 0 && loading ? (
        <p className="text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" aria-hidden />{t('desktop.models.hf.loading')}</p>
      ) : shown.length === 0 && !err ? (
        <p className="rounded-2xl border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.models.noResults')}</p>
      ) : (
        <DataTable
          label={t('desktop.models.hf.table')}
          rows={shown}
          columns={columns}
          rowKey={(c) => c.repo}
          rowLabel={(c) => c.repo}
          expanded={openRows}
          onToggle={(k) => setOpenRows((p) => {
            const n = new Set(p)
            if (n.has(k)) n.delete(k)
            else n.add(k)
            return n
          })}
          rowClassName={(c) => (c.runnable_here ? undefined : 'opacity-70')}
          renderExpanded={(c) => <Detail card={c} data={data} t={t} />}
        />
      )}
      {cursor ? (
        <Btn className="self-center" disabled={moreBusy} onClick={loadMore}>
          {moreBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {t('desktop.models.hf.more')}
        </Btn>
      ) : null}
    </div>
  )
}
