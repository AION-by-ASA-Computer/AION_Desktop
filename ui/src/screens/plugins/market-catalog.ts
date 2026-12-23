/**
 * Pure helpers of the "Discover" catalog: flatten the followed marketplaces into one list, search it, group it
 * by category, and tell when a catalog is old enough to be read again.
 *
 * Role: keeps `MarketSection.tsx` and `use-market.ts` free of list logic, and testable without React. The data
 * comes from the `plugins` port (`marketplaceList` / `marketplaceRefresh`, see `src-tauri/src/plugins/marketplace.rs`).
 */
import type { MarketPlugin, MarketView, PluginInfo } from '@/domain/entities'
import { normalizeQuery } from './plugin-tree'

/** One catalog entry with the marketplace it belongs to (the same name may appear in two marketplaces). */
export interface MarketEntry {
  marketplace: string
  plugin: MarketPlugin
  /** Stable key for lists and the icon map: `<marketplace>/<name>`. */
  key: string
}

/** A catalog older than this is read again in the background when the page opens (one GitHub API call each). */
export const STALE_AFTER_SECONDS = 24 * 3600

/** Every entry of every followed marketplace, in catalog order, marketplaces in the order they are followed. */
export function flattenMarkets(markets: MarketView[]): MarketEntry[] {
  return markets.flatMap((m) => (m.catalog?.plugins ?? []).map((plugin) => ({ marketplace: m.id, plugin, key: `${m.id}/${plugin.name}` })))
}

/** Id of the default marketplace, as the shell names it (`OFFICIAL_ID` in `src-tauri/src/plugins/marketplace.rs`). */
export const DEFAULT_MARKETPLACE_ID = 'claude-plugins-official'
/** Its GitHub repository (`OFFICIAL_REPO` in the same file). */
export const DEFAULT_MARKETPLACE_REPO = 'anthropics/claude-plugins-official'

/**
 * Id of AION's own catalog (`AION_ID` in the same file), always followed. Its entries are listed under "Verified by
 * AION" and not in the marketplace; the shell lets no other repository take this id.
 */
export const AION_MARKETPLACE_ID = 'aion-plugins'

/** Splits the followed marketplaces into AION's own (undefined until the shell lists it) and all the others. */
export function splitVerified(markets: MarketView[]): { verified: MarketView | undefined; others: MarketView[] } {
  return { verified: markets.find((m) => m.id === AION_MARKETPLACE_ID), others: markets.filter((m) => m.id !== AION_MARKETPLACE_ID) }
}

/**
 * The installed plugin a catalog entry stands for: the one with its name. For an entry verified by AION it must also
 * come from AION's catalog, or the verified card would vouch for a plugin of the same name from elsewhere.
 */
export function installedOf(entry: MarketEntry, installed: PluginInfo[]): PluginInfo | undefined {
  return installed.find((p) => p.id === entry.plugin.name && (entry.marketplace !== AION_MARKETPLACE_ID || p.source?.marketplace === AION_MARKETPLACE_ID))
}

/**
 * The name the UI shows for a marketplace. The default one gets a neutral label of its own (`marketDefaultName`)
 * instead of its repository's name, so the page reads as AION's catalog of public plugins; the marketplaces the
 * user adds keep the name their catalog declares. Each plugin still shows its real author and, in its detail,
 * its own repository when it has one.
 */
export function marketLabel(id: string, catalogName: string | undefined, t: (key: string) => string): string {
  if (id === AION_MARKETPLACE_ID) return t('desktop.plugins.sectionVerified')
  return id === DEFAULT_MARKETPLACE_ID ? t('desktop.plugins.marketDefaultName') : (catalogName ?? id)
}

/** True when an entry can be installed here (its files are on GitHub, or in a local catalog in development). */
export const isInstallable = (p: MarketPlugin): boolean => p.source.kind !== 'unsupported'

/** The name shown for an entry: its display name, else its id. */
export const entryTitle = (p: MarketPlugin): string => p.displayName?.trim() || p.name

/**
 * Entries matching a search: the query must appear in the name, display name, description, category, author or
 * a tag (case ignored, like the installed plugins' search). An empty query keeps everything.
 */
export function searchEntries(entries: MarketEntry[], query: string): MarketEntry[] {
  const q = normalizeQuery(query)
  if (!q) return entries
  return entries.filter(({ plugin: p }) =>
    [p.name, p.displayName, p.description, p.category, p.author, ...p.tags].some((field) => field && normalizeQuery(field).includes(q)),
  )
}

/** Categories present in `entries`, most populated first (ties by name): the filter chips. */
export function categoriesOf(entries: MarketEntry[]): string[] {
  const counts = new Map<string, number>()
  for (const { plugin } of entries) if (plugin.category) counts.set(plugin.category, (counts.get(plugin.category) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c)
}

/** Marketplaces whose catalog is missing or older than {@link STALE_AFTER_SECONDS} at `nowSeconds`. */
export function needsRefresh(markets: MarketView[], nowSeconds: number): boolean {
  return markets.some((m) => !m.catalog || nowSeconds - m.catalog.fetchedAt > STALE_AFTER_SECONDS)
}

/** The 7-character short form of a commit, as GitHub shows it. */
export const shortCommit = (sha: string): string => sha.slice(0, 7)
