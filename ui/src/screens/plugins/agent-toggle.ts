/**
 * Saves a change to what one agent uses, from the Plugins screen.
 *
 * Role: activation is per agent and lives on the agent's card. Every switch of this screen (a whole plugin, or one
 * skill) goes through here, so they all read the card again before writing it, show one save at a time and explain
 * a failure the same way. Used by: `AgentSwitches.tsx`, `SkillAgentRows.tsx`.
 */
import { useState } from 'react'

import { useData } from '@/data/data-context'
import type { AgentPluginSelection, AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { formOf } from '../agents/agent-form'
import { pluginErrorText } from './plugin-form'

/** `onChanged` gets the agent as saved. `saving` is the key of the switch being saved, null when idle. */
export function useAgentToggle(onChanged: (agent: AgentProfile) => void) {
  const t = useT()
  const { profiles } = useData()
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const change = async (key: string, agent: AgentProfile, edit: (plugins: AgentPluginSelection | undefined) => AgentPluginSelection) => {
    setSaving(key)
    setError(null)
    try {
      // Read again first: saving replaces the whole card, and it may have changed since the page loaded.
      const fresh = await profiles.get(agent.slug)
      onChanged(await profiles.update(agent.slug, { ...formOf(fresh), plugins: edit(fresh.plugins) }))
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setSaving(null)
    }
  }
  return { saving, error, change }
}
