/**
 * The reader of the Plugins page (right pane): shows the selected plugin or skill, read-only.
 *
 * Role: two views. A *plugin* shows description, origin, version, the agents that use it, scripts / MCP
 * servers (with their status and sign-in actions) / settings form / ignored components, a damage notice
 * and the list of its skills. A *skill* shows its
 * breadcrumb, "when it is used", technical name, the agents where it is active and the full
 * instructions, as text or as the raw `SKILL.md`. Agents are listed only: activation is per agent and
 * lives in the agent editor, so no switch here. Actions: edit/delete for personal skills, uninstall for
 * imported plugins. The skill body is loaded on demand through `plugins.readSkill`.
 * Used by: `PluginsPage.tsx`.
 */
import { ArrowLeft, ChevronRight, FileText, Loader2, Pencil, Sparkles, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import { primaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile, PluginInfo, SkillContent, SkillSummary } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { isPluginOn, isSkillOn } from '../agents/skill-selection'
import { McpServerList } from './McpServerList'
import { pluginErrorText } from './plugin-form'
import { PluginConfigForm } from './PluginConfigForm'
import { bodyWithoutTitle } from './plugin-tree'
import { SkillMarkdown } from './SkillMarkdown'

/** Square 32px ghost button of the top bar. */
const barBtn =
  'focus-ring inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-border bg-background px-2.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50'

/** Background colours of the initials chips (decorative: the name always follows). */
const CHIP_COLORS = ['bg-red-700', 'bg-sky-700', 'bg-emerald-700', 'bg-violet-700', 'bg-amber-700']

/** Agents that use something, as small chips; "No agent" when none does. */
function AgentChips({ agents }: { agents: AgentProfile[] }) {
  const t = useT()
  if (agents.length === 0) return <span className="text-muted-foreground">{t('desktop.plugins.noAgents')}</span>
  return (
    <>
      {agents.map((a) => (
        <span key={a.slug} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              'flex h-[18px] w-[18px] items-center justify-center rounded-full text-[8px] font-bold uppercase text-white',
              CHIP_COLORS[[...a.slug].reduce((n, c) => n + c.charCodeAt(0), 0) % CHIP_COLORS.length],
            )}
          >
            {a.name.slice(0, 2)}
          </span>
          {a.name}
        </span>
      ))}
    </>
  )
}

/** One label/value row of a facts list. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap gap-x-3.5 gap-y-1 break-words">{children}</dd>
    </>
  )
}

/** Sticky top bar: optional back button (narrow mode), breadcrumb, then the page's actions. */
function Bar({ onBack, children, actions }: { onBack: () => void; children: ReactNode; actions?: ReactNode }) {
  const t = useT()
  return (
    <div className="sticky top-0 z-10 flex min-h-[52px] items-center gap-2 border-b border-border bg-background px-7 py-2 text-[13px] @max-[720px]:px-4">
      <button type="button" onClick={onBack} aria-label={t('desktop.plugins.back')} title={t('desktop.plugins.back')} className={cn(barBtn, 'hidden w-8 px-0 @max-[720px]:inline-flex')}>
        <ArrowLeft className="h-4 w-4" aria-hidden />
      </button>
      <nav aria-label={t('desktop.plugins.breadcrumb')} className="flex min-w-0 flex-1 items-center gap-1.5">
        {children}
      </nav>
      {actions}
    </div>
  )
}

/** Display name of a plugin (the personal one has a fixed, translated name). */
function pluginLabel(plugin: PluginInfo, t: (k: string) => string): string {
  return plugin.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : plugin.name
}

/** Reader for a selected plugin. */
function PluginView({
  plugin,
  agents,
  onBack,
  onOpenSkill,
  onUninstall,
  onNewSkill,
}: {
  plugin: PluginInfo
  agents: AgentProfile[]
  onBack: () => void
  onOpenSkill: (name: string) => void
  onUninstall: () => void
  onNewSkill: () => void
}) {
  const t = useT()
  const personal = plugin.id === PERSONAL_PLUGIN_ID
  const using = agents.filter((a) => isPluginOn(a.plugins, plugin.id))
  const origin = plugin.origin === 'builtin' ? t('desktop.plugins.builtin') : personal ? t('desktop.plugins.originPersonal') : t('desktop.plugins.imported')
  const lead = personal ? t('desktop.plugins.personalHint') : plugin.description
  return (
    <>
      <Bar
        onBack={onBack}
        actions={
          plugin.origin === 'import' ? (
            <button type="button" onClick={onUninstall} className={cn(barBtn, 'hover:border-destructive/40 hover:text-destructive')}>
              <Trash2 className="h-4 w-4" aria-hidden />
              {t('desktop.plugins.uninstall')}
            </button>
          ) : null
        }
      >
        <span className="truncate font-semibold">{pluginLabel(plugin, t)}</span>
      </Bar>
      <article className="max-w-[860px] px-7 pb-[60px] pt-[26px] @max-[720px]:px-4">
        <h2 className="text-[22px] font-semibold tracking-[-0.015em]">{pluginLabel(plugin, t)}</h2>
        {lead ? <p className="mt-[7px] max-w-[68ch] text-muted-foreground">{lead}</p> : null}
        {plugin.error ? (
          <div role="alert" className="mt-5 flex gap-[9px] rounded-xl border border-amber-500/35 bg-amber-500/10 px-[13px] py-[11px] text-[12.5px] text-amber-800 dark:text-amber-200">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>{t('desktop.plugins.damagedDetail', { error: plugin.error })}</p>
          </div>
        ) : (
          <dl className="my-5 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-[9px] border-y border-border py-4 text-[13px]">
            <Fact label={t('desktop.plugins.origin')}>{origin}</Fact>
            {plugin.version ? <Fact label={t('desktop.plugins.version')}>{plugin.version}</Fact> : null}
            <Fact label={t('desktop.plugins.pluginActiveIn')}>
              <AgentChips agents={using} />
            </Fact>
            {plugin.hasScripts ? (
              <Fact label={t('desktop.plugins.scripts')}>
                <span className="text-amber-800 dark:text-amber-200">{t('desktop.plugins.warnScripts')}</span>
              </Fact>
            ) : null}
            {plugin.mcpServers.length > 0 ? <Fact label={t('desktop.plugins.mcpServers')}>{plugin.mcpServers.map((s) => s.name).join(', ')}</Fact> : null}
            {plugin.unsupported.length > 0 ? (
              <Fact label={t('desktop.plugins.ignored')}>{t('desktop.plugins.ignoredHint', { names: plugin.unsupported.join(', ') })}</Fact>
            ) : null}
          </dl>
        )}
        {plugin.error ? null : <McpServerList plugin={plugin} />}
        {plugin.error ? null : <PluginConfigForm plugin={plugin} />}
        {plugin.error ? null : plugin.skills.length > 0 ? (
          <>
            <h3 className="mb-1.5 mt-7 text-sm font-semibold">{t('desktop.plugins.skillsCount', { count: plugin.skills.length })}</h3>
            <ul>
              {plugin.skills.map((s) => (
                <SkillRow key={s.name} skill={s} onOpen={() => onOpenSkill(s.name)} />
              ))}
            </ul>
            <p className="mt-4 text-xs text-muted-foreground">{t('desktop.plugins.activationHint')}</p>
          </>
        ) : personal ? (
          <div className="mt-7 flex flex-col items-start gap-2 rounded-2xl border border-dashed border-border px-6 py-8">
            <Sparkles className="h-5 w-5 text-muted-foreground" aria-hidden />
            <p className="text-sm font-semibold">{t('desktop.plugins.skillsEmpty')}</p>
            <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{t('desktop.plugins.skillsEmptyHint')}</p>
            <button type="button" onClick={onNewSkill} className={cn(primaryBtn, 'focus-ring mt-1 h-9')}>
              {t('desktop.plugins.newSkill')}
            </button>
          </div>
        ) : plugin.mcpServers.length > 0 ? null : (
          <p className="mt-7 text-sm text-muted-foreground">{t('desktop.plugins.emptyPlugin')}</p>
        )}
      </article>
    </>
  )
}

/** One skill of the list inside a plugin view: title, description, chevron. */
function SkillRow({ skill, onOpen }: { skill: SkillSummary; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="focus-ring grid w-full cursor-pointer grid-cols-[18px_minmax(120px,200px)_minmax(0,1fr)_16px] items-center gap-3 border-t border-border px-2 py-[11px] text-left text-[13px] transition-colors last:border-b hover:bg-foreground/[0.04] @max-[720px]:grid-cols-[18px_minmax(0,1fr)_16px]"
      >
        <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="truncate font-semibold">{skill.title}</span>
        <span className="truncate text-muted-foreground @max-[720px]:hidden">{skill.description}</span>
        <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
      </button>
    </li>
  )
}

/** Result of loading one skill, tagged with the request it answers so a stale answer is never shown. */
type Loaded = { key: string; content: SkillContent } | { key: string; error: string }

/** Reader for a selected skill. */
function SkillView({
  plugin,
  skill,
  agents,
  refreshToken,
  onBack,
  onOpenPlugin,
  onEdit,
  onDelete,
}: {
  plugin: PluginInfo
  skill: SkillSummary
  agents: AgentProfile[]
  /** Changes when the skill may have been edited, to force a re-read. */
  refreshToken: number
  onBack: () => void
  onOpenPlugin: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const t = useT()
  const { plugins } = useData()
  const [raw, setRaw] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const key = `${plugin.id}/${skill.name}/${refreshToken}/${attempt}`
  const personal = plugin.id === PERSONAL_PLUGIN_ID

  useEffect(() => {
    let cancelled = false
    plugins
      .readSkill(plugin.id, skill.name)
      .then((content) => !cancelled && setLoaded({ key, content }))
      .catch((err: unknown) => !cancelled && setLoaded({ key, error: pluginErrorText(err, t) }))
    return () => {
      cancelled = true
    }
  }, [plugins, plugin.id, skill.name, key, t])

  const current = loaded && loaded.key === key ? loaded : null
  const using = agents.filter((a) => isSkillOn(a.plugins, plugin.id, skill.name))
  const content = current && 'content' in current ? current.content : null
  const title = content?.title ?? skill.title

  return (
    <>
      <Bar
        onBack={onBack}
        actions={
          <>
            <div role="group" aria-label={t('desktop.plugins.viewLabel')} className="flex shrink-0 rounded-[10px] border border-border bg-background p-0.5">
              {([false, true] as const).map((mode) => (
                <button
                  key={String(mode)}
                  type="button"
                  aria-pressed={raw === mode}
                  onClick={() => setRaw(mode)}
                  className={cn(
                    'focus-ring h-7 cursor-pointer rounded-lg px-3 text-[13px] font-medium transition-colors',
                    raw === mode ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {mode ? t('desktop.plugins.viewSource') : t('desktop.plugins.viewText')}
                </button>
              ))}
            </div>
            {personal ? (
              <>
                <button type="button" onClick={onEdit} className={barBtn}>
                  <Pencil className="h-4 w-4" aria-hidden />
                  <span className="@max-[720px]:sr-only">{t('myProfilesPage.edit')}</span>
                </button>
                <button type="button" onClick={onDelete} aria-label={t('myProfilesPage.delete')} title={t('myProfilesPage.delete')} className={cn(barBtn, 'w-8 px-0 hover:border-destructive/40 hover:text-destructive')}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </>
            ) : null}
          </>
        }
      >
        <button type="button" onClick={onOpenPlugin} className="focus-ring max-w-[40%] shrink-0 cursor-pointer truncate rounded text-muted-foreground hover:text-foreground">
          {pluginLabel(plugin, t)}
        </button>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span aria-current="page" className="truncate font-semibold">
          {title}
        </span>
      </Bar>
      <article className="max-w-[860px] px-7 pb-[60px] pt-[26px] @max-[720px]:px-4">
        <h2 className="text-[22px] font-semibold tracking-[-0.015em]">{title}</h2>
        <dl className="my-5 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-[9px] border-y border-border py-4 text-[13px]">
          <Fact label={t('desktop.plugins.whenToUse')}>
            <span className="max-w-[68ch]">{skill.description}</span>
          </Fact>
          <Fact label={t('desktop.plugins.skillName')}>
            <code className="font-mono text-[12.5px]">{skill.name}</code>
          </Fact>
          <Fact label={t('desktop.plugins.activeIn')}>
            <AgentChips agents={using} />
          </Fact>
        </dl>
        {current === null ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t('desktop.plugins.skillLoading')}
          </p>
        ) : 'error' in current ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <span>{t('desktop.plugins.skillError', { error: current.error })}</span>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className={barBtn}>
              {t('desktop.plugins.retry')}
            </button>
          </div>
        ) : raw ? (
          <pre className="max-w-[84ch] overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-muted/60 px-[18px] py-4 font-mono text-[12.5px] leading-relaxed">{current.content.source}</pre>
        ) : (
          <SkillMarkdown text={bodyWithoutTitle(current.content.body)} />
        )}
      </article>
    </>
  )
}

/**
 * What the reader shows for `selection`: the plugin view when no skill is chosen, else the skill view.
 * `onBack` returns to the tree in narrow mode (the button is hidden when both panes fit).
 */
export function PluginReader(props: {
  plugin: PluginInfo
  skillName?: string
  agents: AgentProfile[]
  refreshToken: number
  onBack: () => void
  onOpenPlugin: () => void
  onOpenSkill: (name: string) => void
  onEditSkill: (name: string) => void
  onDeleteSkill: (name: string) => void
  onUninstall: () => void
  onNewSkill: () => void
}) {
  const { plugin, skillName, agents } = props
  const skill = skillName ? plugin.skills.find((s) => s.name === skillName) : undefined
  if (skill) {
    return (
      <SkillView
        plugin={plugin}
        skill={skill}
        agents={agents}
        refreshToken={props.refreshToken}
        onBack={props.onBack}
        onOpenPlugin={props.onOpenPlugin}
        onEdit={() => props.onEditSkill(skill.name)}
        onDelete={() => props.onDeleteSkill(skill.name)}
      />
    )
  }
  return <PluginView plugin={plugin} agents={agents} onBack={props.onBack} onOpenSkill={props.onOpenSkill} onUninstall={props.onUninstall} onNewSkill={props.onNewSkill} />
}
