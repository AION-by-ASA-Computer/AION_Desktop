/**
 * Switches "which agents use this plugin", in the side column of a plugin's page.
 *
 * Role: activation is per agent; this writes the same choice as the agent editor (`profiles.update`) without leaving
 * the page. Switching off keeps the skills and servers the user had excluded for that agent, for when it comes back.
 * Used by: `PluginReader.tsx`.
 */
import { useState } from 'react'

import { Switch } from '@/components/ui/Switch'
import { useData } from '@/data/data-context'
import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { formOf } from '../agents/agent-form'
import { colorStyle, lookOf, SymbolIcon } from '../agents/agent-look'
import { isPluginOn, setPluginOn } from '../agents/skill-selection'
import { pluginErrorText } from './plugin-form'

/** The list; `onChanged` gets the agent as saved. */
export function AgentSwitches({ pluginId, agents, onChanged }: { pluginId: string; agents: AgentProfile[]; onChanged: (agent: AgentProfile) => void }) {
  const t = useT()
  const { profiles } = useData()
  /** Agent being saved: its switch already shows the new value and waits. */
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const toggle = async (agent: AgentProfile, on: boolean) => {
    setSaving(agent.slug)
    setError(null)
    try {
      // Read again first: saving replaces the whole card, and it may have changed since the page loaded.
      const fresh = await profiles.get(agent.slug)
      onChanged(await profiles.update(agent.slug, { ...formOf(fresh), plugins: setPluginOn(fresh.plugins, pluginId, on) }))
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <ul className="space-y-3">
        {agents.map((agent) => {
          const { color, symbol } = lookOf(agent)
          const on = isPluginOn(agent.plugins, pluginId)
          return (
            <li key={agent.slug} className="flex items-center gap-2.5" style={colorStyle(color)}>
              <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--f))] text-white">
                <SymbolIcon symbol={symbol} className="h-4 w-4" />
              </span>
              <Switch
                className="min-w-0 flex-1 !items-center"
                checked={saving === agent.slug ? !on : on}
                disabled={saving !== null}
                onChange={(next) => void toggle(agent, next)}
                label={<span className="line-clamp-2 break-words text-[13px]">{agent.name}</span>}
              />
            </li>
          )
        })}
      </ul>
      {error ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{t('desktop.plugins.activationHint')}</p>
    </>
  )
}
