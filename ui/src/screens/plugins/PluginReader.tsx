/**
 * The detail page of an installed plugin, and the reader of its skills.
 *
 * Role: opened from a card of the gallery. A *plugin* page has a header (icon, name, origin and version,
 * description), a main column with what the plugin adds (its skills, its MCP servers with their check and sign-in
 * actions, the settings form; for Gmail and Microsoft 365 the account, the app and the server, `ConnectorSetup`) and a
 * side column: the switches of the agents that use it, then the details (source repository and commit, scripts,
 * programs it needs that are missing, ignored parts). A *skill* opens in `SkillDocument` (title, "when it is used",
 * full instructions as text or raw `SKILL.md`, outline). The switches turn the whole plugin on or
 * off for an agent; single skills and servers are chosen in the agent editor. Actions: new/edit/delete for personal skills, uninstall for imported plugins.
 * Used by: `PluginsPage.tsx`.
 */
import { ChevronRight, Pencil, Plus, Sparkles, Trash2, TriangleAlert } from 'lucide-react'

import { primaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import { BUILTIN_PLUGIN_ID, isConnector, PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile, PluginInfo } from '@/domain/entities'
import type { PluginRule } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { isSkillOn } from '../agents/skill-selection'
import { AgentSwitches } from './AgentSwitches'
import { compatibilityOf } from './compatibility'
import { ConnectorSetup } from './ConnectorSetup'
import { DEFAULT_MARKETPLACE_REPO, marketLabel, shortCommit } from './market-catalog'
import { McpServerList } from './McpServerList'
import { PluginConfigForm } from './PluginConfigForm'
import { PluginGlyph } from './PluginGlyph'
import { PluginPermission } from './PluginPermission'
import { AgentChips, Bar, barBtn, Fact, Facts, PAGE, ReaderColumns, ReaderSection, SideBlock, SkillList } from './reader-parts'
import { SkillDocument } from './SkillDocument'
import { useConnector } from './use-connector'
import { verifiedOf } from './verified-catalog'

/** Display name of a plugin (the personal one has a fixed, translated name). */
function pluginLabel(plugin: PluginInfo, t: (k: string) => string): string {
  return plugin.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : plugin.name
}

/** Where a downloaded plugin came from, pinned to the commit that was installed. */
function SourceFact({ source }: { source: NonNullable<PluginInfo['source']> }) {
  const t = useT()
  // Hosted in the default catalog's own repository: named like the catalog (see `marketLabel`).
  if (source.repo === DEFAULT_MARKETPLACE_REPO) {
    return (
      <Fact label={t('desktop.plugins.sourceLabel')}>
        <span>
          {marketLabel(source.marketplace ?? '', undefined, t)} <span className="font-mono text-[12px] text-muted-foreground">@ {shortCommit(source.commit)}</span>
        </span>
      </Fact>
    )
  }
  return (
    <Fact label={t('desktop.plugins.sourceLabel')}>
      <span className="min-w-0 break-all font-mono text-[12px]">
        {source.repo}
        {source.path ? `/${source.path}` : ''} <span className="text-muted-foreground">@ {shortCommit(source.commit)}</span>
      </span>
      {source.marketplace ? <span className="text-xs text-muted-foreground">{t('desktop.plugins.sourceFromMarket', { name: marketLabel(source.marketplace, undefined, t) })}</span> : null}
    </Fact>
  )
}

/** Detail page of a plugin. `icon`: its catalog icon, when it came from a marketplace. */
function PluginView({
  plugin,
  icon,
  agents,
  onBack,
  onOpenSkill,
  onUninstall,
  onNewSkill,
  onAgentChanged,
  onRuleChanged,
}: {
  plugin: PluginInfo
  icon?: string
  agents: AgentProfile[]
  onBack: () => void
  onOpenSkill: (name: string) => void
  onUninstall: () => void
  onNewSkill: () => void
  onAgentChanged: (agent: AgentProfile) => void
  onRuleChanged: (rule: PluginRule) => void
}) {
  const t = useT()
  const personal = plugin.id === PERSONAL_PLUGIN_ID
  const origin = plugin.origin === 'builtin' ? t('desktop.plugins.builtin') : personal ? t('desktop.plugins.originPersonal') : t('desktop.plugins.imported')
  const verified = verifiedOf(plugin.id)
  const lead = personal ? t('desktop.plugins.personalHint') : verified ? t(`desktop.plugins.catalog.${verified.id}`) : plugin.description
  const connector = useConnector(isConnector(plugin.id) ? plugin.id : null)
  const { programs } = compatibilityOf(plugin)
  const name = pluginLabel(plugin, t)
  // The app's own plugin is not configurable: the agent browser has its questions, on the actions that matter.
  const rule = plugin.mcpServers.length > 0 && plugin.id !== BUILTIN_PLUGIN_ID ? <PluginPermission plugin={plugin} onChanged={onRuleChanged} /> : null
  const hasDetails = plugin.source !== undefined || programs.length > 0 || plugin.hasScripts || plugin.unsupported.length > 0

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
          ) : personal && plugin.skills.length > 0 ? (
            <button type="button" onClick={onNewSkill} className={barBtn}>
              <Plus className="h-4 w-4" aria-hidden />
              {t('desktop.plugins.newSkill')}
            </button>
          ) : null
        }
      >
        <span aria-current="page" className="truncate font-semibold">
          {name}
        </span>
      </Bar>
      <div className={cn(PAGE, 'pb-20 pt-9 @max-[720px]:pt-6')}>
        <header className="flex items-start gap-5 @max-[720px]:gap-4">
          <PluginGlyph plugin={plugin} icon={icon} size="lg" />
          <div className="min-w-0 max-w-[72ch]">
            <h1 className="text-balance text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] @max-[720px]:text-[23px]">{name}</h1>
            <p className="mt-1.5 text-[13px] text-muted-foreground">
              {origin}
              {plugin.version ? <span className="tabular-nums"> · v{plugin.version}</span> : null}
            </p>
            {lead ? <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">{lead}</p> : null}
          </div>
        </header>

        {plugin.error ? (
          <div role="alert" className="mt-8 flex max-w-[72ch] gap-[9px] rounded-xl border border-amber-500/35 bg-amber-500/10 px-[13px] py-[11px] text-[13px] text-amber-800 dark:text-amber-200">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>{t('desktop.plugins.damagedDetail', { error: plugin.error })}</p>
          </div>
        ) : (
          <ReaderColumns
            aside={
              <>
                <SideBlock title={t('desktop.plugins.agentsTitle')}>
                  <AgentSwitches pluginId={plugin.id} agents={agents} onChanged={onAgentChanged} />
                </SideBlock>
                {hasDetails ? (
                  <SideBlock title={t('desktop.plugins.detailsTitle')}>
                    <Facts>
                      {plugin.source ? <SourceFact source={plugin.source} /> : null}
                      {programs.length > 0 ? (
                        <Fact label={t('desktop.plugins.requiresLabel')}>
                          <span className="text-amber-800 dark:text-amber-200">{t('desktop.plugins.requiresMissing', { names: programs.join(', ') })}</span>
                        </Fact>
                      ) : null}
                      {plugin.hasScripts ? (
                        <Fact label={t('desktop.plugins.scripts')}>
                          <span className="text-amber-800 dark:text-amber-200">{t('desktop.plugins.warnScripts')}</span>
                        </Fact>
                      ) : null}
                      {plugin.unsupported.length > 0 ? (
                        <Fact label={t('desktop.plugins.ignored')}>
                          <span className="text-muted-foreground">{t('desktop.plugins.ignoredHint', { names: plugin.unsupported.join(', ') })}</span>
                        </Fact>
                      ) : null}
                    </Facts>
                  </SideBlock>
                ) : null}
              </>
            }
            main={
              <>
                {/* A connector is useless until an account is connected: that comes first. */}
                {connector ? <ConnectorSetup plugin={plugin} connector={connector} /> : null}
                {connector ? rule : null}
                {plugin.skills.length > 0 ? (
                  <ReaderSection title={t('desktop.plugins.skillsTitle')} count={plugin.skills.length} lead={t('desktop.plugins.skillsLead')}>
                    <SkillList skills={plugin.skills} onOpen={onOpenSkill} />
                  </ReaderSection>
                ) : personal ? (
                  <section className="flex flex-col items-start gap-2 rounded-2xl border border-dashed border-border px-6 py-8">
                    <Sparkles className="h-5 w-5 text-muted-foreground" aria-hidden />
                    <p className="text-sm font-semibold">{t('desktop.plugins.skillsEmpty')}</p>
                    <p className="max-w-md text-[13px] leading-relaxed text-muted-foreground">{t('desktop.plugins.skillsEmptyHint')}</p>
                    <button type="button" onClick={onNewSkill} className={cn(primaryBtn, 'focus-ring mt-1 h-9')}>
                      {t('desktop.plugins.newSkill')}
                    </button>
                  </section>
                ) : plugin.mcpServers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('desktop.plugins.emptyPlugin')}</p>
                ) : null}
                {connector ? null : (
                  <>
                    <McpServerList plugin={plugin} />
                    {rule}
                    <PluginConfigForm plugin={plugin} />
                  </>
                )}
              </>
            }
          />
        )}
      </div>
    </>
  )
}

/** Reader of one skill of an installed plugin: `SkillDocument` with the plugin's facts and personal-skill actions. */
function SkillView({
  plugin,
  skillName,
  agents,
  refreshToken,
  onBack,
  onOpenPlugin,
  onEdit,
  onDelete,
}: {
  plugin: PluginInfo
  skillName: string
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
  const skill = plugin.skills.find((s) => s.name === skillName)
  if (!skill) return null
  const personal = plugin.id === PERSONAL_PLUGIN_ID
  const using = agents.filter((a) => isSkillOn(a.plugins, plugin.id, skill.name))
  return (
    <SkillDocument
      skill={skill}
      loadKey={`${plugin.id}/${skill.name}/${refreshToken}`}
      load={() => plugins.readSkill(plugin.id, skill.name)}
      onBack={onBack}
      crumbs={
        <>
          <button type="button" onClick={onOpenPlugin} className="focus-ring max-w-[40%] shrink-0 cursor-pointer truncate rounded text-muted-foreground hover:text-foreground">
            {pluginLabel(plugin, t)}
          </button>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span aria-current="page" className="truncate font-semibold">
            {skill.title}
          </span>
        </>
      }
      actions={
        personal ? (
          <>
            <button type="button" onClick={onEdit} className={barBtn}>
              <Pencil className="h-4 w-4" aria-hidden />
              <span className="@max-[720px]:sr-only">{t('myProfilesPage.edit')}</span>
            </button>
            <button type="button" onClick={onDelete} aria-label={t('myProfilesPage.delete')} title={t('myProfilesPage.delete')} className={cn(barBtn, 'w-8 px-0 hover:border-destructive/40 hover:text-destructive')}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </>
        ) : null
      }
      details={
        <Facts>
          <Fact label={t('desktop.plugins.activeIn')}>
            <AgentChips agents={using} />
          </Fact>
          <Fact label={t('desktop.plugins.pluginLabel')}>
            <button type="button" onClick={onOpenPlugin} className="focus-ring cursor-pointer rounded text-left underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground">
              {pluginLabel(plugin, t)}
            </button>
          </Fact>
          <Fact label={t('desktop.plugins.skillName')}>
            <code className="font-mono text-[12.5px]">{skill.name}</code>
          </Fact>
        </Facts>
      }
    />
  )
}

/**
 * What the detail page shows: the plugin page when no skill is chosen, else the skill reader.
 * `icon`: the plugin's catalog icon, if any. `onBack` returns to the gallery.
 */
export function PluginReader(props: {
  plugin: PluginInfo
  icon?: string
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
  /** An agent was switched on or off for the plugin: the agent as saved. */
  onAgentChanged: (agent: AgentProfile) => void
  /** The user chose when the plugin asks. */
  onRuleChanged: (rule: PluginRule) => void
}) {
  const { plugin, skillName, agents } = props
  if (skillName && plugin.skills.some((s) => s.name === skillName)) {
    return (
      <SkillView
        plugin={plugin}
        skillName={skillName}
        agents={agents}
        refreshToken={props.refreshToken}
        onBack={props.onBack}
        onOpenPlugin={props.onOpenPlugin}
        onEdit={() => props.onEditSkill(skillName)}
        onDelete={() => props.onDeleteSkill(skillName)}
      />
    )
  }
  return <PluginView plugin={plugin} icon={props.icon} agents={agents} onBack={props.onBack} onOpenSkill={props.onOpenSkill} onUninstall={props.onUninstall} onNewSkill={props.onNewSkill} onAgentChanged={props.onAgentChanged} onRuleChanged={props.onRuleChanged} />
}
