/**
 * Switch list of the plugins and skills an agent uses, grouped by plugin.
 *
 * Ported from AION_Agents chat-ui (`components/my-profiles/BlockPicker.tsx`, commit c860fcd, Apache-2.0):
 * the row-as-switch look, the search field and the "All / Attached" filter are the same. Differences: items
 * come in two levels (a switch for the whole plugin, then one per skill), the name of a skill is its
 * `name`, there are no "revoked" items (no admin rules on the desktop) and a damaged plugin is listed
 * but locked. Controlled: the parent owns the selection and gets the next one in `onChange`.
 * Used by: `AgentEditorDialog` (Skills tab).
 */
import { useMemo, useState } from 'react'

import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { AgentPluginSelection, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { isPluginOn, isSkillOn, pickablePlugins, setPluginOn, setSkillOn } from './skill-selection'

/** Visual switch (the whole row is the button). */
function SwitchMark({ on, muted }: { on: boolean; muted?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200', on ? 'bg-foreground' : 'bg-muted-foreground/30', muted && 'opacity-60')}
    >
      <span
        className={cn(
          'absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-background shadow-sm transition-transform duration-200 ease-out',
          on && 'translate-x-4',
        )}
      />
    </span>
  )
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
  const [attachedOnly, setAttachedOnly] = useState(false)

  // Groups after the search and the "attached" filter; a plugin stays when its own name matches.
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return pickablePlugins(plugins)
      .map((plugin) => {
        const pluginMatches = !q || has(plugin.name, q) || has(plugin.description, q)
        const skills = plugin.skills.filter(
          (s) => (pluginMatches || has(s.name, q) || has(s.description, q)) && (!attachedOnly || isSkillOn(selection, plugin.id, s.name)),
        )
        const visible = skills.length > 0 || (pluginMatches && !attachedOnly && plugin.skills.length === 0) || (pluginMatches && attachedOnly && isPluginOn(selection, plugin.id) && plugin.skills.length === 0)
        return { plugin, skills, visible }
      })
      .filter((g) => g.visible)
  }, [plugins, query, attachedOnly, selection])

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('desktop.agents.skillsSearch')}
          className="h-10 w-full flex-1 rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-zinc-400 focus:ring-2 focus:ring-zinc-400/20 dark:border-white/15 dark:bg-black/40 dark:focus:border-zinc-500"
        />
        <div role="group" aria-label={t('myProfilesPage.filter_aria')} className="inline-flex shrink-0 rounded-xl border border-border bg-background p-0.5">
          {[
            { v: false, label: t('myProfilesPage.filter_all') },
            { v: true, label: t('myProfilesPage.filter_attached') },
          ].map((o) => (
            <button
              key={String(o.v)}
              type="button"
              aria-pressed={attachedOnly === o.v}
              onClick={() => setAttachedOnly(o.v)}
              className={cn(
                'focus-ring h-9 rounded-[10px] px-3.5 text-sm font-medium transition-colors',
                attachedOnly === o.v ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {groups.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t('desktop.agents.skillsNone')}</p> : null}

      {groups.map(({ plugin, skills }) => {
        const pluginOn = isPluginOn(selection, plugin.id)
        const locked = Boolean(plugin.error)
        return (
          <section key={plugin.id} className="overflow-hidden rounded-2xl border border-border/70 bg-card">
            {/* Plugin row: one switch for the whole plugin. */}
            <button
              type="button"
              role="switch"
              aria-checked={pluginOn && !locked}
              disabled={locked}
              onClick={() => onChange(setPluginOn(selection, plugin.id, !pluginOn))}
              className="focus-ring flex w-full min-w-0 items-center gap-3.5 bg-muted/30 px-4 py-3 text-left transition-colors hover:bg-secondary/50 disabled:cursor-not-allowed"
            >
              <SwitchMark on={pluginOn && !locked} muted={locked} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-sm font-semibold">
                    {plugin.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : plugin.name}
                  </span>
                  {locked ? (
                    <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      {t('desktop.plugins.damaged')}
                    </span>
                  ) : null}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={plugin.error ?? plugin.description}>
                  {plugin.error ?? (plugin.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalHint') : plugin.description)}
                </span>
              </span>
            </button>
            {/* Skill rows: a plugin that is off shows them dimmed, so the user sees what switching it on brings. */}
            {skills.length > 0 ? (
              <ul className="divide-y divide-border/50 border-t border-border/50">
                {skills.map((skill) => {
                  const on = isSkillOn(selection, plugin.id, skill.name)
                  return (
                    <li key={skill.name}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        disabled={locked}
                        onClick={() => onChange(setSkillOn(selection, plugin.id, skill.name, !on))}
                        className="focus-ring flex w-full min-w-0 items-center gap-3.5 py-3 pl-8 pr-4 text-left transition-colors hover:bg-secondary/50 disabled:cursor-not-allowed"
                      >
                        <SwitchMark on={on} muted={!pluginOn || locked} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-mono text-[13px] font-medium">{skill.name}</span>
                          {skill.description ? (
                            <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={skill.description}>
                              {skill.description}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </section>
        )
      })}
    </div>
  )
}
