/**
 * The marketplace catalog of the Plugins screen: the plugins of the marketplaces the user follows (by default
 * Claude's official one), searchable, filterable by category, each with an "Install" button.
 *
 * Role: presentational part of the "Discover" area, rendered by `PluginGallery.tsx` with the state of
 * `use-market.ts`. Installing does not happen here: the button asks `PluginsPage` to download the entry
 * (`plugins.marketInspect`), which then opens the usual import preview. Entries that cannot be installed here
 * (a command, npm, another host) stay visible with the reason, so the catalog matches what Claude users see.
 * Icons are requested only for the entries on screen.
 */
import { Loader2, RefreshCw, Settings2, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import type { MarketView } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { categoriesOf, entryTitle, flattenMarkets, isInstallable, marketLabel, searchEntries, type MarketEntry } from './market-catalog'
import { pluginErrorText } from './plugin-form'
import { PluginError, type PluginErrorCode } from '@/data/plugins'
import { EntryGlyph } from './PluginGlyph'

/** Entries shown before "Show more": about four rows on a wide window. */
const PAGE = 24
/** Category chips shown at most (the rest are reachable through search). */
const MAX_CHIPS = 8

/** Small outline button of the toolbar. */
const TOOL_BTN =
  'focus-ring inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] border border-border bg-background px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60'

/**
 * One catalog entry: icon, name, who made it, two lines of description, and its action. The whole tile opens the
 * entry's page (the name is a button stretched over the tile); the action button sits above that layer, so it
 * stays a separate target.
 */
function EntryTile({
  entry,
  icon,
  installed,
  pending,
  disabled,
  onInstall,
  onOpen,
}: {
  entry: MarketEntry
  icon?: string
  installed: boolean
  pending: boolean
  disabled: boolean
  onInstall: () => void
  onOpen: () => void
}) {
  const t = useT()
  const p = entry.plugin
  // Catalog categories are lowercase ids (`productivity`): shown capitalized, like the filter chips.
  const category = p.category ? p.category.charAt(0).toUpperCase() + p.category.slice(1) : undefined
  const byline = [p.author, category].filter(Boolean).join(' · ')
  return (
    <li className="relative flex min-w-0 gap-3 rounded-2xl border border-border bg-card p-3.5 transition-[border-color,box-shadow] duration-200 ease-out hover:border-foreground/20 hover:shadow-[0_6px_20px_-12px_rgb(0_0_0/0.45)]">
      <EntryGlyph name={p.name} icon={icon} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-semibold leading-tight">
          <button type="button" onClick={onOpen} className="focus-ring cursor-pointer rounded text-left after:absolute after:inset-0 after:rounded-2xl after:content-['']">
            {entryTitle(p)}
          </button>
        </p>
        {byline ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{byline}</p> : null}
        <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug text-muted-foreground">{p.description}</p>
      </div>
      <div className="relative z-[1] shrink-0 self-start">
        {installed ? (
          <span className="inline-flex h-8 items-center rounded-full bg-emerald-500/12 px-2.5 text-[12px] font-medium text-emerald-800 dark:text-emerald-200">
            {t('desktop.plugins.marketInstalled')}
          </span>
        ) : isInstallable(p) ? (
          <button type="button" onClick={onInstall} disabled={disabled} className={TOOL_BTN} aria-label={t('desktop.plugins.marketInstallNamed', { name: entryTitle(p) })}>
            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            {t('desktop.plugins.marketInstall')}
          </button>
        ) : (
          <span
            title={t(`desktop.plugins.unsupportedSource.${p.source.kind === 'unsupported' ? p.source.reason : 'invalid'}`)}
            className="inline-flex h-8 cursor-help items-center rounded-full bg-foreground/[0.06] px-2.5 text-[12px] font-medium text-foreground/70"
          >
            {t('desktop.plugins.marketUnavailable')}
          </span>
        )}
      </div>
    </li>
  )
}

/**
 * The catalog.
 *
 * @param query the page search; while it is set the category filter is ignored and every match is listed
 * @param installedIds ids of the installed plugins: an entry with the same name shows "Installed"
 * @param pendingKey the entry being downloaded (`<marketplace>/<name>`), whose button shows a spinner
 */
export function MarketSection({
  markets,
  refreshing,
  icons,
  query,
  installedIds,
  pendingKey,
  onRequestIcons,
  onRefresh,
  onManage,
  onInstall,
  onOpen,
}: {
  markets: MarketView[]
  refreshing: boolean
  icons: Record<string, string>
  query: string
  installedIds: ReadonlySet<string>
  pendingKey: string | null
  onRequestIcons: (keys: string[]) => void
  onRefresh: () => void
  onManage: () => void
  onInstall: (entry: MarketEntry) => void
  /** Opens the entry's page (contents and compatibility, before installing). */
  onOpen: (entry: MarketEntry) => void
}) {
  const t = useT()
  const [category, setCategory] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const all = useMemo(() => flattenMarkets(markets), [markets])
  const categories = useMemo(() => categoriesOf(all).slice(0, MAX_CHIPS), [all])
  const searching = query.trim() !== ''
  const matching = useMemo(() => {
    const found = searchEntries(all, query)
    return searching || !category ? found : found.filter((e) => e.plugin.category === category)
  }, [all, query, searching, category])
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit])

  // Ask for the icons of what is on screen; the hook skips keys already asked for.
  useEffect(() => {
    onRequestIcons(shown.map((e) => e.key))
  }, [shown, onRequestIcons])

  const failed = markets.filter((m) => m.error)
  const loading = markets.length > 0 && all.length === 0 && refreshing

  return (
    <div>
      <div className="mb-3.5 flex flex-wrap items-center gap-2">
        {searching ? null : (
          <div role="group" aria-label={t('desktop.plugins.marketCategories')} className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {[null, ...categories].map((c) => (
              <button
                key={c ?? '*'}
                type="button"
                aria-pressed={category === c}
                onClick={() => {
                  setCategory(c)
                  setLimit(PAGE)
                }}
                className={cn(
                  'focus-ring h-7 cursor-pointer rounded-full px-3 text-[12.5px] font-medium capitalize transition-colors',
                  category === c ? 'bg-foreground text-background' : 'bg-foreground/[0.06] text-foreground/75 hover:bg-foreground/10',
                )}
              >
                {c ?? t('desktop.plugins.marketAll')}
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={onRefresh} disabled={refreshing} className={TOOL_BTN} aria-label={t('desktop.plugins.marketRefresh')} title={t('desktop.plugins.marketRefresh')}>
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} aria-hidden />
          </button>
          <button type="button" onClick={onManage} className={TOOL_BTN}>
            <Settings2 className="h-3.5 w-3.5" aria-hidden />
            {t('desktop.plugins.marketSources')}
          </button>
        </div>
      </div>

      {failed.map((m) => (
        <p key={m.id} role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-900 dark:text-amber-100">
          <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          {t('desktop.plugins.marketRefreshFailed', {
            name: marketLabel(m.id, m.catalog?.name ?? m.repo, t),
            error: pluginErrorText(new PluginError((m.error ?? 'download_failed') as PluginErrorCode), t),
          })}
        </p>
      ))}

      {markets.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">{t('desktop.plugins.marketNone')}</p>
      ) : loading ? (
        <p role="status" className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          {t('desktop.plugins.marketLoading')}
        </p>
      ) : (
        <>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3">
            {shown.map((e) => (
              <EntryTile
                key={e.key}
                entry={e}
                icon={icons[e.key]}
                installed={installedIds.has(e.plugin.name)}
                pending={pendingKey === e.key}
                disabled={pendingKey !== null}
                onInstall={() => onInstall(e)}
                onOpen={() => onOpen(e)}
              />
            ))}
          </ul>
          {matching.length > shown.length ? (
            <div className="mt-4 flex justify-center">
              <button type="button" onClick={() => setLimit((n) => n + PAGE * 2)} className={TOOL_BTN}>
                {t('desktop.plugins.marketMore', { count: matching.length - shown.length })}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
