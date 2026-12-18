/**
 * The Plugins screen, "explorer" layout: a tree of plugins and skills on the left, a read-only reader on
 * the right.
 *
 * Role: owns the data (plugins, agents), the selection, the search, the expanded plugins and the dialogs
 * (skill editor, import preview, remove confirmation); the tree and the reader are presentational
 * (`PluginTree.tsx`, `PluginReader.tsx`, rules in `plugin-tree.ts`). There is NO switch to turn a plugin on
 * here: activation is per agent and is chosen in the agent editor (Skills tab) or right after creating or
 * importing something, so agents are only listed. Below 720px of container width the two panes become
 * two steps (tree, then reader with a back button), via a CSS container query on the page itself, so it
 * also reacts to the sidebar opening. Rendered by `screens/Plugins.tsx`.
 */
import { Loader2, PackagePlus, Plus, Search, Server } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useData } from '@/data/data-context'
import type { AgentProfile, ImportPreview, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { AddMcpDialog } from './AddMcpDialog'
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog'
import { ImportPluginDialog } from './ImportPluginDialog'
import { agentsUsing, pluginErrorText } from './plugin-form'
import { PluginReader } from './PluginReader'
import { PluginTree } from './PluginTree'
import { buildTree, normalizeQuery, reconcileSelection, selectedPlugin, type Selection } from './plugin-tree'
import { SkillEditorDialog } from './SkillEditorDialog'

/** Square 32px outline button of the tree header. */
const headBtn =
  'focus-ring flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50'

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
  const [selection, setSelection] = useState<Selection | null>(null)
  /** Narrow mode only: the reader (not the tree) is the visible step. */
  const [deep, setDeep] = useState(false)
  const [query, setQuery] = useState('')
  /** Plugins opened in the tree. The built-in one starts open so skills are visible at once. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['aion']))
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

  /** Re-read plugins and agents; called on mount and after every change. Repairs a selection that vanished. */
  const load = useCallback(async () => {
    try {
      const [list, agentList] = await Promise.all([plugins.list(), profiles.list()])
      setInstalled(list)
      setAgents(agentList)
      setLoadError(null)
      setSelection((sel) => reconcileSelection(list, sel))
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
      // The removed item was open in the reader: go back to the list (narrow mode) before reloading.
      setDeep(false)
      await load()
    } catch (err) {
      setRemoveError(pluginErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  const setOpen = (pluginId: string, open: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (open) next.add(pluginId)
      else next.delete(pluginId)
      return next
    })

  /** Choose a row: a plugin opens (and expands) when picked, a skill keeps its plugin open. */
  const select = (sel: Selection) => {
    setSelection(sel)
    setDeep(true)
    if (installed?.find((p) => p.id === sel.pluginId)?.skills.length) setOpen(sel.pluginId, true)
  }

  const searching = normalizeQuery(query) !== ''
  const groups = useMemo(() => buildTree(installed ?? [], query), [installed, query])
  const plugin = installed ? selectedPlugin(installed, selection) : undefined

  return (
    // `@container` makes the 720px breakpoints follow this page's width, not the window's.
    <div className="@container flex h-full min-h-0 flex-col text-foreground">
      {error ? (
        <p role="alert" className="mx-4 mt-3 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive sm:text-sm">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mx-4 mt-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 sm:text-sm dark:text-emerald-200">
          {notice}
        </p>
      ) : null}
      <div className="grid min-h-0 flex-1 grid-cols-[292px_minmax(0,1fr)] @max-[720px]:grid-cols-1">
        <section aria-label={t('desktop.plugins.title')} className={cn('flex min-h-0 flex-col border-r border-border bg-card @max-[720px]:border-r-0', deep && '@max-[720px]:hidden')}>
          <div className="px-3 pb-2.5 pt-3.5">
            <div className="mb-2.5 flex items-center gap-1.5">
              <h1 className="min-w-0 flex-1 truncate pl-1.5 text-2xl font-bold tracking-tight text-foreground">{t('desktop.plugins.title')}</h1>
              <button
                type="button"
                className={headBtn}
                onClick={() => {
                  clearMessages()
                  setEditing(null)
                }}
                title={t('desktop.plugins.newSkill')}
                aria-label={t('desktop.plugins.newSkill')}
              >
                <Plus className="h-4 w-4" aria-hidden />
              </button>
              <button type="button" className={headBtn} onClick={() => { clearMessages(); setAddingMcp(true) }} title={t('desktop.plugins.addMcp')} aria-label={t('desktop.plugins.addMcp')}>
                <Server className="h-4 w-4" aria-hidden />
              </button>
              <button type="button" className={headBtn} onClick={() => void startImport()} disabled={busy} title={t('desktop.plugins.import')} aria-label={t('desktop.plugins.import')}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <PackagePlus className="h-4 w-4" aria-hidden />}
              </button>
            </div>
            <label className="flex h-8 items-center gap-2 rounded-[11px] border border-border bg-background px-2.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('desktop.plugins.searchLabel')}
                aria-label={t('desktop.plugins.searchLabel')}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
              />
            </label>
          </div>
          {loadError ? (
            <div role="alert" className="flex flex-col items-start gap-2 px-4 py-3 text-sm text-destructive">
              <p>{t('desktop.plugins.loadError', { error: loadError })}</p>
              <button type="button" className="focus-ring h-8 cursor-pointer rounded-[10px] border border-border bg-background px-3 text-[13px] font-medium text-foreground hover:bg-muted" onClick={() => void load()}>
                {t('desktop.plugins.retry')}
              </button>
            </div>
          ) : installed === null ? (
            <p role="status" className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('desktop.plugins.loading')}
            </p>
          ) : groups.length === 0 ? (
            <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
              {t('desktop.plugins.searchEmpty', { q: query.trim() })}
            </p>
          ) : (
            <PluginTree groups={groups} selection={selection} expanded={expanded} searching={searching} onSelect={select} onToggle={setOpen} />
          )}
        </section>

        <main className={cn('min-h-0 min-w-0 overflow-y-auto bg-background', !deep && '@max-[720px]:hidden')}>
          {plugin ? (
            <PluginReader
              key={`${plugin.id}/${selection?.skill ?? ''}`}
              plugin={plugin}
              skillName={selection?.skill}
              agents={agents}
              refreshToken={refreshToken}
              onBack={() => setDeep(false)}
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
              onNewSkill={() => {
                clearMessages()
                setEditing(null)
              }}
            />
          ) : (
            <p className="px-7 py-6 text-sm text-muted-foreground">{installed ? t('desktop.plugins.selectHint') : null}</p>
          )}
        </main>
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
