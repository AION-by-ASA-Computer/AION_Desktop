/**
 * The detail page of an installed plugin, and the reader of its skills.
 *
 * Role: opened from a row of the gallery. A *plugin* page opens with a panel (`Hero`: logo, name, what it does, and
 * the agents that use it, which is the first thing to decide), then what the plugin adds, each as a section as wide
 * as the page: its skills, its MCP servers with their check and sign-in actions, when its tools ask, the settings
 * form; for Gmail and Microsoft 365 the account, the app and the server come first (`ConnectorSetup`). The details
 * (source repository and commit, scripts, missing programs, ignored parts) close the page. A *skill* opens in
 * `SkillDocument`, with the agents that use that skill only. The user's own skills have no switch for all of them:
 * their page has the agents under each skill (`SkillAgentRows.tsx`). Actions: new/edit/delete for personal skills,
 * uninstall for imported plugins. Used by: `PluginsPage.tsx`.
 */
import { ChevronRight, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react'

import { useData } from '@/data/data-context'
import { BUILTIN_PLUGIN_ID, isConnector, PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile, PluginInfo } from '@/domain/entities'
import type { PluginRule } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { AgentPicker } from './AgentSwitches'
import { BrowserEffect } from './BrowserEffect'
import { compatibilityOf } from './compatibility'
import { ConnectorSetup } from './ConnectorSetup'
import { AION_MARKETPLACE_ID, DEFAULT_MARKETPLACE_REPO, marketLabel, shortCommit } from './market-catalog'
import { McpServerList } from './McpServerList'
import { PluginConfigForm } from './PluginConfigForm'
import { PluginGlyph } from './PluginGlyph'
import { PluginPermission } from './PluginPermission'
import { Bar, barBtn, Fact, Facts, Hero, PAGE, ReaderSection, saveBtn, SkillList } from './reader-parts'
import { SkillAgentRows } from './SkillAgentRows'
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
  onLaunchChanged,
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
  onLaunchChanged: () => void
}) {
  const t = useT()
  const personal = plugin.id === PERSONAL_PLUGIN_ID
  const brand = verifiedOf(plugin.id)
  // Downloaded from AION's own catalog: that says more than "imported".
  const fromAion = plugin.source?.marketplace === AION_MARKETPLACE_ID
  const origin = plugin.origin === 'builtin' ? t('desktop.plugins.builtin') : personal ? t('desktop.plugins.originPersonal') : t(fromAion ? 'desktop.plugins.verifiedBadge' : 'desktop.plugins.imported')
  const lead = personal ? t('desktop.plugins.personalHint') : brand ? t(`desktop.plugins.catalog.${brand.id}`) : plugin.description
  const connector = useConnector(isConnector(plugin.id) ? plugin.id : null)
  const { programs } = compatibilityOf(plugin)
  const name = pluginLabel(plugin, t)
  // The app's own plugin is not configurable: the agent browser has its questions, on the actions that matter.
  const rule = plugin.mcpServers.length > 0 && plugin.id !== BUILTIN_PLUGIN_ID ? <PluginPermission plugin={plugin} onChanged={onRuleChanged} /> : null
  const settings = <PluginConfigForm plugin={plugin} />
  // Its servers do not start without these values: they come before the servers, not at the bottom.
  const settingsFirst = plugin.configFields.some((f) => f.required)
  const hasDetails = plugin.source !== undefined || programs.length > 0 || plugin.hasScripts || plugin.unsupported.length > 0

  return (
    <>
      <Bar
        onBack={onBack}
        actions={
          plugin.origin === 'import' ? (
            <button type="button" onClick={onUninstall} className={cn(barBtn, 'del')}>
              <Trash2 aria-hidden />
              {t('desktop.plugins.uninstall')}
            </button>
          ) : null
        }
      >
        <span aria-current="page" className="truncate font-semibold">
          {name}
        </span>
      </Bar>
      <div className={cn(PAGE, 'pb-20 pt-6')}>
        <Hero
          glyph={<PluginGlyph plugin={plugin} icon={icon} size="xl" />}
          title={name}
          verified={brand !== undefined || fromAion}
          byline={
            <>
              {origin}
              {plugin.version ? <span className="tabular-nums"> · v{plugin.version}</span> : null}
            </>
          }
          lead={lead}
        >
          {personal ? (
            <button type="button" onClick={onNewSkill} className={cn(saveBtn, 'tall')}>
              <Plus aria-hidden />
              {t('desktop.plugins.newSkill')}
            </button>
          ) : plugin.error ? null : (
            <AgentPicker plugin={plugin} agents={agents} onChanged={onAgentChanged} />
          )}
        </Hero>

        <div className="mt-10">
          {plugin.error ? (
            <div role="alert" className="flex gap-2.5 rounded-[20px] bg-amber-500/12 px-5 py-4 text-[13.5px] text-amber-900 dark:text-amber-100">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p className="max-w-[72ch]">{t('desktop.plugins.damagedDetail', { error: plugin.error })}</p>
            </div>
          ) : personal ? (
            plugin.skills.length > 0 ? (
              <ReaderSection title={t('desktop.plugins.skillsTitle')} count={plugin.skills.length} lead={t('desktop.plugins.personalAgentsLead')}>
                <SkillAgentRows plugin={plugin} agents={agents} onOpen={onOpenSkill} onChanged={onAgentChanged} />
              </ReaderSection>
            ) : (
              // The button to create one is in the panel above.
              <ReaderSection title={t('desktop.plugins.skillsEmpty')} lead={t('desktop.plugins.skillsEmptyHint')}>
                {null}
              </ReaderSection>
            )
          ) : (
            <>
              {/* A connector is useless until an account is connected: that comes first. */}
              {connector ? <ConnectorSetup plugin={plugin} connector={connector} /> : null}
              {connector ? rule : null}
              {connector || !settingsFirst ? null : settings}
              {plugin.skills.length > 0 ? (
                <ReaderSection title={t('desktop.plugins.skillsTitle')} count={plugin.skills.length} lead={t('desktop.plugins.skillsLead')}>
                  <SkillList skills={plugin.skills} onOpen={onOpenSkill} />
                </ReaderSection>
              ) : plugin.mcpServers.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('desktop.plugins.emptyPlugin')}</p>
              ) : null}
              {connector ? null : (
                <>
                  <McpServerList plugin={plugin} onChanged={onLaunchChanged} />
                  {rule}
                  {plugin.id === BUILTIN_PLUGIN_ID && plugin.mcpServers.some((s) => s.name === 'browser') ? <BrowserEffect /> : null}
                  {settingsFirst ? null : settings}
                </>
              )}
              {hasDetails ? (
                <ReaderSection title={t('desktop.plugins.detailsTitle')}>
                  <Facts across>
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
                </ReaderSection>
              ) : null}
            </>
          )}
        </div>
      </div>
    </>
  )
}

/** Reader of one skill of an installed plugin: `SkillDocument` with the plugin's facts and personal-skill actions. */
function SkillView({
  plugin,
  icon,
  skillName,
  agents,
  refreshToken,
  onBack,
  onOpenPlugin,
  onEdit,
  onDelete,
  onAgentChanged,
}: {
  plugin: PluginInfo
  icon?: string
  skillName: string
  agents: AgentProfile[]
  /** Changes when the skill may have been edited, to force a re-read. */
  refreshToken: number
  onBack: () => void
  onOpenPlugin: () => void
  onEdit: () => void
  onDelete: () => void
  onAgentChanged: (agent: AgentProfile) => void
}) {
  const t = useT()
  const { plugins } = useData()
  const skill = plugin.skills.find((s) => s.name === skillName)
  if (!skill) return null
  const personal = plugin.id === PERSONAL_PLUGIN_ID
  return (
    <SkillDocument
      skill={skill}
      glyph={<PluginGlyph plugin={plugin} icon={icon} size="xl" />}
      // A damaged plugin is not used by anyone.
      lead={plugin.error ? null : <AgentPicker plugin={plugin} skill={skill.name} agents={agents} onChanged={onAgentChanged} />}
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
            <button type="button" onClick={onDelete} aria-label={t('myProfilesPage.delete')} title={t('myProfilesPage.delete')} className={cn(barBtn, 'sq del')}>
              <Trash2 aria-hidden />
            </button>
          </>
        ) : null
      }
      details={
        <Facts>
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
  /** The user changed what a server runs or calls: the plugin has to be read again. */
  onLaunchChanged: () => void
}) {
  const { plugin, skillName, agents } = props
  if (skillName && plugin.skills.some((s) => s.name === skillName)) {
    return (
      <SkillView
        plugin={plugin}
        icon={props.icon}
        skillName={skillName}
        agents={agents}
        refreshToken={props.refreshToken}
        onBack={props.onBack}
        onOpenPlugin={props.onOpenPlugin}
        onEdit={() => props.onEditSkill(skillName)}
        onDelete={() => props.onDeleteSkill(skillName)}
        onAgentChanged={props.onAgentChanged}
      />
    )
  }
  return <PluginView plugin={plugin} icon={props.icon} agents={agents} onBack={props.onBack} onOpenSkill={props.onOpenSkill} onUninstall={props.onUninstall} onNewSkill={props.onNewSkill} onAgentChanged={props.onAgentChanged} onRuleChanged={props.onRuleChanged} onLaunchChanged={props.onLaunchChanged} />
}
