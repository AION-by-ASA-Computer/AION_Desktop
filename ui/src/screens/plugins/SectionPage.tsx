/**
 * The "Show all" page of one section of the gallery: only its plugins, all of them.
 *
 * Role: rendered by `PluginsPage.tsx` in place of the gallery. Same bar and frame as the detail pages, so going back
 * works the same way; the search field is the gallery's (same text) and here it filters this section only. Installed
 * plugins are split into the user's own and the others; the catalogs get category filters (`MarketSection.tsx`).
 */
import type { ReactNode } from 'react'

import type { AgentProfile, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import type { MarketEntry } from './market-catalog'
import { MarketSection } from './MarketSection'
import type { SectionId } from './PluginGallery'
import { ConnectorTile, InstalledShelf, type EntryActions } from './PluginTiles'
import { isMine } from './plugin-tree'
import { Bar, PAGE, ReaderSection } from './reader-parts'
import type { VerifiedPlugin } from './verified-catalog'

/** i18n key of each section's title. */
const TITLE: Record<SectionId, string> = { installed: 'sectionInstalled', verified: 'sectionVerified', market: 'sectionMarket' }
/** i18n key of the line under the title; the installed plugins need none. */
const LEAD: Partial<Record<SectionId, string>> = { verified: 'sectionVerifiedLead', market: 'sectionMarketLead' }

/**
 * @param search the search field, already wired to `query`
 * @param tools the buttons that act on the catalogs, for the bar
 * @param entries the whole catalog of the section (the page filters it); empty for "Installed"
 * @param installed installed plugins and `connectors` that survive the search
 */
export function SectionPage({
  section,
  query,
  search,
  tools,
  notices,
  entries,
  connectors,
  installed,
  agents,
  actions,
  iconOf,
  onRequestIcons,
  onOpen,
  onBack,
}: {
  section: SectionId
  query: string
  search: ReactNode
  tools: ReactNode
  notices: ReactNode
  entries: MarketEntry[]
  connectors: VerifiedPlugin[]
  installed: PluginInfo[]
  agents: AgentProfile[]
  actions: EntryActions
  iconOf: (plugin: PluginInfo) => string | undefined
  onRequestIcons: (keys: string[]) => void
  onOpen: (pluginId: string) => void
  onBack: () => void
}) {
  const t = useT()
  const title = t(`desktop.plugins.${TITLE[section]}`)
  const lead = LEAD[section]
  const groups = [
    { key: 'mine', title: t('desktop.plugins.sectionMine'), lead: t('desktop.plugins.sectionMineLead'), plugins: installed.filter(isMine) },
    { key: 'others', title: t('desktop.plugins.sectionOthers'), lead: undefined, plugins: installed.filter((p) => !isMine(p)) },
  ].filter((g) => g.plugins.length > 0)
  const nothing = <p role="status" className="text-[13.5px] text-muted-foreground">{query.trim() ? t('desktop.plugins.searchEmpty', { q: query.trim() }) : t('desktop.plugins.marketNone')}</p>
  return (
    <>
      <Bar onBack={onBack} actions={section === 'installed' ? null : tools}>
        <span aria-current="page" className="truncate font-semibold">
          {title}
        </span>
      </Bar>
      <div className={cn(PAGE, 'pb-20 pt-8 @max-[720px]:pt-6')}>
        <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1 basis-[320px]">
            <h1 className="text-[24px] font-bold tracking-[-0.025em]">{title}</h1>
            {lead ? <p className="mt-1 max-w-[68ch] text-[14px] text-muted-foreground">{t(`desktop.plugins.${lead}`)}</p> : null}
          </div>
          <div className="w-full sm:w-[300px]">{search}</div>
        </header>
        {notices}
        {section === 'installed' ? (
          groups.length === 0 ? (
            nothing
          ) : (
            groups.map((g) => (
              <ReaderSection key={g.key} title={g.title} count={g.plugins.length} lead={g.lead}>
                <InstalledShelf plugins={g.plugins} iconOf={iconOf} agents={agents} onOpen={onOpen} />
              </ReaderSection>
            ))
          )
        ) : (
          <MarketSection
            entries={entries}
            query={query}
            actions={actions}
            before={section === 'verified' ? connectors.map((v) => <ConnectorTile key={v.id} entry={v} onOpen={() => onOpen(v.pluginId)} />) : undefined}
            empty={nothing}
            onRequestIcons={onRequestIcons}
          />
        )}
      </div>
    </>
  )
}
