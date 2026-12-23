/**
 * The first page of the Plugins screen: what is installed, and a taste of what can be added.
 *
 * Role: presentational overview, rendered by `PluginsPage.tsx`. It stays short whatever the catalogs hold: every
 * section shows a few boxes and "Show all" opens the page of that section (`SectionPage.tsx`).
 * - "Installed": everything the user has, their own skills and imports first.
 * - "Verified by AION": the connectors that ship with the app and are not in use yet, and AION's own catalog.
 * - "Marketplace": the catalogs of the marketplaces the user follows.
 * In the two catalogs, what is already installed comes last: it is on the shelf above. The search (owned by the page)
 * filters every section, and the ones without a match disappear.
 */
import { ArrowRight, Loader2 } from 'lucide-react'
import { useEffect, useMemo, type ReactNode } from 'react'

import type { AgentProfile, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import type { MarketEntry } from './market-catalog'
import { ConnectorTile, EntryTile, InstalledShelf, type EntryActions } from './PluginTiles'
import type { VerifiedPlugin } from './verified-catalog'

/** The sections that have a page of their own. */
export type SectionId = 'installed' | 'verified' | 'market'

/** Boxes shown per section: two rows on a wide window. */
const PREVIEW = 6

/** Section heading with its count, one line of explanation and, when there is more to see, "Show all". */
function Section({ title, lead, total, shown, onShowAll, children }: { title: string; lead?: string; total: number; shown: number; onShowAll: () => void; children: ReactNode }) {
  const t = useT()
  return (
    <section className="mt-11 first:mt-0">
      <div className="mb-4 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[18px] font-semibold tracking-[-0.015em]">{title}</h2>
          {lead ? <p className="mt-1 max-w-[68ch] text-[13.5px] text-muted-foreground">{lead}</p> : null}
        </div>
        {total > shown ? (
          <button type="button" onClick={onShowAll} aria-label={t('desktop.plugins.showAllNamed', { name: title, count: total })} className="pl-all">
            {t('desktop.plugins.showAll')}
            <span className="tabular-nums text-muted-foreground">{total}</span>
            <ArrowRight aria-hidden />
          </button>
        ) : null}
      </div>
      {children}
    </section>
  )
}

/**
 * The gallery.
 *
 * @param installed the installed plugins that survive the search, the user's own first
 * @param connectors connectors not in use yet that survive the search
 * @param verified entries of AION's catalog that survive the search
 * @param market entries of the other marketplaces that survive the search
 * @param marketLoading the marketplaces are being read for the first time
 * @param notices warnings about catalogs that could not be read
 * @param searching a search is active: empty sections disappear
 */
export function PluginGallery({
  installed,
  connectors,
  verified,
  market,
  marketLoading,
  notices,
  agents,
  searching,
  actions,
  iconOf,
  onRequestIcons,
  onOpen,
  onShowAll,
}: {
  installed: PluginInfo[]
  connectors: VerifiedPlugin[]
  verified: MarketEntry[]
  market: MarketEntry[]
  marketLoading: boolean
  notices: ReactNode
  agents: AgentProfile[]
  searching: boolean
  actions: EntryActions
  /** The icon the shell found for an installed plugin, if any. */
  iconOf: (plugin: PluginInfo) => string | undefined
  onRequestIcons: (keys: string[]) => void
  onOpen: (pluginId: string) => void
  onShowAll: (section: SectionId) => void
}) {
  const t = useT()
  const { isInstalled } = actions
  const preview = useMemo(() => {
    /** The first `n` entries, the ones still to install before the others. */
    const pick = (entries: MarketEntry[], n: number) => [...entries.filter((e) => !isInstalled(e)), ...entries.filter(isInstalled)].slice(0, n)
    return { verified: pick(verified, Math.max(0, PREVIEW - connectors.length)), market: pick(market, PREVIEW) }
  }, [verified, market, connectors.length, isInstalled])

  useEffect(() => {
    onRequestIcons([...preview.verified, ...preview.market].map((e) => e.key))
  }, [preview, onRequestIcons])

  const verifiedTotal = connectors.length + verified.length
  return (
    <>
      {installed.length > 0 ? (
        <Section title={t('desktop.plugins.sectionInstalled')} total={installed.length} shown={PREVIEW} onShowAll={() => onShowAll('installed')}>
          <InstalledShelf plugins={installed.slice(0, PREVIEW)} iconOf={iconOf} agents={agents} onOpen={onOpen} />
        </Section>
      ) : null}

      {notices}

      {verifiedTotal > 0 ? (
        <Section title={t('desktop.plugins.sectionVerified')} lead={t('desktop.plugins.sectionVerifiedLead')} total={verifiedTotal} shown={PREVIEW} onShowAll={() => onShowAll('verified')}>
          <ul className="pl-grid">
            {connectors.slice(0, PREVIEW).map((v) => (
              <ConnectorTile key={v.id} entry={v} onOpen={() => onOpen(v.pluginId)} />
            ))}
            {preview.verified.map((e) => (
              <EntryTile key={e.key} entry={e} actions={actions} />
            ))}
          </ul>
        </Section>
      ) : null}

      {market.length > 0 || !searching ? (
        <Section title={t('desktop.plugins.sectionMarket')} lead={t('desktop.plugins.sectionMarketLead')} total={market.length} shown={PREVIEW} onShowAll={() => onShowAll('market')}>
          {market.length > 0 ? (
            <ul className="pl-grid">
              {preview.market.map((e) => (
                <EntryTile key={e.key} entry={e} actions={actions} />
              ))}
            </ul>
          ) : marketLoading ? (
            <p role="status" className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('desktop.plugins.marketLoading')}
            </p>
          ) : (
            <p className="text-[13.5px] text-muted-foreground">{t('desktop.plugins.marketNone')}</p>
          )}
        </Section>
      ) : null}
    </>
  )
}
