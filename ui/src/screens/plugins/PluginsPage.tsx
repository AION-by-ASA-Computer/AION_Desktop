/**
 * The Plugins screen: a short gallery of what is installed and what can be added, a page per section, a page per plugin.
 *
 * Role: owns the data (plugins, agents, marketplaces through `use-market.ts`), the search, what is open and the
 * dialogs (skill editor, import preview, GitHub link, marketplace sources, remove confirmation).
 * Three levels, one at a time:
 * 1. `PluginGallery`: a few boxes per section. The header has the search and the actions for the whole screen: read
 *    plugins and catalogs again, choose the sources, add from elsewhere. Skills are created in "My skills".
 * 2. `SectionPage` ("Show all"): one section in full, with the same search.
 * 3. `PluginReader` for an installed plugin, or `MarketEntryView` for a catalog entry (contents and compatibility
 *    before installing). Installing downloads the plugin in the shell and opens the same import preview as a zip,
 *    so nothing is installed before the user confirms.
 * The level below stays mounted, hidden, so its filters and "show more" survive, and its scroll position is restored
 * on return. Activation is per agent, for a whole plugin or for one skill. The page is a CSS container (`@container`)
 * so its narrow rules follow the page width, not the window's. Rendered by `screens/Plugins.tsx`.
 */
import { Loader2, RefreshCw, Search, Store } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useData } from '@/data/data-context'
import { isConnector } from '@/data/plugins'
import type { AgentProfile, ImportPreview, MarketView, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { AddMcpDialog } from './AddMcpDialog'
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog'
import { ImportPluginDialog } from './ImportPluginDialog'
import { LinkDialog } from './LinkDialog'
import { entryTitle, flattenMarkets, installedOf, searchEntries, splitVerified, type MarketEntry } from './market-catalog'
import { MarketEntryView } from './MarketEntryView'
import { MarketplacesDialog } from './MarketplacesDialog'
import { MarketError } from './MarketSection'
import { MoreMenu } from './MoreMenu'
import { agentUses, pluginErrorText } from './plugin-form'
import { PluginGallery, type SectionId } from './PluginGallery'
import { PluginReader } from './PluginReader'
import type { EntryActions } from './PluginTiles'
import { buildTree, isMine, normalizeQuery, reconcileSelection, selectedPlugin, type Selection } from './plugin-tree'
import { SectionPage } from './SectionPage'
import { SkillEditorDialog } from './SkillEditorDialog'
import { useMarket } from './use-market'
import { VERIFIED_PLUGINS, verifiedInUse, verifiedMatches } from './verified-catalog'
import './plugins.css'

/** What a removal dialog is about: an imported plugin or a personal skill. */
type Removal = { kind: 'plugin'; plugin: PluginInfo } | { kind: 'skill'; name: string }

export default function PluginsPage() {
  const t = useT()
  const { plugins, profiles } = useData()
  /** Null until the first load finished. */
  const [stored, setInstalled] = useState<PluginInfo[] | null>(null)
  const [agents, setAgents] = useState<AgentProfile[]>([])
  /** Ids of the connectors whose company app is filled in. */
  const [configured, setConfigured] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** The plugin (or skill) open in the detail page; null shows the gallery. */
  const [selection, setSelection] = useState<Selection | null>(null)
  /** The section whose "Show all" page is open; null shows the gallery. A detail page may be open above it. */
  const [section, setSection] = useState<SectionId | null>(null)
  const [query, setQuery] = useState('')
  /** Bumped after a skill edit so the reader re-reads the text. */
  const [refreshToken, setRefreshToken] = useState(0)
  /** Skill editor: a skill name to edit, null to create one, undefined when closed. */
  const [editing, setEditing] = useState<string | null | undefined>(undefined)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [removing, setRemoving] = useState<Removal | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** The "add MCP server" dialog is open. */
  const [addingMcp, setAddingMcp] = useState(false)
  /** The "install from GitHub" dialog is open. */
  const [linking, setLinking] = useState(false)
  /** The marketplace sources dialog is open. */
  const [managing, setManaging] = useState(false)
  /** Catalog entry being downloaded (`<marketplace>/<name>`); its button shows a spinner. */
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  /** The catalog entry whose page is open (before installing); null when none is. */
  const [entry, setEntry] = useState<MarketEntry | null>(null)
  /** Icons of the imported plugins that no catalog knows, by plugin id. */
  const [ownIcons, setOwnIcons] = useState<Record<string, string>>({})
  /** The scrolling element of the screen, and where the gallery and the section page were when something opened above. */
  const scroller = useRef<HTMLDivElement>(null)
  const galleryScroll = useRef(0)
  const sectionScroll = useRef(0)
  const market = useMarket()
  const { requestIcons, markets } = market
  // A plugin's own files often carry only its id ("clickup"): show the name its catalog gives it ("ClickUp"), so it
  // is called the same before and after installing.
  const installed = useMemo(() => {
    const names = new Map(flattenMarkets(markets ?? []).map((e) => [e.key, entryTitle(e.plugin)]))
    return stored?.map((p) => ({ ...p, name: (p.source?.marketplace && names.get(`${p.source.marketplace}/${p.id}`)) || p.name })) ?? null
  }, [stored, markets])

  /**
   * Re-read plugins and agents; called on mount and after every change. An open plugin that vanished sends
   * the user back to the gallery (reconcileSelection would pick a default plugin, which suits a tree, not a
   * gallery); a vanished skill falls back to its plugin.
   */
  const load = useCallback(async () => {
    try {
      // A connector whose state cannot be read counts as not configured: it stays under "Verified".
      const connector = (id: string) => plugins.connectorStatus(id).then((s) => (s.configured ? [id] : []), () => [])
      const [list, agentList, ready] = await Promise.all([plugins.list(), profiles.list(), Promise.all(VERIFIED_PLUGINS.map((v) => connector(v.pluginId)))])
      setConfigured(new Set(ready.flat()))
      setInstalled(list)
      setAgents(agentList)
      setLoadError(null)
      setSelection((sel) => (sel && selectedPlugin(list, sel) ? reconcileSelection(list, sel) : null))
    } catch (err) {
      setLoadError(pluginErrorText(err, t))
    }
  }, [plugins, profiles, t])

  useEffect(() => {
    // State is written only after the awaited port calls, never synchronously in the effect body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  /** Drop the messages of the previous action, so a new one never shows a stale result. */
  const clearMessages = () => {
    setError(null)
    setNotice(null)
  }

  /** Step one of an import: the shell opens the file dialog and stages the choice; the preview dialog follows. */
  const startImport = async (kind: 'folder' | 'file') => {
    clearMessages()
    setBusy(true)
    try {
      // Null means the user closed the file dialog: nothing to show.
      setPreview(await plugins.importInspect(kind))
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  const confirmRemove = async () => {
    if (!removing) return
    setRemoveError(null)
    setBusy(true)
    try {
      if (removing.kind === 'plugin') await plugins.uninstall(removing.plugin.id)
      else await plugins.deleteSkill(removing.name)
      setNotice(removing.kind === 'plugin' ? t('desktop.plugins.uninstalled') : t('desktop.plugins.skillDeleted'))
      setRemoving(null)
      // An uninstalled plugin was open: back to the gallery before reloading.
      if (removing.kind === 'plugin') setSelection(null)
      await load()
    } catch (err) {
      setRemoveError(pluginErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  /** Step one of installing a catalog entry: the shell downloads it at the catalog's commit and stages it. */
  const installEntry = async (entry: MarketEntry) => {
    clearMessages()
    setPendingKey(entry.key)
    try {
      setPreview(await plugins.marketInspect(entry.marketplace, entry.plugin.name))
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setPendingKey(null)
    }
  }

  /** Shows a detail page and remembers where the list below was (the page's `Bar` starts it at its top). */
  const openDetail = (show: () => void) => {
    clearMessages()
    if (!selection && !entry) (section ? sectionScroll : galleryScroll).current = scroller.current?.scrollTop ?? 0
    show()
  }

  /** Opens the "Show all" page of a section. */
  const openSection = (id: SectionId) => {
    clearMessages()
    galleryScroll.current = scroller.current?.scrollTop ?? 0
    setSection(id)
  }

  /** From a section page back to the gallery, where the user left it. */
  const closeSection = () => {
    clearMessages()
    setSection(null)
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: galleryScroll.current }))
  }

  /** From a detail page back to the list it was opened from (gallery or section page), where the user left it. */
  const backToList = () => {
    // The connector's page is where it gets configured: its card may have to change section.
    if (selection && isConnector(selection.pluginId)) void load()
    setSelection(null)
    setEntry(null)
    const top = (section ? sectionScroll : galleryScroll).current
    requestAnimationFrame(() => scroller.current?.scrollTo({ top }))
  }

  /** A catalog tile was opened: its page, or the installed plugin's page when it is already installed. */
  const openEntry = (e: MarketEntry) => {
    const installedPlugin = installedOf(e, installed ?? [])
    openDetail(() => (installedPlugin ? setSelection({ pluginId: installedPlugin.id }) : setEntry(e)))
  }

  // Installed plugins that came from a marketplace show that entry's icon: ask for them once the list is known.
  useEffect(() => {
    const keys = (installed ?? []).flatMap((p) => (p.source?.marketplace ? [`${p.source.marketplace}/${p.id}`] : []))
    if (keys.length) requestIcons(keys)
  }, [installed, requestIcons])

  // The other imported ones have the logo of their site or repository, which the shell looks up and caches.
  useEffect(() => {
    if (!installed?.some((p) => p.origin === 'import' && !p.source?.marketplace)) return
    // Icons are decoration: on failure the generic tiles stay.
    void plugins.pluginIcons().then(setOwnIcons, () => {})
  }, [installed, plugins])

  /** Icon the shell found for an installed plugin. */
  const iconOf = (p: PluginInfo) => (p.source?.marketplace ? market.icons[`${p.source.marketplace}/${p.id}`] : ownIcons[p.id])

  /** Open the skill editor on a new skill. */
  const newSkill = () => {
    clearMessages()
    setEditing(null)
  }

  /** Open the "add MCP server" dialog. */
  const addMcp = () => {
    clearMessages()
    setAddingMcp(true)
  }

  /** Open the "install from GitHub" dialog. */
  const addLink = () => {
    clearMessages()
    setLinking(true)
  }

  /** Open the marketplace sources dialog. */
  const manageSources = () => {
    clearMessages()
    setManaging(true)
  }

  /** Read everything again: what is installed, and the catalogs from GitHub. */
  const refreshAll = async () => {
    clearMessages()
    const [, markets] = await Promise.all([load(), market.refresh()])
    // A single catalog that failed has its own warning; here only the outcome of the whole action.
    if (!markets) setError(t('desktop.plugins.refreshFailed'))
    else if (!markets.some((m) => m.error)) setNotice(t('desktop.plugins.refreshed'))
  }

  // Filter the card sections with the same query. Installed plugins keep the tree's order and rules
  // (a plugin matches by its name or one of its skills). A connector is listed
  // once: under "Installed" when it is in use, under "Verified" until then.
  const searching = normalizeQuery(query) !== ''
  const connectorsShown = useMemo(() => {
    const q = normalizeQuery(query)
    return q ? VERIFIED_PLUGINS.filter((v) => verifiedMatches(v, q, t(`desktop.plugins.catalog.${v.id}`))) : VERIFIED_PLUGINS
  }, [query, t])
  const verifiedShown = useMemo(() => connectorsShown.filter((v) => !verifiedInUse(v, configured, agents)), [connectorsShown, configured, agents])
  const installedShown = useMemo(() => {
    const others = buildTree(installed ?? [], query).flatMap((g) => g.nodes.map((n) => n.plugin)).filter((p) => !isConnector(p.id))
    const inUse = connectorsShown.filter((v) => verifiedInUse(v, configured, agents)).flatMap((v) => installed?.find((p) => p.id === v.pluginId) ?? [])
    // The user's own plugins first: the gallery shows only the first few.
    return [...others.filter(isMine), ...others.filter((p) => !isMine(p)), ...inUse]
  }, [installed, query, connectorsShown, configured, agents])
  // AION's own catalog goes in the "Verified" section, every other marketplace in the "Marketplace" one.
  const { verified: aionMarket, others: publicMarkets } = useMemo(() => splitVerified(market.markets ?? []), [market.markets])
  const aionEntries = useMemo(() => flattenMarkets(aionMarket ? [aionMarket] : []), [aionMarket])
  const publicEntries = useMemo(() => flattenMarkets(publicMarkets), [publicMarkets])
  const aionShown = useMemo(() => searchEntries(aionEntries, query), [aionEntries, query])
  const publicShown = useMemo(() => searchEntries(publicEntries, query), [publicEntries, query])
  const isInstalled = useCallback((e: MarketEntry) => installedOf(e, installed ?? []) !== undefined, [installed])
  const plugin = installed ? selectedPlugin(installed, selection) : undefined

  const actions: EntryActions = { icons: market.icons, isInstalled, pendingKey, onInstall: (e) => void installEntry(e), onOpen: openEntry }
  const openPlugin = (pluginId: string) => openDetail(() => setSelection({ pluginId }))
  /** Oldest reading among the catalogs, for the tooltip of "Refresh". */
  const readAt = (market.markets ?? []).flatMap((m) => (m.catalog ? [m.catalog.fetchedAt] : []))
  const errorsOf = (list: MarketView[]) => list.map((m) => <MarketError key={m.id} market={m} />)

  const searchField = (
    <label className="flex h-10 w-full items-center gap-2.5 rounded-[13px] bg-foreground/[0.06] px-3.5 text-muted-foreground transition-colors focus-within:bg-foreground/[0.04] focus-within:ring-2 focus-within:ring-ring">
      <Search className="h-4 w-4 shrink-0" aria-hidden />
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('desktop.plugins.searchLabel')}
        aria-label={t('desktop.plugins.searchLabel')}
        className="min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  )
  const catalogTools = (
    <>
      <button
        type="button"
        onClick={() => void refreshAll()}
        disabled={market.refreshing}
        title={readAt.length > 0 ? t('desktop.plugins.refreshHint', { when: new Date(Math.min(...readAt) * 1000).toLocaleString() }) : undefined}
        className="pl-btn tall"
      >
        <RefreshCw className={cn(market.refreshing && 'motion-safe:animate-spin')} aria-hidden />
        {t(market.refreshing ? 'desktop.plugins.refreshing' : 'desktop.plugins.refresh')}
      </button>
      <button type="button" onClick={manageSources} disabled={!market.markets} title={t('desktop.plugins.sourcesSubtitle')} className="pl-btn tall">
        <Store aria-hidden />
        {t('desktop.plugins.marketSources')}
      </button>
    </>
  )

  return (
    // `@container` makes the reader's narrow (720px) rules follow this page's width, not the window's.
    <div ref={scroller} className="@container flex h-full min-h-0 flex-col overflow-y-auto bg-background text-foreground">
      {entry ? (
        <div key={entry.key} className="plugins-view min-h-0">
          <MarketEntryView
            entry={entry}
            icon={market.icons[entry.key]}
            agents={agents}
            onBack={backToList}
            onInstalled={(pluginId) => {
              setNotice(t('desktop.plugins.installed', { name: entryTitle(entry.plugin) }))
              // Reload first, so the plugin page finds the new plugin instead of flashing the gallery.
              void load().then(() => {
                setEntry(null)
                setSelection({ pluginId })
              })
            }}
          />
        </div>
      ) : plugin ? (
        <div key={plugin.id} className="plugins-view min-h-0">
          <Messages error={error} notice={notice} className="mx-auto mt-4 w-[calc(100%-4rem)] max-w-[1116px] @max-[720px]:w-[calc(100%-2rem)]" />
          <PluginReader
            key={`${plugin.id}/${selection?.skill ?? ''}`}
            plugin={plugin}
            icon={iconOf(plugin)}
            skillName={selection?.skill}
            agents={agents}
            refreshToken={refreshToken}
            onBack={backToList}
            onOpenPlugin={() => setSelection({ pluginId: plugin.id })}
            onOpenSkill={(name) => setSelection({ pluginId: plugin.id, skill: name })}
            onEditSkill={(name) => {
              clearMessages()
              setEditing(name)
            }}
            onDeleteSkill={(name) => {
              clearMessages()
              setRemoveError(null)
              setRemoving({ kind: 'skill', name })
            }}
            onUninstall={() => {
              clearMessages()
              setRemoveError(null)
              setRemoving({ kind: 'plugin', plugin })
            }}
            onNewSkill={newSkill}
            onAgentChanged={(saved) => setAgents((list) => list.map((a) => (a.slug === saved.slug ? saved : a)))}
            onLaunchChanged={() => void load()}
            onRuleChanged={(permission) => setInstalled((list) => list?.map((p) => (p.id === plugin.id ? { ...p, permission } : p)) ?? null)}
          />
        </div>
      ) : null}
      {/* Kept mounted while a detail page is open, so the category and "show more" survive the visit. */}
      {section && installed ? (
        <div className={entry || plugin ? 'hidden' : 'contents'}>
          <div key={section} className="plugins-view min-h-0">
            <SectionPage
              section={section}
              query={query}
              search={searchField}
              tools={catalogTools}
              notices={
                <>
                  <Messages error={error} notice={notice} className="mb-5" />
                  {section === 'installed' ? null : errorsOf(section === 'verified' ? (aionMarket ? [aionMarket] : []) : publicMarkets)}
                </>
              }
              entries={section === 'verified' ? aionEntries : publicEntries}
              connectors={verifiedShown}
              installed={installedShown}
              agents={agents}
              actions={actions}
              iconOf={iconOf}
              onRequestIcons={requestIcons}
              onOpen={openPlugin}
              onBack={closeSection}
            />
          </div>
        </div>
      ) : null}
      <div className={entry || plugin || section ? 'hidden' : 'contents'}>
        <div className="plugins-view mx-auto w-full max-w-[1140px] px-8 pb-16 pt-[30px] @max-[820px]:px-5 @max-[820px]:pt-6">
          <header className="mb-9">
            <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
              <div className="min-w-0 flex-1 basis-[300px]">
                <h1 className="text-[24px] font-bold tracking-[-0.025em]">{t('desktop.plugins.title')}</h1>
                <p className="mt-1 max-w-[60ch] text-[14px] text-muted-foreground">{t('desktop.plugins.lead')}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {catalogTools}
                <MoreMenu busy={busy} onImport={(kind) => void startImport(kind)} onLink={addLink} onAddMcp={addMcp} />
              </div>
            </div>
            <div className="mt-5">{searchField}</div>
          </header>
          <Messages error={error} notice={notice} className="mb-6" />
          {loadError ? (
            <div role="alert" className="flex flex-col items-start gap-2 rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <p>{t('desktop.plugins.loadError', { error: loadError })}</p>
              <button type="button" className="pl-btn" onClick={() => void load()}>
                {t('desktop.plugins.retry')}
              </button>
            </div>
          ) : installed === null ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('desktop.plugins.loading')}
            </p>
          ) : searching && installedShown.length + verifiedShown.length + aionShown.length + publicShown.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('desktop.plugins.searchEmpty', { q: query.trim() })}
            </p>
          ) : (
            <PluginGallery
              installed={installedShown}
              connectors={verifiedShown}
              verified={aionShown}
              market={publicShown}
              marketLoading={market.markets === null || (market.refreshing && publicEntries.length === 0)}
              notices={market.markets?.some((m) => m.error) ? <div className="mt-8 [&>:last-child]:mb-0">{errorsOf(market.markets)}</div> : null}
              agents={agents}
              searching={searching}
              actions={actions}
              iconOf={iconOf}
              onRequestIcons={requestIcons}
              onOpen={openPlugin}
              onShowAll={openSection}
            />
          )}
        </div>
      </div>

      {editing !== undefined ? (
        <SkillEditorDialog
          skillName={editing}
          agents={agents}
          onSaved={() => {
            setEditing(undefined)
            setNotice(t('myProfilesPage.saved'))
            setRefreshToken((n) => n + 1)
            void load()
          }}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
      {addingMcp ? (
        <AddMcpDialog
          onStaged={(staged) => {
            setAddingMcp(false)
            setPreview(staged)
          }}
          onClose={() => setAddingMcp(false)}
        />
      ) : null}
      {linking ? (
        <LinkDialog
          onStaged={(staged) => {
            setLinking(false)
            setPreview(staged)
          }}
          onClose={() => setLinking(false)}
        />
      ) : null}
      {managing && market.markets ? (
        <MarketplacesDialog markets={market.markets} onChanged={market.setMarkets} onClose={() => setManaging(false)} />
      ) : null}
      {preview ? (
        <ImportPluginDialog
          preview={preview}
          agents={agents}
          onInstalled={() => {
            setPreview(null)
            setNotice(t('desktop.plugins.installed', { name: preview.plugin.name }))
            void load()
          }}
          onClose={() => setPreview(null)}
        />
      ) : null}
      {removing ? (
        <ConfirmRemoveDialog
          title={removing.kind === 'plugin' ? t('desktop.plugins.uninstallTitle') : t('desktop.plugins.deleteSkillTitle')}
          subtitle={removing.kind === 'plugin' ? removing.plugin.name : removing.name}
          description={
            removing.kind === 'plugin'
              ? t('desktop.plugins.uninstallDescription', { name: removing.plugin.name, count: agents.filter((a) => agentUses(a, removing.plugin)).length })
              : t('desktop.plugins.deleteSkillDescription', { name: removing.name })
          }
          confirmLabel={removing.kind === 'plugin' ? t('desktop.plugins.uninstall') : t('desktop.plugins.deleteSkillConfirm')}
          busy={busy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </div>
  )
}

/** Result of the last action (error or confirmation), above the gallery or the detail page. */
function Messages({ error, notice, className }: { error: string | null; notice: string | null; className: string }) {
  if (error) {
    return (
      <p role="alert" className={cn(className, 'rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive sm:text-sm')}>
        {error}
      </p>
    )
  }
  if (notice) {
    return (
      <p role="status" className={cn(className, 'rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 sm:text-sm dark:text-emerald-200')}>
        {notice}
      </p>
    )
  }
  return null
}
