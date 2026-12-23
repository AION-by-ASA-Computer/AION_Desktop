/**
 * State of the plugin marketplaces for the Plugins screen: the followed catalogs, their refresh, and the icons.
 *
 * Role: `PluginsPage.tsx` calls it once and hands the pieces to the gallery and its section pages (installed
 * plugins reuse the icons of the entries they were installed from). On mount it shows the cached catalogs at once
 * and, when one is missing or older than a day, reads them again in the background. Icons are asked for lazily,
 * a batch per marketplace, only for entries not asked before in this visit; the shell caches them on disk.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { useData } from '@/data/data-context'
import type { MarketView } from '@/domain/entities'
import { needsRefresh } from './market-catalog'

/** What {@link useMarket} returns. */
export interface MarketState {
  /** Followed marketplaces; null until the first (cached) listing arrived. */
  markets: MarketView[] | null
  /** A refresh from GitHub is running. */
  refreshing: boolean
  /**
   * Read the catalogs again from GitHub (all of them). Errors are per marketplace, in `MarketView.error`; null when
   * the call itself failed (the cached catalogs stay).
   */
  refresh: () => Promise<MarketView[] | null>
  /** Replace the list after the user added or removed a marketplace. */
  setMarkets: (markets: MarketView[]) => void
  /** Icons found so far, by entry key `<marketplace>/<name>`. */
  icons: Record<string, string>
  /** Ask for the icons of these entry keys (already asked ones are skipped). */
  requestIcons: (keys: string[]) => void
}

/** Load, refresh and decorate the marketplaces. */
export function useMarket(): MarketState {
  const { plugins } = useData()
  const [markets, setMarkets] = useState<MarketView[] | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [icons, setIcons] = useState<Record<string, string>>({})
  /** Keys already asked for, so scrolling or re-rendering never asks twice. */
  const asked = useRef(new Set<string>())

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const list = await plugins.marketplaceRefresh()
      setMarkets(list)
      return list
    } catch {
      // The shell reports failures per marketplace; a failure of the call itself keeps the cached list.
      return null
    } finally {
      setRefreshing(false)
    }
  }, [plugins])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const list = await plugins.marketplaceList()
        if (cancelled) return
        setMarkets(list)
        // Missing or day-old catalogs are read again; the cached ones stay visible meanwhile.
        if (needsRefresh(list, Date.now() / 1000)) await refresh()
      } catch {
        if (!cancelled) setMarkets([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [plugins, refresh])

  const requestIcons = useCallback(
    (keys: string[]) => {
      // Group the new keys by marketplace: one shell call per marketplace.
      const byMarket = new Map<string, string[]>()
      for (const key of keys) {
        if (asked.current.has(key)) continue
        asked.current.add(key)
        const slash = key.indexOf('/')
        const market = key.slice(0, slash)
        byMarket.set(market, [...(byMarket.get(market) ?? []), key.slice(slash + 1)])
      }
      for (const [market, names] of byMarket) {
        void plugins
          .marketplaceIcons(market, names)
          .then((found) => {
            const entries = Object.entries(found)
            if (entries.length) setIcons((prev) => ({ ...prev, ...Object.fromEntries(entries.map(([n, url]) => [`${market}/${n}`, url])) }))
          })
          .catch(() => {
            // Icons are decoration: on failure the lettered tiles stay.
          })
      }
    },
    [plugins],
  )

  return { markets, refreshing, refresh, setMarkets, icons, requestIcons }
}
