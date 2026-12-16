/**
 * The Plugins screen: installed plugins (with import and uninstall) and the user's own skills.
 *
 * Role: a plugin is a folder in the Claude plugin format that carries skills (MCP servers later). The page
 * has two tabs: "Plugins" (the built-in AION plugin and imported ones, with how many agents use each) and
 * "My skills" (create, edit, delete). There is NO switch to turn a plugin on here: activation is per agent
 * and is chosen in the agent editor (Skills tab) or right after creating or importing something.
 * Layout follows `screens/agents/AgentsPage.tsx`. Rendered by `screens/Plugins.tsx`.
 */
import { useCallback, useEffect, useState } from 'react'
import { Loader2, PackagePlus, Pencil, Plus, Puzzle, Sparkles, Trash2 } from 'lucide-react'

import { primaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import { BUILTIN_PLUGIN_ID, PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile, ImportPreview, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog'
import { ImportPluginDialog } from './ImportPluginDialog'
import { agentsUsing, pluginErrorText } from './plugin-form'
import { SkillEditorDialog } from './SkillEditorDialog'

/** Square icon button of a row. */
const iconBtn =
  'focus-ring cursor-pointer rounded-xl p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50 dark:hover:bg-zinc-800'

/** What a removal dialog is about: an imported plugin or a personal skill. */
type Removal = { kind: 'plugin'; plugin: PluginInfo } | { kind: 'skill'; name: string }

/** One installed plugin: name, origin, version, description, skills and use count. */
function PluginCard({ plugin, usedBy, busy, onUninstall }: { plugin: PluginInfo; usedBy: number; busy: boolean; onUninstall?: () => void }) {
  const t = useT()
  return (
    <li className="flex h-full flex-col rounded-3xl border border-border/80 bg-card/60 p-5 shadow-xs dark:border-white/10">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground">{plugin.name}</h2>
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground dark:bg-zinc-800">
              {plugin.origin === 'builtin' ? t('desktop.plugins.builtin') : t('desktop.plugins.imported')}
            </span>
            {plugin.version ? <span className="text-[11px] text-muted-foreground">v{plugin.version}</span> : null}
          </div>
          {plugin.description ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{plugin.description}</p> : null}
        </div>
        {onUninstall ? (
          <button
            type="button"
            className={cn(iconBtn, 'shrink-0 hover:text-destructive')}
            onClick={onUninstall}
            disabled={busy}
            title={t('desktop.plugins.uninstall')}
            aria-label={`${t('desktop.plugins.uninstall')}: ${plugin.name}`}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {plugin.error ? (
        <p role="alert" className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          {t('desktop.plugins.damagedDetail', { error: plugin.error })}
        </p>
      ) : (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {plugin.skills.map((s) => (
            <li key={s.name} title={s.description} className="rounded-lg bg-muted/70 px-2 py-1 font-mono text-[11px] dark:bg-zinc-800">
              {s.name}
            </li>
          ))}
        </ul>
      )}
      {plugin.mcpServers.length > 0 ? <p className="mt-3 text-xs text-muted-foreground">{t('desktop.plugins.mcpNotYet', { names: plugin.mcpServers.join(', ') })}</p> : null}
      {/* `mt-auto` keeps the footer at the bottom when cards of a row have different heights. */}
      <p className="mt-auto pt-4 text-xs text-muted-foreground">{t('desktop.plugins.usedBy', { count: usedBy })}</p>
    </li>
  )
}

export default function PluginsPage() {
  const t = useT()
  const { plugins, profiles } = useData()
  const [tab, setTab] = useState<'plugins' | 'skills'>('plugins')
  /** Null until the first load finished. */
  const [installed, setInstalled] = useState<PluginInfo[] | null>(null)
  const [agents, setAgents] = useState<AgentProfile[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Skill editor: a skill name to edit, null to create one, undefined when closed. */
  const [editing, setEditing] = useState<string | null | undefined>(undefined)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [removing, setRemoving] = useState<Removal | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  /** Re-read plugins and agents; called on mount and after every change. */
  const load = useCallback(async () => {
    try {
      const [list, agentList] = await Promise.all([plugins.list(), profiles.list()])
      setInstalled(list)
      setAgents(agentList)
    } catch (err) {
      setError(pluginErrorText(err, t))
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
      await load()
    } catch (err) {
      setRemoveError(pluginErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  const personal = installed?.find((p) => p.id === PERSONAL_PLUGIN_ID)
  // The personal plugin has its own tab; the first tab lists the rest.
  const others = installed?.filter((p) => p.id !== PERSONAL_PLUGIN_ID) ?? []

  const tabBtn = (id: 'plugins' | 'skills', label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      onClick={() => setTab(id)}
      className={cn(
        'focus-ring h-8 rounded-[10px] px-3.5 text-sm font-medium transition-colors',
        tab === id ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </button>
  )

  return (
    // The shell does not scroll its content: the page owns its scroll area.
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl px-4 py-6 text-foreground sm:px-6">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
              <Puzzle className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">{t('desktop.plugins.title')}</h1>
              <p className="text-sm text-muted-foreground">{t('desktop.plugins.subtitle')}</p>
            </div>
          </div>
          {tab === 'plugins' ? (
            <button type="button" onClick={() => void startImport()} disabled={busy} className={cn(primaryBtn, 'focus-ring h-9')}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <PackagePlus className="h-4 w-4" aria-hidden />}
              {t('desktop.plugins.import')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                clearMessages()
                setEditing(null)
              }}
              className={cn(primaryBtn, 'focus-ring h-9')}
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t('desktop.plugins.newSkill')}
            </button>
          )}
        </header>

        <div role="tablist" aria-label={t('desktop.plugins.title')} className="mb-5 inline-flex rounded-xl border border-border bg-background p-0.5">
          {tabBtn('plugins', t('desktop.plugins.tabPlugins'))}
          {tabBtn('skills', t('desktop.plugins.tabSkills'))}
        </div>

        {error ? (
          <p role="alert" className="mb-5 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive sm:text-sm">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="mb-5 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 sm:text-sm dark:text-emerald-200">
            {notice}
          </p>
        ) : null}

        {installed === null && !error ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t('desktop.plugins.loading')}
          </p>
        ) : null}

        {installed && tab === 'plugins' ? (
          <ul className="grid grid-cols-1 items-stretch gap-5 md:grid-cols-2">
            {others.map((plugin) => (
              <PluginCard
                key={plugin.id}
                plugin={plugin}
                usedBy={agentsUsing(plugin.id, agents)}
                busy={busy}
                // The built-in plugin ships with the app: it can be switched off per agent but not removed.
                onUninstall={
                  plugin.id === BUILTIN_PLUGIN_ID
                    ? undefined
                    : () => {
                        clearMessages()
                        setRemoveError(null)
                        setRemoving({ kind: 'plugin', plugin })
                      }
                }
              />
            ))}
          </ul>
        ) : null}

        {installed && tab === 'skills' ? (
          personal && personal.skills.length > 0 ? (
            <ul className="divide-y divide-border/50 overflow-hidden rounded-3xl border border-border/80 bg-card/60 dark:border-white/10">
              {personal.skills.map((skill) => (
                <li key={skill.name} className="flex items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[13px] font-medium">{skill.name}</p>
                    <p className="truncate text-xs text-muted-foreground" title={skill.description}>
                      {skill.description}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center">
                    <button
                      type="button"
                      className={iconBtn}
                      onClick={() => {
                        clearMessages()
                        setEditing(skill.name)
                      }}
                      title={t('myProfilesPage.edit')}
                      aria-label={`${t('myProfilesPage.edit')}: ${skill.name}`}
                    >
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className={cn(iconBtn, 'hover:text-destructive')}
                      onClick={() => {
                        clearMessages()
                        setRemoveError(null)
                        setRemoving({ kind: 'skill', name: skill.name })
                      }}
                      title={t('myProfilesPage.delete')}
                      aria-label={`${t('myProfilesPage.delete')}: ${skill.name}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-col items-center gap-2 rounded-3xl border border-dashed border-border px-6 py-10 text-center">
              <Sparkles className="h-6 w-6 text-muted-foreground" aria-hidden />
              <p className="text-sm font-semibold">{t('desktop.plugins.skillsEmpty')}</p>
              <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{t('desktop.plugins.skillsEmptyHint')}</p>
            </div>
          )
        ) : null}
      </div>

      {editing !== undefined ? (
        <SkillEditorDialog
          skillName={editing}
          agents={agents}
          onSaved={() => {
            setEditing(undefined)
            setNotice(t('myProfilesPage.saved'))
            void load()
          }}
          onClose={() => setEditing(undefined)}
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
          confirmLabel={removing.kind === 'plugin' ? t('desktop.plugins.uninstall') : t('myProfilesPage.delete_confirm')}
          busy={busy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </div>
  )
}
