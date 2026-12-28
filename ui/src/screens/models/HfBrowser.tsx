/**
 * Hugging Face browser: every model on the Hub that AION can run, with how well it would run here.
 *
 * Role: the "find anything" half of Discover. Three families are listed, each served by its own
 * engine: GGUF (llama.cpp), MLX (oMLX, Apple Silicon) and Strata packs (Strata); the engine is
 * chosen from what the model needs, never by the user. A listing sorted by trending / downloads / likes /
 * recent, a name search and an "only what fits my computer" switch (the shell keeps scanning
 * pages until it has enough matches). Each row shows an *estimated* fit from the repository's
 * metadata; opening it asks the shell for the exact figures from the real files, and a version
 * can then be downloaded (the shell registers the model and starts the verified download).
 * Used by: DiscoverTab.
 */
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, Download, Loader2, Lock } from 'lucide-react'

import { Checkbox } from '@/components/ui/Checkbox'
import { getLocale } from '@/i18n/i18n-store'
import { cn } from '@/lib/cn'
import {
  ENGINE_NAME, errorCode, formatBytes, formatCount, modelsApi, type BrowsePage, type HfAssessment, type HfCard, type Listing, type SortKey,
} from '../../backend/models/api'
import { LicenseDialog, Progress } from './DiscoverTab'
import { FIT_TONE } from './fit'
import { ModelRow, VersionTable } from './ModelRow'
import type { ModelsData } from './useModels'
import { Badge, Btn, Capabilities, Facts, Notice, Pick, SearchField, Status, type T } from './ui'

const SORTS: SortKey[] = ['trending', 'downloads', 'likes', 'recent']
const LISTINGS: Listing[] = ['gguf', 'mlx', 'strata']
const CAPS = ['all', 'tools', 'reasoning'] as const
type CapFilter = (typeof CAPS)[number]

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

  if (err && !a) return <Notice tone="bad">{err}</Notice>
  if (!a) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t('desktop.models.hf.reading')}</p>
  const chosen = a.entry.recommendation.chosen_quant
  const blocked = !a.arch_supported || !a.runnable_here
  // A model added earlier (Strata keeps no files) shows as added instead of offering the button again.
  const added = (quantId: string) => a.engine === 'strata' && data.ready?.some((r) => r.model_id === a.entry.id && r.quant_id === quantId)
  const notes = [
    a.engine === 'strata' && t(a.launchable ? 'desktop.models.hf.strataHelp' : 'desktop.models.hf.strataNoRecipe'),
    a.engine === 'omlx' && t('desktop.models.hf.mlxHelp'),
    a.entry.arch_estimated && t('desktop.models.archEstimated'),
  ].filter((note): note is string => !!note)
  return (
    <div className="flex flex-col gap-3">
      {!a.arch_supported ? (
        <Notice tone="warn">{t('desktop.models.hf.unsupportedArch', { arch: a.architecture ?? '?' })}</Notice>
      ) : !a.runnable_here ? (
        <Notice tone="warn">{t('desktop.models.hf.unsupportedPlatform', { engine: ENGINE_NAME[a.engine] })}</Notice>
      ) : null}
      {a.gated ? <Notice tone="warn">{t('desktop.models.hf.gatedHelp')}</Notice> : null}
      {notes.map((note) => <p key={note} className="text-[0.93em] leading-snug text-muted-foreground">{note}</p>)}
      <VersionTable
        quants={a.entry.recommendation.quants}
        chosen={chosen}
        t={t}
        action={(q) => {
          const live = data.downloads[`${a.entry.id}/${q.quant_id}`]
          if (added(q.quant_id)) return <Status tone="good">{t('desktop.models.hf.added')}</Status>
          if (a.engine !== 'strata' && (q.installed || live?.state === 'done')) return <Status tone="good">{t('desktop.models.installed')}</Status>
          if (live && ['downloading', 'paused', 'verifying'].includes(live.state)) {
            return <Progress p={live} t={t} onResume={() => void modelsApi.downloadStart(a.entry.id, q.quant_id, a.entry.license.requires_acceptance).then(data.reload)} />
          }
          return (
            <Btn
              size="sm"
              disabled={blocked || (a.engine !== 'strata' && !q.fits) || !a.launchable || a.gated || pending === q.quant_id}
              onClick={() => (a.entry.license.requires_acceptance ? setAccept(q.quant_id) : download(q.quant_id, false))}
            >
              {pending === q.quant_id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
              {a.engine === 'strata' ? t('desktop.models.hf.add') : t('desktop.models.download')}
            </Btn>
          )
        }}
      />
      {err ? <Notice tone="bad">{err}</Notice> : null}
      {accept ? <LicenseDialog t={t} model={card.name} license={a.entry.license.id} onClose={() => setAccept(null)} onAccept={() => { download(accept, true); setAccept(null) }} /> : null}
    </div>
  )
}

/** How well a model of the list would run here, estimated from its size. */
function Estimate({ c, t }: { c: HfCard; t: T }) {
  if (!c.arch_supported) return <Status tone="neutral">{t('desktop.models.hf.unsupported')}</Status>
  const { fit, quant, size_bytes, tokens_per_s } = c.estimate
  return (
    <>
      <Status tone={FIT_TONE[fit]}>{t(quant ? `desktop.models.fit.${fit}` : 'desktop.models.blocked.memory')}</Status>
      {quant ? (
        <span className="text-muted-foreground">
          {[quant, size_bytes && formatBytes(size_bytes), tokens_per_s && `~${Math.round(tokens_per_s)} t/s`].filter(Boolean).join(' · ')} ({t('desktop.models.hf.estimated')})
        </span>
      ) : null}
    </>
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
  const [open, setOpen] = useState<string | null>(null)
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
    <>
      <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={(ev) => { ev.preventDefault(); setSearch(input.trim()) }}>
        <SearchField value={input} onChange={setInput} label={t('desktop.models.hf.search')} />
        <Btn type="submit" disabled={input.trim() === search}>{t('desktop.models.add.search')}</Btn>
      </form>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Pick className="w-48" label={t('desktop.models.hf.family')} value={listing} onChange={(v) => setListing(v as Listing)} options={LISTINGS.map((l) => ({ value: l, label: t(`desktop.models.hf.family_${l}`) }))} />
        <Pick className="w-48" label={t('desktop.models.hf.sort')} value={sort} onChange={(v) => setSort(v as SortKey)} options={SORTS.map((s) => ({ value: s, label: t(`desktop.models.hf.sortBy.${s}`) }))} />
        <Pick className="w-48" label={t('desktop.models.hf.capability')} value={cap} onChange={(v) => setCap(v as CapFilter)} options={CAPS.map((c) => ({ value: c, label: t(`desktop.models.hf.cap_${c}`) }))} />
      </div>
      <Checkbox className="mt-4" checked={onlyFitting} onChange={setOnlyFitting} label={t('desktop.models.hf.onlyFitting')} />
      <p className="mt-3 max-w-[70ch] text-[0.93em] leading-snug text-muted-foreground">{t(`desktop.models.hf.help_${listing}`)}</p>

      {err ? <Notice tone="bad" className="mt-4">{err}</Notice> : null}
      {loading ? (
        <p className="mt-6 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t('desktop.models.hf.loading')}</p>
      ) : shown.length === 0 && !err ? (
        <p className="st-panel mt-4 px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.models.noResults')}</p>
      ) : (
        <div className="st-panel mt-4">
          {shown.map((c) => {
            const expanded = open === c.repo
            return (
              <ModelRow
                key={c.repo}
                developer={c.developer}
                name={c.name}
                marks={
                  <>
                    <Capabilities of={c.capabilities} t={t} />
                    {c.gated ? <Badge tone="warn"><Lock className="h-3 w-3" aria-hidden />{t('desktop.models.add.gated')}</Badge> : null}
                  </>
                }
                facts={
                  <Facts
                    items={[
                      c.developer,
                      `${c.params_b}B${c.moe ? ` (${c.active_params_b}B ${t('desktop.models.active')})` : ''}`,
                      c.license,
                      t('desktop.models.hf.downloads', { n: formatCount(c.downloads) }),
                      t('desktop.models.hf.likes', { n: formatCount(c.likes) }),
                      new Date(c.updated).toLocaleDateString(getLocale(), { dateStyle: 'medium' }),
                    ]}
                  />
                }
                actions={
                  <Btn size="sm" variant="ghost" aria-expanded={expanded} aria-label={`${t('desktop.models.versions')} ${c.name}`} onClick={() => setOpen(expanded ? null : c.repo)}>
                    {t('desktop.models.versions')}
                    <ChevronDown className={cn('h-5 w-5 transition-transform', expanded && 'rotate-180')} aria-hidden />
                  </Btn>
                }
                detail={expanded ? <Detail card={c} data={data} t={t} /> : null}
              >
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[0.93em] tabular-nums"><Estimate c={c} t={t} /></p>
              </ModelRow>
            )
          })}
        </div>
      )}
      {cursor ? (
        <Btn className="mx-auto mt-5 flex" disabled={moreBusy} onClick={loadMore}>
          {moreBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {t('desktop.models.hf.more')}
        </Btn>
      ) : null}
    </>
  )
}
