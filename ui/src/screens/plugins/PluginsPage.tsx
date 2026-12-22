/**
 * The Plugins screen: a gallery of the verified, own, installed and discoverable plugins, and a detail page per plugin.
 *
 * Role: owns the data (plugins, agents, marketplaces through `use-market.ts`), the search, which plugin or skill
 * is open and the dialogs (skill editor, import preview, GitHub link, marketplace sources, remove confirmation).
 * With nothing open it shows `PluginGallery` (verified connectors, the user's own plugins, the installed ones, the
 * marketplace catalog); the header has "New skill" and the menu to import from elsewhere. Installing from the catalog or a link downloads the plugin in the shell and opens
 * the same import preview as a zip, so nothing is installed before the user confirms. Opening a card shows `PluginReader` full
 * width (plugin facts, MCP servers, settings, its skills; a skill opens in the same place); opening a catalog tile
 * shows `MarketEntryView` (contents and compatibility before installing). The gallery stays mounted, hidden, while a
 * detail page is open, so its filters and "show more" survive, and its scroll position is restored on return. The management
 * logic is unchanged from the previous "explorer" layout: same ports, same dialogs. Activation is
 * per agent: a plugin's page has a switch per agent, single skills are chosen in the agent editor (Skills tab). The page is a CSS container (`@container`) so the reader's narrow rules
 * follow the page width, not the window's. Rendered by `screens/Plugins.tsx`.
 */
import { Loader2, Plus, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useData } from '@/data/data-context'
import { isConnector } from '@/data/plugins'
import type { AgentProfile, ImportPreview, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { AddMcpDialog } from './AddMcpDialog'
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog'
import { ImportPluginDialog } from './ImportPluginDialog'
import { LinkDialog } from './LinkDialog'
import { entryTitle, flattenMarkets, searchEntries, type MarketEntry } from './market-catalog'
import { MarketEntryView } from './MarketEntryView'
import { MarketplacesDialog } from './MarketplacesDialog'
import { MarketSection } from './MarketSection'
import { MoreMenu } from './MoreMenu'
import { agentsUsing, pluginErrorText } from './plugin-form'
import { PluginGallery } from './PluginGallery'
import { PluginReader } from './PluginReader'
import { buildTree, isMine, normalizeQuery, reconcileSelection, selectedPlugin, type Selection } from './plugin-tree'
import { SkillEditorDialog } from './SkillEditorDialog'
import { useMarket } from './use-market'
import { VERIFIED_PLUGINS, verifiedMatches } from './verified-catalog'
import './plugins.css'

/** What a removal dialog is about: an imported plugin or a personal skill. */
type Removal = { kind: 'plugin'; plugin: PluginInfo } | { kind: 'skill'; name: string }

export default function PluginsPage() {
  const t = useT()
  const { plugins, profiles } = useData()
  /** Null until the first load finished. */
  const [installed, setInstalled] = useState<PluginInfo[] | null>(null)
  const [agents, setAgents] = useState<AgentProfile[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** The plugin (or skill) open in the detail page; null shows the gallery. */
  const [selection, setSelection] = useState<Selection | null>(null)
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
  /** The scrolling element of the screen, and where the gallery was scrolled when a detail page opened. */
  const scroller = useRef<HTMLDivElement>(null)
  const galleryScroll = useRef(0)
  const market = useMarket()
  const { requestIcons } = market

  /**
   * Re-read plugins and agents; called on mount and after every change. An open plugin that vanished sends
   * the user back to the gallery (reconcileSelection would pick a default plugin, which suits a tree, not a
   * gallery); a vanished skill falls back to its plugin.
   */
  const load = useCallback(async () => {
    try {
      const [list, agentList] = await Promise.all([plugins.list(), profiles.list()])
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
  const startImport = async () => {
    clearMessages()
    setBusy(true)
    try {
      // Null means the user closed the file dialog: nothing to show.
      setPreview(await plugins.importInspect())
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

  /** Shows a detail page and remembers where the gallery was (the page's `Bar` starts it at its top). */
  const openDetail = (show: () => void) => {
    clearMessages()
    if (!selection && !entry) galleryScroll.current = scroller.current?.scrollTop ?? 0
    show()
  }

  /** Back to the gallery, where the user left it. */
  const backToGallery = () => {
    setSelection(null)
    setEntry(null)
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: galleryScroll.current }))
  }

  /** A catalog tile was opened: its page, or the installed plugin's page when it is already installed. */
  const openEntry = (e: MarketEntry) => {
    const installedPlugin = (installed ?? []).find((p) => p.id === e.plugin.name)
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

  // Filter the card sections with the same query. Installed plugins keep the tree's order and rules
  // (a plugin matches by its name or one of its skills). Connectors are listed once, under "Verified".
  const searching = normalizeQuery(query) !== ''
  const installedShown = useMemo(() => buildTree(installed ?? [], query).flatMap((g) => g.nodes.map((n) => n.plugin)).filter((p) => !isConnector(p.id)), [installed, query])
  const verifiedShown = useMemo(() => {
    const q = normalizeQuery(query)
    return q ? VERIFIED_PLUGINS.filter((v) => verifiedMatches(v, q, t(`desktop.plugins.catalog.${v.id}`))) : VERIFIED_PLUGINS
  }, [query, t])
  const marketMatches = useMemo(() => searchEntries(flattenMarkets(market.markets ?? []), query).length, [market.markets, query])
  const installedIds = useMemo(() => new Set((installed ?? []).map((p) => p.id)), [installed])
  const plugin = installed ? selectedPlugin(installed, selection) : undefined

  return (
    // `@container` makes the reader's narrow (720px) rules follow this page's width, not the window's.
    <div ref={scroller} className="@container flex h-full min-h-0 flex-col overflow-y-auto bg-background text-foreground">
      {entry ? (
        <div key={entry.key} className="plugins-view min-h-0">
          <MarketEntryView
            entry={entry}
            icon={market.icons[entry.key]}
            agents={agents}
            onBack={backToGallery}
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
            onBack={backToGallery}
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
            onRuleChanged={(permission) => setInstalled((list) => list?.map((p) => (p.id === plugin.id ? { ...p, permission } : p)) ?? null)}
          />
        </div>
      ) : null}
      {/* Kept mounted while a detail page is open, so the catalog's filters and "show more" survive the visit. */}
      <div className={entry || plugin ? 'hidden' : 'contents'}>
        <div className="plugins-view mx-auto w-full max-w-[1120px] px-8 pb-16 pt-8 @max-[720px]:px-4 @max-[720px]:pt-5">
          <header className="mb-8 flex flex-wrap items-end gap-x-6 gap-y-4">
            <div className="min-w-0 flex-1 basis-[280px]">
              <h1 className="text-[26px] font-bold tracking-[-0.02em]">{t('desktop.plugins.title')}</h1>
              <p className="mt-1 max-w-[60ch] text-[13.5px] text-muted-foreground">{t('desktop.plugins.lead')}</p>
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[11px] border border-border bg-card px-3 text-muted-foreground transition-colors focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-ring sm:w-[260px] sm:flex-none">
                <Search className="h-4 w-4 shrink-0" aria-hidden />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('desktop.plugins.searchLabel')}
                  aria-label={t('desktop.plugins.searchLabel')}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
              <button type="button" onClick={newSkill} className="focus-ring inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-[11px] bg-foreground pl-2.5 pr-3 text-[13px] font-semibold text-background transition-opacity hover:opacity-90">
                <Plus className="h-4 w-4" aria-hidden />
                {t('desktop.plugins.newSkill')}
              </button>
              <MoreMenu busy={busy} onImport={() => void startImport()} onLink={addLink} onAddMcp={addMcp} onSources={market.markets ? manageSources : undefined} />
            </div>
          </header>
          <Messages error={error} notice={notice} className="mb-6" />
          {loadError ? (
            <div role="alert" className="flex flex-col items-start gap-2 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <p>{t('desktop.plugins.loadError', { error: loadError })}</p>
              <button type="button" className="focus-ring h-8 cursor-pointer rounded-[10px] border border-border bg-background px-3 text-[13px] font-medium text-foreground hover:bg-muted" onClick={() => void load()}>
                {t('desktop.plugins.retry')}
              </button>
            </div>
          ) : installed === null ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('desktop.plugins.loading')}
            </p>
          ) : searching && installedShown.length === 0 && verifiedShown.length === 0 && marketMatches === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('desktop.plugins.searchEmpty', { q: query.trim() })}
            </p>
          ) : (
            <PluginGallery
              mine={installedShown.filter(isMine)}
              installed={installedShown.filter((p) => !isMine(p))}
              verified={verifiedShown}
              market={
                market.markets !== null && (!searching || marketMatches > 0) ? (
                  <MarketSection
                    markets={market.markets}
                    refreshing={market.refreshing}
                    icons={market.icons}
                    query={query}
                    installedIds={installedIds}
                    pendingKey={pendingKey}
                    onRequestIcons={requestIcons}
                    onRefresh={() => void market.refresh()}
                    onManage={manageSources}
                    onInstall={(e) => void installEntry(e)}
                    onOpen={openEntry}
                  />
                ) : null
              }
              iconOf={iconOf}
              agents={agents}
              searching={searching}
              onOpen={(pluginId) => openDetail(() => setSelection({ pluginId }))}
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
              ? t('desktop.plugins.uninstallDescription', { name: removing.plugin.name, count: agentsUsing(removing.plugin.id, agents) })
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
