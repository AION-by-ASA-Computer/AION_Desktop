/**
 * Capability picker of the agent editor: what the agent can use, as tiles grouped by plugin.
 *
 * Role: replaces the old two-level switch list. Each skill and each connected service of an installed plugin is
 * one tile (a `role="switch"` button); turning it on lights the tile with the agent's colour. The picker is
 * controlled: the parent owns the plugin selection and receives the next one in `onChange`. All the selection
 * rules live in `skill-selection.ts`; this file only lists, filters and renders.
 * - Search matches the name and description of a capability and the name of its plugin.
 * - "Solo attive" hides what is off.
 * - Under a service tile that is on, the tools the user allowed for good appear as chips that take the permission back.
 * - A damaged plugin cannot be used, so it has no tiles: one line says so (only when nothing filters the list).
 * Plain words: skills are "capacità", MCP servers are "servizi collegati".
 * Used by: `AgentEditorDialog` (Capacità step).
 */
import { FileText, Plug, Search, TriangleAlert, X, Check } from 'lucide-react'
import { useMemo, useState } from 'react'

import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentPluginSelection, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { allowedToolsOf, capabilityCount, isCapabilityOn, pickablePlugins, revokeTool, setAllCapabilities, setCapabilityOn, type CapabilityKind } from './skill-selection'

/** One tile of the picker. */
interface Tile {
  kind: CapabilityKind
  name: string
  description: string
}

/** True when `text` contains the lowercase search `q`. */
const has = (text: string | undefined, q: string) => (text ?? '').toLowerCase().includes(q)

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
  const [query, setQuery] = useState('')
  const [onlyOn, setOnlyOn] = useState(false)
  const q = query.trim().toLowerCase()

  /** Name a plugin goes by in the UI: the personal plugin has a friendlier one. */
  const labelOf = (p: PluginInfo) => (p.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : p.name)

  // Groups after search and filter. A plugin whose own name matches shows all its tiles.
  const { groups, damaged } = useMemo(() => {
    const usable = pickablePlugins(plugins)
    const result: { plugin: PluginInfo; tiles: Tile[] }[] = []
    for (const plugin of usable) {
      if (plugin.error) continue
      const pluginMatches = !q || has(labelOf(plugin), q)
      const all: Tile[] = [
        ...plugin.skills.map((s): Tile => ({ kind: 'skill', name: s.name, description: s.description })),
        // A service this app cannot run is not offered.
        ...plugin.mcpServers.filter((s) => !s.unsupported).map((s): Tile => ({ kind: 'server', name: s.name, description: t('desktop.agents.serviceHint') })),
      ]
      const tiles = all.filter(
        (tile) => (pluginMatches || has(tile.name, q) || has(tile.description, q)) && (!onlyOn || isCapabilityOn(selection, plugin.id, tile.kind, tile.name)),
      )
      if (tiles.length > 0) result.push({ plugin, tiles })
    }
    return { groups: result, damaged: usable.filter((p) => p.error) }
    // `labelOf` and `t` only change with the language, which re-renders anyway.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plugins, q, onlyOn, selection, t])

  return (
    <>
      <div className="ag-abt">
        <label className="ag-find">
          <Search aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('desktop.agents.search')} aria-label={t('desktop.agents.search')} />
        </label>
        <button type="button" className="ag-tg" aria-pressed={onlyOn} onClick={() => setOnlyOn((v) => !v)}>
          {t('desktop.agents.onlyOn')}
        </button>
      </div>

      {groups.map(({ plugin, tiles }) => {
        const { on, total } = capabilityCount(selection, plugin)
        const full = on === total
        const name = labelOf(plugin)
        return (
          <section key={plugin.id} className="ag-gp" aria-label={name}>
            <header>
              <h3>{name}</h3>
              <span>{t('desktop.agents.countOf', { on, total })}</span>
              <button
                type="button"
                className="ag-lnk"
                aria-label={t(full ? 'desktop.agents.offAllFor' : 'desktop.agents.onAllFor', { name })}
                onClick={() => onChange(setAllCapabilities(selection, plugin, !full))}
              >
                {t(full ? 'desktop.agents.offAll' : 'desktop.agents.onAll')}
              </button>
            </header>
            <ul className="tiles">
              {tiles.map((tile) => {
                const isOn = isCapabilityOn(selection, plugin.id, tile.kind, tile.name)
                // Tools allowed for good are stored as `<server>/<tool>`; they belong under that server's tile.
                const allowed = isOn && tile.kind === 'server' ? allowedToolsOf(selection, plugin.id).filter((tool) => tool.startsWith(`${tile.name}/`)) : []
                return (
                  <li key={`${tile.kind}:${tile.name}`} className={`tile${isOn ? ' on' : ''}`}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isOn}
                      className="ag-it"
                      onClick={() => onChange(setCapabilityOn(selection, plugin, tile.kind, tile.name, !isOn))}
                    >
                      <span>
                        <b className="kind">
                          {tile.kind === 'server' ? <Plug aria-hidden /> : <FileText aria-hidden />}
                          <span>{tile.name}</span>
                        </b>
                        {tile.description ? <small>{tile.description}</small> : null}
                      </span>
                      <span className="mk" aria-hidden>
                        <Check />
                      </span>
                    </button>
                    {allowed.length > 0 ? (
                      <div className="ag-ok">
                        {t('desktop.agents.allowedHere')}
                        <ul>
                          {allowed.map((tool) => {
                            const label = tool.slice(tile.name.length + 1)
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
              })}
            </ul>
          </section>
        )
      })}

      {groups.length === 0 ? <p className="ag-none">{q ? t('desktop.agents.noMatch', { q: query.trim() }) : t('desktop.agents.noneOn')}</p> : null}

      {!q && !onlyOn
        ? damaged.map((p) => (
            <p key={p.id} className="ag-brk">
              <TriangleAlert aria-hidden />
              <span>{t('desktop.agents.damaged', { name: labelOf(p) })}</span>
            </p>
          ))
        : null}
    </>
  )
}
