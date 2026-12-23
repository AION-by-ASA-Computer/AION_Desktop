/**
 * A whole catalog of plugins: category filters, the boxes a page at a time, "Show more".
 *
 * Role: the body of the "Show all" pages of the catalogs (`SectionPage.tsx`): AION's own and the marketplaces the
 * user follows. The gallery only shows the first few entries of each. Also exports the warning about a catalog that
 * could not be read again, shown wherever its entries are. Icons are requested only for the entries on screen.
 */
import { TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { PluginError, type PluginErrorCode } from '@/data/plugins'
import type { MarketView } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { categoriesOf, marketLabel, searchEntries, type MarketEntry } from './market-catalog'
import { pluginErrorText } from './plugin-form'
import { EntryTile, type EntryActions } from './PluginTiles'

/** Entries shown before "Show more": eight rows on a wide window. */
const PAGE = 24
/** Category chips shown at most (the rest are reachable through search). */
const MAX_CHIPS = 10

/** Warning that a marketplace could not be read again; its last catalog, if any, stays visible. */
export function MarketError({ market: m }: { market: MarketView }) {
  const t = useT()
  if (!m.error) return null
  return (
    <p role="alert" className="mb-4 flex items-start gap-2 rounded-xl bg-amber-500/12 px-3.5 py-2.5 text-[13px] text-amber-900 dark:text-amber-100">
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      {t('desktop.plugins.marketRefreshFailed', {
        name: marketLabel(m.id, m.catalog?.name ?? m.repo, t),
        error: pluginErrorText(new PluginError(m.error as PluginErrorCode), t),
      })}
    </p>
  )
}

/**
 * The catalog.
 *
 * @param query the page search; while it is set the category filter is ignored and every match is listed
 * @param before boxes that come first when no category is chosen (the connectors that ship with the app)
 * @param empty what to show when there is nothing to list
 */
export function MarketSection({
  entries,
  query,
  actions,
  before,
  empty,
  onRequestIcons,
}: {
  entries: MarketEntry[]
  query: string
  actions: EntryActions
  before?: ReactNode[]
  empty: ReactNode
  onRequestIcons: (keys: string[]) => void
}) {
  const t = useT()
  const [category, setCategory] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const categories = useMemo(() => categoriesOf(entries).slice(0, MAX_CHIPS), [entries])
  const searching = query.trim() !== ''
  // A category that vanished with a refresh must not leave the page empty.
  const chosen = !searching && category && categories.includes(category) ? category : null
  const matching = useMemo(() => {
    const found = searchEntries(entries, query)
    return chosen ? found.filter((e) => e.plugin.category === chosen) : found
  }, [entries, query, chosen])
  const shown = useMemo(() => matching.slice(0, limit), [matching, limit])

  // Ask for the icons of what is on screen; the hook skips keys already asked for.
  useEffect(() => {
    onRequestIcons(shown.map((e) => e.key))
  }, [shown, onRequestIcons])

  const first = chosen ? [] : (before ?? [])
  return (
    <>
      {searching || categories.length < 2 ? null : (
        <div role="group" aria-label={t('desktop.plugins.marketCategories')} className="mb-5 flex flex-wrap gap-1.5">
          {[null, ...categories].map((c) => (
            <button
              key={c ?? '*'}
              type="button"
              aria-pressed={chosen === c}
              onClick={() => {
                setCategory(c)
                setLimit(PAGE)
              }}
              className={cn(
                'focus-ring h-8 cursor-pointer rounded-full px-3.5 text-[13px] font-medium capitalize transition-colors',
                chosen === c ? 'bg-foreground text-background' : 'bg-foreground/[0.06] text-foreground/80 hover:bg-foreground/10',
              )}
            >
              {c ?? t('desktop.plugins.marketAll')}
            </button>
          ))}
        </div>
      )}
      {first.length + shown.length === 0 ? (
        empty
      ) : (
        <ul className="pl-grid">
          {first}
          {shown.map((e) => (
            <EntryTile key={e.key} entry={e} actions={actions} />
          ))}
        </ul>
      )}
      {matching.length > shown.length ? (
        <div className="mt-6 flex justify-center">
          <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="pl-btn">
            {t('desktop.plugins.marketMore', { count: matching.length - shown.length })}
          </button>
        </div>
      ) : null}
    </>
  )
}
