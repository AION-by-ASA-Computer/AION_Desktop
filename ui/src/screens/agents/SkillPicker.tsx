/**
 * Capability picker of the agent editor ("Capacità" step), organised by kind of thing.
 *
 * Role: three tabs that speak the user's own words. "Plugin" lists the real bundles (one tri-state switch turns a
 * whole plugin on or off), "Skill" lists the standalone skills (the user's own), "Servizi" lists the standalone
 * MCP servers (the ones imported alone). The Plugin tab is always shown, even with only the built-in plugin.
 * What counts as a bundle comes from `PluginInfo.kind`: the personal skills (`skills`) and a lone server
 * (`server`) share the plugin container in storage but are not plugins to the user. The skills and services
 * that belong to a real plugin are NOT repeated in the Skill and Servizi tabs: they are part of the bundle. The three tabs are views of the same selection, so they stay in sync: switching one skill off in a
 * plugin that was fully on makes the plugin "partial" on the Plugin tab. The segment at the top always shows how
 * many things are on in each group.
 *
 * The picker is controlled: the parent owns the plugin selection and receives the next one in `onChange`. All the
 * selection rules live in `skill-selection.ts`; this file only lists, filters and renders.
 * - Search and "Solo attive" apply to the tab in view (each tab matches its own fields; a plugin name also
 *   matches the skills and services that belong to it).
 * - Under a service that is on, the tools the user allowed for good appear as chips that take the permission back.
 * - A damaged plugin cannot be used, so it has no rows: one line on the Plugin tab says so (only when nothing
 *   filters the list).
 * - The connection state of a service (connected, needs login) is only known after pi has been asked, so it is not
 *   shown here; the plugins page owns that.
 * Plain words: skills are "capacità", MCP servers are "servizi collegati".
 * Used by: `AgentEditorDialog` (Capacità step).
 */
import { FileText, Package, Plug, Search, TriangleAlert, X } from 'lucide-react'
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'

import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentPluginSelection, McpServerInfo, PluginInfo, SkillSummary } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { allowedToolsOf, capabilityCount, isCapabilityOn, pickablePlugins, revokeTool, setAllCapabilities, setCapabilityOn, type CapabilityKind } from './skill-selection'

/** The three tabs, in display order. */
const ALL_TABS = ['plugin', 'skill', 'server'] as const
type Tab = (typeof ALL_TABS)[number]

/** State of a plugin as a bundle: everything on, some of it on, or nothing on. */
type BundleState = 'true' | 'mixed' | 'false'

/** True when `text` contains the lowercase search `q`. */
const has = (text: string | undefined, q: string) => (text ?? '').toLowerCase().includes(q)

/** A skill of a usable plugin, flattened for the Skill tab. */
interface SkillEntry {
  plugin: PluginInfo
  skill: SkillSummary
}

/** A supported MCP server of a usable plugin, flattened for the Services tab. */
interface ServerEntry {
  plugin: PluginInfo
  server: McpServerInfo
}

export function SkillPicker({
  plugins,
  selection,
  onChange,
}: {
  plugins: PluginInfo[]
  /** The agent's current choice; undefined = never chose (the defaults apply, see `skill-selection.ts`). */
  selection: AgentPluginSelection | undefined
  onChange: (next: AgentPluginSelection) => void
}) {
  const t = useT()
  const uid = useId()
  const [tab, setTab] = useState<Tab>('plugin')
  // One search and one "only on" filter for the whole picker: moving to another tab keeps what the user typed,
  // which is what they expect when they look for the same thing as a skill and then as a service.
  const [query, setQuery] = useState('')
  const [onlyOn, setOnlyOn] = useState(false)
  const q = query.trim().toLowerCase()

  /** Name a plugin goes by in the UI: the personal plugin has a friendlier one. */
  const labelOf = (p: PluginInfo) => (p.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : p.name)
  /** "da <plugin>" tag of a row; a lone server has no plugin around it, so it gets none. */
  const fromOf = (p: PluginInfo) => (p.kind === 'server' ? null : t('desktop.agents.fromPlugin', { name: labelOf(p) }))
  /** Where the plugin came from, as the tag next to its name. */
  const originOf = (p: PluginInfo) => (p.origin === 'builtin' ? t('desktop.plugins.builtin') : p.origin === 'personal' ? t('desktop.plugins.originPersonal') : t('desktop.plugins.imported'))

  // Everything the picker can offer, computed once per change of the plugin list.
  const { bundles, damaged, skills, servers } = useMemo(() => {
    const picked = pickablePlugins(plugins)
    const good = picked.filter((p) => !p.error)
    return {
      // Only real plugins are bundles; personal skills and lone servers are listed one by one in the other tabs.
      bundles: good.filter((p) => p.kind === 'plugin'),
      // A damaged folder is reported as a plugin only when it is one (the personal pseudo-plugin is not).
      damaged: picked.filter((p) => p.error && p.kind === 'plugin'),
      // Skills of a real plugin belong to the bundle, so only standalone ones are listed one by one.
      skills: good.filter((p) => p.kind !== 'plugin').flatMap((plugin): SkillEntry[] => plugin.skills.map((skill) => ({ plugin, skill }))),
      // A service this app cannot run is not offered.
      servers: good.filter((p) => p.kind !== 'plugin').flatMap((plugin): ServerEntry[] => plugin.mcpServers.filter((s) => !s.unsupported).map((server) => ({ plugin, server }))),
    }
  }, [plugins])


  const bundleState = (p: PluginInfo): BundleState => {
    const { on, total } = capabilityCount(selection, p)
    return on === 0 ? 'false' : on === total ? 'true' : 'mixed'
  }

  // Counters of the segment: always over the whole catalogue, whatever the search says.
  const pluginsInUse = bundles.filter((p) => bundleState(p) !== 'false').length
  const skillsOn = skills.filter((e) => isCapabilityOn(selection, e.plugin.id, 'skill', e.skill.name)).length
  const serversOn = servers.filter((e) => isCapabilityOn(selection, e.plugin.id, 'server', e.server.name)).length
  const counters: Record<Tab, string> = {
    plugin: t('desktop.agents.tabPluginCount', { on: pluginsInUse, total: bundles.length }),
    skill: t('desktop.agents.tabSkillCount', { on: skillsOn, total: skills.length }),
    server: t('desktop.agents.tabServerCount', { on: serversOn, total: servers.length }),
  }
  const tabLabel: Record<Tab, string> = { plugin: t('desktop.agents.tabPlugin'), skill: t('desktop.agents.tabSkill'), server: t('desktop.agents.tabServer') }
  const tabIcon: Record<Tab, ReactNode> = { plugin: <Package aria-hidden />, skill: <FileText aria-hidden />, server: <Plug aria-hidden /> }

  /** Arrow keys move between the tabs and select the one reached (WAI-ARIA tabs with automatic activation). */
  const onTabKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    const edge = e.key === 'Home' ? 0 : e.key === 'End' ? ALL_TABS.length - 1 : -1
    if (!step && edge < 0) return
    e.preventDefault()
    const at = ALL_TABS.indexOf(tab)
    const next = edge >= 0 ? edge : (at + step + ALL_TABS.length) % ALL_TABS.length
    setTab(ALL_TABS[next])
    document.getElementById(`${uid}-tab-${ALL_TABS[next]}`)?.focus()
  }

  /** Switch of one capability: the same rule on every tab, so the tabs cannot disagree. */
  const toggle = (plugin: PluginInfo, kind: CapabilityKind, name: string, isOn: boolean) => onChange(setCapabilityOn(selection, plugin, kind, name, !isOn))

  // ----- the rows of each tab, after search and "only on" -----
  const pluginRows = bundles.filter((p) => {
    const matches = !q || has(labelOf(p), q) || has(p.description, q)
    return matches && (!onlyOn || bundleState(p) !== 'false')
  })
  const skillRows = skills.filter(({ plugin, skill }) => {
    const matches = !q || has(skill.name, q) || has(skill.description, q) || has(labelOf(plugin), q)
    return matches && (!onlyOn || isCapabilityOn(selection, plugin.id, 'skill', skill.name))
  })
  const serverRows = servers.filter(({ plugin, server }) => {
    const matches = !q || has(server.name, q) || has(labelOf(plugin), q)
    return matches && (!onlyOn || isCapabilityOn(selection, plugin.id, 'server', server.name))
  })
  const shown = tab === 'plugin' ? pluginRows.length : tab === 'skill' ? skillRows.length : serverRows.length

  /** "4 skill · 3 servizi" of a plugin (the services part is left out when it has none). */
  const contents = (p: PluginInfo) => {
    const nSkills = p.skills.length
    const nServers = p.mcpServers.filter((s) => !s.unsupported).length
    const a = t(nSkills === 1 ? 'desktop.agents.skillsOne' : 'desktop.agents.skillsMany', { count: nSkills })
    return nServers === 0 ? a : `${a} · ${t(nServers === 1 ? 'desktop.agents.serversOne' : 'desktop.agents.serversMany', { count: nServers })}`
  }

  return (
    <>
      {/* The segment: one tab per kind, each with its own counter so the whole picture is visible from any tab. */}
      <div className="ag-seg" role="tablist" aria-label={t('desktop.agents.tabsLabel')} onKeyDown={onTabKeys}>
        {ALL_TABS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`${uid}-tab-${k}`}
            aria-selected={tab === k}
            aria-controls={`${uid}-panel`}
            tabIndex={tab === k ? 0 : -1}
            onClick={() => setTab(k)}
          >
            <b>
              {tabIcon[k]}
              {tabLabel[k]}
            </b>
            <small>{counters[k]}</small>
          </button>
        ))}
      </div>

      <div className="ag-abt">
        <label className="ag-find">
          <Search aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('desktop.agents.searchTab')} aria-label={t('desktop.agents.searchTab')} />
        </label>
        <button type="button" className="ag-tg" aria-pressed={onlyOn} onClick={() => setOnlyOn((v) => !v)}>
          {t('desktop.agents.onlyOn')}
        </button>
      </div>

      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`}>
        <p className="ag-lead">{t(tab === 'plugin' ? 'desktop.agents.leadPlugin' : tab === 'skill' ? 'desktop.agents.leadSkill' : 'desktop.agents.leadServer')}</p>

        {shown > 0 ? (
          <ul className="ag-rows">
            {tab === 'plugin'
              ? pluginRows.map((p) => {
                  const state = bundleState(p)
                  const { on, total } = capabilityCount(selection, p)
                  const name = labelOf(p)
                  return (
                    <li key={p.id}>
                      {/* A bundle is a checkbox, not a switch: it has a third, "mixed", state. */}
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={state === 'mixed' ? 'mixed' : state === 'true'}
                        aria-label={t(state === 'true' ? 'desktop.agents.offAllFor' : 'desktop.agents.onAllFor', { name })}
                        className="ag-r"
                        onClick={() => onChange(setAllCapabilities(selection, p, state !== 'true'))}
                      >
                        <span className="l">
                          <span className="ag-mg" aria-hidden>
                            {name.charAt(0).toUpperCase()}
                          </span>
                          <span>
                            <b>
                              {name}
                              <span className="ag-tag">{originOf(p)}</span>
                            </b>
                            {p.description ? <small>{p.description}</small> : null}
                            <small>
                              {contents(p)} —{' '}
                              <span className="st">
                                {state === 'true' ? t('desktop.agents.pluginAllOn') : state === 'mixed' ? t('desktop.agents.pluginSomeOn', { on, total }) : t('desktop.agents.pluginOff')}
                              </span>
                            </small>
                          </span>
                        </span>
                        <span className="ag-sw" aria-hidden />
                      </button>
                    </li>
                  )
                })
              : null}

            {tab === 'skill'
              ? skillRows.map(({ plugin, skill }) => {
                  const isOn = isCapabilityOn(selection, plugin.id, 'skill', skill.name)
                  return (
                    <li key={`${plugin.id}:${skill.name}`}>
                      <button type="button" role="switch" aria-checked={isOn} className="ag-r" onClick={() => toggle(plugin, 'skill', skill.name, isOn)}>
                        <span className="l">
                          <span>
                            <b>
                              {skill.name}
                              {fromOf(plugin) ? <span className="from">{fromOf(plugin)}</span> : null}
                            </b>
                            {skill.description ? <small>{skill.description}</small> : null}
                          </span>
                        </span>
                        <span className="ag-sw" aria-hidden />
                      </button>
                    </li>
                  )
                })
              : null}

            {tab === 'server'
              ? serverRows.map(({ plugin, server }) => {
                  const isOn = isCapabilityOn(selection, plugin.id, 'server', server.name)
                  // Tools allowed for good are stored as `<server>/<tool>`; they belong under that server's row.
                  const allowed = isOn ? allowedToolsOf(selection, plugin.id).filter((tool) => tool.startsWith(`${server.name}/`)) : []
                  return (
                    <li key={`${plugin.id}:${server.name}`} className="wrap">
                      <button type="button" role="switch" aria-checked={isOn} className="ag-r" onClick={() => toggle(plugin, 'server', server.name, isOn)}>
                        <span className="l">
                          <span>
                            <b>
                              {server.name}
                              <span className="from">
                                {t(server.transport === 'stdio' ? 'desktop.plugins.mcpLocal' : 'desktop.plugins.mcpRemote')}
                                {fromOf(plugin) ? ` · ${fromOf(plugin)}` : ''}
                              </span>
                            </b>
                            <small>{t('desktop.agents.serviceHint')}</small>
                          </span>
                        </span>
                        <span className="ag-sw" aria-hidden />
                      </button>
                      {allowed.length > 0 ? (
                        <div className="ag-ok row">
                          {t('desktop.agents.allowedHere')}
                          <ul>
                            {allowed.map((tool) => {
                              const label = tool.slice(server.name.length + 1)
                              return (
                                <li key={tool}>
                                  {label}
                                  <button
                                    type="button"
                                    aria-label={t('desktop.agents.askAgain', { tool: label })}
                                    title={t('desktop.agents.askAgainShort')}
                                    onClick={() => onChange(revokeTool(selection, plugin.id, tool))}
                                  >
                                    <X aria-hidden />
                                  </button>
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      ) : null}
                    </li>
                  )
                })
              : null}
          </ul>
        ) : (
          <p className="ag-none">{q ? t('desktop.agents.noMatch', { q: query.trim() }) : t('desktop.agents.noneOn')}</p>
        )}

        {tab === 'plugin' && !q && !onlyOn
          ? damaged.map((p) => (
              <p key={p.id} className="ag-brk">
                <TriangleAlert aria-hidden />
                <span>{t('desktop.agents.damaged', { name: labelOf(p) })}</span>
              </p>
            ))
          : null}
      </div>
    </>
  )
}

