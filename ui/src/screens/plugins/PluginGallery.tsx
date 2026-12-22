/**
 * The gallery of the Plugins screen: one scrolling page of card sections.
 *
 * Role: presentational overview, rendered by `PluginsPage.tsx` when no plugin is open. A card opens the plugin's page.
 * - "Verified by AION": the connectors that ship with the app (`verified-catalog.ts`).
 * - "My plugins": the skills the user wrote and what they loaded from this computer (folder, zip, MCP server).
 * - "Installed": AION's own plugin and the ones downloaded from a marketplace or a GitHub link.
 * - "Marketplace": the catalog of the marketplaces the user follows (`MarketSection.tsx`, passed in as `market`).
 * The search (owned by the page) filters them all. The ways to add something are in the page's header.
 */
import { BadgeCheck, Bot, FileText, Server, TriangleAlert, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { isPluginOn } from '../agents/skill-selection'
import { BrandGlyph, PluginGlyph } from './PluginGlyph'
import { isMcpOnly } from './plugin-tree'
import type { VerifiedPlugin } from './verified-catalog'

/** Grid shared by the card sections: as many 248px+ columns as fit. */
const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(248px,1fr))] gap-3'

/** A card: it opens a page, so it lifts on hover. */
const CARD_BUTTON =
  'flex min-w-0 flex-col rounded-2xl border border-border bg-card p-4 text-left focus-ring group cursor-pointer transition-[border-color,background-color,box-shadow] duration-200 ease-out hover:border-foreground/20 hover:shadow-[0_6px_20px_-12px_rgb(0_0_0/0.45)]'

/** i18n key of a count: the locales hold `<key>_one` and `<key>_many` (the i18n store has no plural rules). */
const plural = (key: string, n: number) => `${key}_${n === 1 ? 'one' : 'many'}`

/** Section heading with an optional count and one line of explanation under it. */
function Section({ title, count, lead, children }: { title: string; count?: number; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <div className="mb-3.5">
        <h2 className="flex items-baseline gap-2 text-[15px] font-semibold tracking-[-0.01em]">
          {title}
          {count !== undefined ? <span className="text-[13px] font-normal tabular-nums text-muted-foreground">{count}</span> : null}
        </h2>
        {lead ? <p className="mt-1 max-w-[72ch] text-[13px] text-muted-foreground">{lead}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** One fact in the footer of a card (icon + short text). */
function Meta({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {children}
    </span>
  )
}

/** Card of an installed plugin; the whole card opens its detail page. `icon`: the icon the shell found, if any. */
function InstalledCard({ plugin, icon, agents, onOpen }: { plugin: PluginInfo; icon?: string; agents: AgentProfile[]; onOpen: () => void }) {
  const t = useT()
  const personal = plugin.id === PERSONAL_PLUGIN_ID
  const name = personal ? t('desktop.plugins.personalName') : plugin.name
  const origin = plugin.origin === 'builtin' ? t('desktop.plugins.builtin') : personal ? t('desktop.plugins.originPersonal') : t('desktop.plugins.imported')
  const description = personal ? t('desktop.plugins.personalHint') : plugin.description
  const using = agents.filter((a) => isPluginOn(a.plugins, plugin.id)).length
  return (
    <button type="button" onClick={onOpen} className={CARD_BUTTON}>
      <div className="flex items-start gap-3">
        <PluginGlyph plugin={plugin} icon={icon} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold leading-tight">{name}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {origin}
            {plugin.version ? <span className="tabular-nums"> · v{plugin.version}</span> : null}
          </p>
        </div>
      </div>
      <p className="mt-3 line-clamp-2 min-h-[2lh] text-[13px] leading-snug text-muted-foreground">{description}</p>
      <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
        {plugin.error ? (
          <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
            <TriangleAlert className="h-3.5 w-3.5" aria-hidden />
            {t('desktop.plugins.damaged')}
          </span>
        ) : (
          <>
            {isMcpOnly(plugin) ? null : <Meta icon={FileText}>{t('desktop.plugins.skillsCount', { count: plugin.skills.length })}</Meta>}
            {plugin.mcpServers.length > 0 ? <Meta icon={Server}>{t(plural('desktop.plugins.serversCount', plugin.mcpServers.length), { count: plugin.mcpServers.length })}</Meta> : null}
            <Meta icon={Bot}>{using > 0 ? t(plural('desktop.plugins.agentsCount', using), { count: using }) : t('desktop.plugins.noAgents')}</Meta>
          </>
        )}
      </div>
    </button>
  )
}

/** Card of a verified plugin: logo, verified mark, products and how many agents use it. */
function VerifiedCard({ entry, using, onOpen }: { entry: VerifiedPlugin; using: number; onOpen: () => void }) {
  const t = useT()
  return (
    <button type="button" onClick={onOpen} className={CARD_BUTTON}>
      <div className="flex items-start gap-3">
        <BrandGlyph entry={entry} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[14px] font-semibold leading-tight">
            <span className="truncate">{entry.name}</span>
            <BadgeCheck className="h-4 w-4 shrink-0 text-primary" aria-label={t('desktop.plugins.verifiedBadge')} />
          </p>
          <p className="mt-1 truncate text-xs text-muted-foreground">{entry.services.join(' · ')}</p>
        </div>
      </div>
      <p className="mt-3 line-clamp-2 min-h-[2lh] text-[13px] leading-snug text-muted-foreground">{t(`desktop.plugins.catalog.${entry.id}`)}</p>
      <div className="mt-3.5 flex items-center border-t border-border pt-3 text-xs text-muted-foreground">
        <Meta icon={Bot}>{using > 0 ? t(plural('desktop.plugins.agentsCount', using), { count: using }) : t('desktop.plugins.noAgents')}</Meta>
      </div>
    </button>
  )
}

/**
 * The gallery.
 *
 * @param mine the user's own plugins that survive the search, in display order
 * @param installed the other installed plugins that survive the search
 * @param verified verified plugins that survive the search
 * @param searching a search is active: empty sections disappear
 * @param market the catalog section, or null to hide it (a search with no match in the catalog)
 * @param iconOf the icon the shell found for an installed plugin, if any
 */
export function PluginGallery({
  mine,
  installed,
  verified,
  market,
  iconOf,
  agents,
  searching,
  onOpen,
}: {
  mine: PluginInfo[]
  installed: PluginInfo[]
  verified: VerifiedPlugin[]
  market: ReactNode
  iconOf: (plugin: PluginInfo) => string | undefined
  agents: AgentProfile[]
  searching: boolean
  onOpen: (pluginId: string) => void
}) {
  const t = useT()
  const cards = (list: PluginInfo[]) => (
    <div className={GRID}>
      {list.map((p) => (
        <InstalledCard key={p.id} plugin={p} icon={iconOf(p)} agents={agents} onOpen={() => onOpen(p.id)} />
      ))}
    </div>
  )
  return (
    <>
      {installed.length > 0 || !searching ? (
        <Section title={t('desktop.plugins.sectionInstalled')} count={installed.length}>
          {cards(installed)}
        </Section>
      ) : null}

      {mine.length > 0 || !searching ? (
        <Section title={t('desktop.plugins.sectionMine')} count={mine.length} lead={t('desktop.plugins.sectionMineLead')}>
          {cards(mine)}
        </Section>
      ) : null}

      {verified.length > 0 ? (
        <Section title={t('desktop.plugins.sectionVerified')} lead={t('desktop.plugins.sectionVerifiedLead')}>
          <div className={GRID}>
            {verified.map((v) => (
              <VerifiedCard key={v.id} entry={v} using={agents.filter((a) => isPluginOn(a.plugins, v.pluginId)).length} onOpen={() => onOpen(v.pluginId)} />
            ))}
          </div>
        </Section>
      ) : null}

      {market ? (
        <Section title={t('desktop.plugins.sectionMarket')} lead={t('desktop.plugins.sectionMarketLead')}>
          {market}
        </Section>
      ) : null}
    </>
  )
}
