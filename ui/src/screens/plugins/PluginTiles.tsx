/**
 * The two kinds of box of the Plugins gallery.
 *
 * Role: what the user has and what they could add must not look alike. `InstalledTile` is a compact row on a tinted
 * shelf, with the agents that use the plugin; `DiscoverTile` is a large borderless box with the logo, what the plugin
 * does and the button to add it. The logo is also in the background, large and cropped by the corner, and slides on
 * hover like the symbols of the Agents posters. Styles in `plugins.css` (`pl-*`). Presentational only.
 * Used by: `PluginGallery.tsx`, `SectionPage.tsx`, `MarketSection.tsx`.
 */
import { BadgeCheck, CircleCheck, Loader2, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { colorStyle, lookOf, SymbolIcon } from '../agents/agent-look'
import { AION_MARKETPLACE_ID, entryTitle, isInstallable, type MarketEntry } from './market-catalog'
import { BrandGlyph, EntryGlyph, PluginGlyph } from './PluginGlyph'
import { agentUses } from './plugin-form'
import type { VerifiedPlugin } from './verified-catalog'

/** Agent symbols shown on an installed row; a "+N" after them stands for the others. */
const MAX_MARKS = 3

/** i18n key of a count: the locales hold `<key>_one` and `<key>_many` (the i18n store has no plural rules). */
const plural = (key: string, n: number) => `${key}_${n === 1 ? 'one' : 'many'}`

/** An installed plugin; the whole row opens its page. `icon`: the icon the shell found, if any. */
function InstalledTile({ plugin, icon, agents, onOpen }: { plugin: PluginInfo; icon?: string; agents: AgentProfile[]; onOpen: () => void }) {
  const t = useT()
  const using = agents.filter((a) => agentUses(a, plugin))
  return (
    <li>
      <button type="button" onClick={onOpen} className="pl-row">
        <PluginGlyph plugin={plugin} icon={icon} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold leading-tight">{plugin.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : plugin.name}</span>
          {plugin.error ? (
            <span className="mt-1 flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-300">
              <TriangleAlert className="h-3.5 w-3.5" aria-hidden />
              {t('desktop.plugins.damaged')}
            </span>
          ) : (
            <span className="mt-1 block truncate text-xs text-muted-foreground">
              {using.length > 0 ? t(plural('desktop.plugins.agentsCount', using.length), { count: using.length }) : t('desktop.plugins.noAgents')}
              {plugin.skills.length > 0 ? ` · ${t(plural('desktop.plugins.skillsCount', plugin.skills.length), { count: plugin.skills.length })}` : null}
            </span>
          )}
        </span>
        <span aria-hidden className="pl-marks">
          {using.slice(0, MAX_MARKS).map((a) => {
            const { color, symbol } = lookOf(a)
            return (
              <span key={a.slug} style={colorStyle(color)}>
                <SymbolIcon symbol={symbol} />
              </span>
            )
          })}
          {using.length > MAX_MARKS ? <span className="more">+{using.length - MAX_MARKS}</span> : null}
        </span>
      </button>
    </li>
  )
}

/** Installed plugins on their shelf. */
export function InstalledShelf({ plugins, iconOf, agents, onOpen }: { plugins: PluginInfo[]; iconOf: (p: PluginInfo) => string | undefined; agents: AgentProfile[]; onOpen: (id: string) => void }) {
  return (
    <ul className="pl-shelf">
      {plugins.map((p) => (
        <InstalledTile key={p.id} plugin={p} icon={iconOf(p)} agents={agents} onOpen={() => onOpen(p.id)} />
      ))}
    </ul>
  )
}

/**
 * A plugin the user could add. The name is a button stretched over the box and opens its page; `action` sits above
 * that layer, so it stays a separate target.
 */
function DiscoverTile({ glyph, name, verified, byline, description, action, onOpen }: { glyph: ReactNode; name: string; verified: boolean; byline?: string; description: string; action: ReactNode; onOpen: () => void }) {
  const t = useT()
  return (
    <li className="pl-box">
      <span aria-hidden className="pl-ghost">
        {glyph}
      </span>
      <span className="pl-logo">{glyph}</span>
      <h3 className="mt-4 flex items-center gap-1.5 text-[16px] font-semibold leading-tight tracking-[-0.01em]">
        <button type="button" onClick={onOpen} className="pl-hit truncate text-left">
          {name}
        </button>
        {verified ? <BadgeCheck className="h-4 w-4 shrink-0 text-primary" aria-label={t('desktop.plugins.verifiedBadge')} /> : null}
      </h3>
      <p className="mt-1.5 line-clamp-3 text-[13.5px] leading-normal text-muted-foreground">{description}</p>
      <div className="mt-auto flex min-h-8 items-center justify-between gap-3 pt-4">
        <span className="min-w-0 truncate text-xs text-muted-foreground first-letter:uppercase">{byline}</span>
        <span className="relative z-[1] shrink-0">{action}</span>
      </div>
    </li>
  )
}

/** A connector that ships with the app and is not in use yet: nothing to download, only to set up. */
export function ConnectorTile({ entry, onOpen }: { entry: VerifiedPlugin; onOpen: () => void }) {
  const t = useT()
  return (
    <DiscoverTile
      glyph={<BrandGlyph entry={entry} size="lg" />}
      name={entry.name}
      verified
      byline={entry.services.join(' · ')}
      description={t(`desktop.plugins.catalog.${entry.id}`)}
      onOpen={onOpen}
      action={
        <button type="button" onClick={onOpen} className="pl-btn" aria-label={t('desktop.plugins.setUpNamed', { name: entry.name })}>
          {t('desktop.plugins.setUp')}
        </button>
      }
    />
  )
}

/** What the catalog tiles need from the page, the same for all of them. */
export interface EntryActions {
  icons: Record<string, string>
  /** True when the entry is already installed. */
  isInstalled: (entry: MarketEntry) => boolean
  /** The entry being downloaded (`<marketplace>/<name>`): its button shows a spinner and the others wait. */
  pendingKey: string | null
  onInstall: (entry: MarketEntry) => void
  /** Opens the entry's page (contents and compatibility before installing), or the installed plugin's. */
  onOpen: (entry: MarketEntry) => void
}

/** An entry of a catalog, AION's or another; one that cannot be installed here stays visible with the reason. */
export function EntryTile({ entry, actions }: { entry: MarketEntry; actions: EntryActions }) {
  const t = useT()
  const p = entry.plugin
  const name = entryTitle(p)
  const verified = entry.marketplace === AION_MARKETPLACE_ID
  return (
    <DiscoverTile
      glyph={<EntryGlyph name={p.name} icon={actions.icons[entry.key]} size="lg" />}
      name={name}
      verified={verified}
      // Everything in AION's catalog is by AION: only the category tells its entries apart.
      byline={[verified ? undefined : p.author, p.category].filter(Boolean).join(' · ')}
      description={p.description}
      onOpen={() => actions.onOpen(entry)}
      action={
        actions.isInstalled(entry) ? (
          <span className="inline-flex h-8 items-center gap-1.5 text-[13px] font-medium text-emerald-800 dark:text-emerald-300">
            <CircleCheck className="h-4 w-4" aria-hidden />
            {t('desktop.plugins.marketInstalled')}
          </span>
        ) : isInstallable(p) ? (
          <button type="button" onClick={() => actions.onInstall(entry)} disabled={actions.pendingKey !== null} className="pl-btn" aria-label={t('desktop.plugins.marketInstallNamed', { name })}>
            {actions.pendingKey === entry.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            {t('desktop.plugins.marketInstall')}
          </button>
        ) : (
          <span title={t(`desktop.plugins.unsupportedSource.${p.source.kind === 'unsupported' ? p.source.reason : 'invalid'}`)} className="inline-flex h-8 cursor-help items-center text-[13px] text-muted-foreground">
            {t('desktop.plugins.marketUnavailable')}
          </span>
        )
      }
    />
  )
}
