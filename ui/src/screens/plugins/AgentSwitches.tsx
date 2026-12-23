/**
 * "Which agents use this": one toggle per agent, in the agent's own colour when it is on.
 *
 * Role: activation is per agent, and it is the main thing to decide on every page of this screen, so it always looks
 * the same: in the panel at the top of a plugin or of a skill (`AgentPicker`), and under each of the user's own
 * skills (`SkillAgentRows.tsx`, which shares one save between all its rows). It writes the same choice as the agent
 * editor without leaving the page.
 */
import { Check, ChevronDown, Loader2 } from 'lucide-react'
import { useState } from 'react'

import type { AgentPluginSelection, AgentProfile, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { colorStyle, lookOf, SymbolIcon } from '../agents/agent-look'
import { isPluginOn, isSkillOn, setCapabilityOn, setPluginOn } from '../agents/skill-selection'
import { useAgentToggle } from './agent-toggle'

/** Toggles shown before the rest is folded: about two lines of the panel. */
const MAX_TOGGLES = 8

/**
 * The toggles. With many agents only the first ones are shown, those that are on before the others, and a button
 * unfolds the rest; so a long list neither fills the panel nor repeats itself in full under every skill.
 *
 * @param label accessible name of the group
 * @param scope prefix of the save keys, so that rows sharing one `toggle` show the spinner in the right place
 * @param edit the selection of an agent after switching it on or off
 */
export function AgentSwitches({
  label,
  scope,
  agents,
  isOn,
  edit,
  toggle: { saving, change },
}: {
  label: string
  scope: string
  agents: AgentProfile[]
  isOn: (agent: AgentProfile) => boolean
  edit: (selection: AgentPluginSelection | undefined, on: boolean) => AgentPluginSelection
  toggle: ReturnType<typeof useAgentToggle>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  // The order is decided once, when the page opens: a toggle must not move away from under the pointer.
  const [onFirst] = useState(() => new Set(agents.filter(isOn).map((a) => a.slug)))
  // Folding a single agent would save nothing: the button takes the same room.
  const many = agents.length > MAX_TOGGLES + 1
  const sorted = many ? [...agents.filter((a) => onFirst.has(a.slug)), ...agents.filter((a) => !onFirst.has(a.slug))] : agents
  const shown = many && !open ? sorted.slice(0, MAX_TOGGLES) : sorted
  const hidden = sorted.slice(MAX_TOGGLES)
  const hiddenOn = hidden.filter(isOn).length
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {shown.map((agent) => {
        const { color, symbol } = lookOf(agent)
        const key = `${scope}/${agent.slug}`
        const on = isOn(agent)
        return (
          <button key={agent.slug} type="button" aria-pressed={on} disabled={saving !== null} onClick={() => void change(key, agent, (sel) => edit(sel, !on))} className="pl-agent" style={colorStyle(color)}>
            <span aria-hidden className="pl-agent-mark">
              {saving === key ? <Loader2 className="animate-spin" /> : <SymbolIcon symbol={symbol} />}
            </span>
            <span className="max-w-[22ch] truncate">{agent.name}</span>
            {/* The state must not rest on colour alone. */}
            {on ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
          </button>
        )
      })}
      {many ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="pl-agent more">
          {/* Folded agents that are on are counted: otherwise the visible ones would look like all of them. */}
          {open ? t('desktop.plugins.agentsLess') : t(hiddenOn > 0 ? 'desktop.plugins.agentsMoreOn' : 'desktop.plugins.agentsMore', { count: hidden.length, on: hiddenOn })}
          <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
        </button>
      ) : null}
    </div>
  )
}

/**
 * The toggles of a whole plugin or, with `skill`, of that skill only (the rest of the plugin stays as it was for the
 * agent). Switching a plugin off keeps the skills and servers the user had excluded, for when it comes back.
 * `onChanged` gets the agent as saved.
 */
export function AgentPicker({ plugin, skill, agents, onChanged }: { plugin: PluginInfo; skill?: string; agents: AgentProfile[]; onChanged: (agent: AgentProfile) => void }) {
  const t = useT()
  const toggle = useAgentToggle(onChanged)
  const isOn = (a: AgentProfile) => (skill === undefined ? isPluginOn(a.plugins, plugin.id) : isSkillOn(a.plugins, plugin.id, skill))
  const title = t(skill === undefined ? 'desktop.plugins.agentsTitle' : 'desktop.plugins.activeIn')
  // With no agent the plugin does nothing at all: that matters more than when a change takes effect.
  const hint = !agents.some(isOn) ? 'agentsNone' : skill === undefined ? 'activationHint' : 'skillActivationHint'
  return (
    <div>
      <p className="mb-2.5 text-[13px] font-semibold">{title}</p>
      <AgentSwitches label={title} scope="picker" agents={agents} isOn={isOn} edit={(sel, on) => (skill === undefined ? setPluginOn(sel, plugin.id, on) : setCapabilityOn(sel, plugin, 'skill', skill, on))} toggle={toggle} />
      {toggle.error ? (
        <p role="alert" className="mt-2.5 text-[13px] text-destructive">
          {toggle.error}
        </p>
      ) : null}
      <p className="mt-2.5 max-w-[72ch] text-xs leading-relaxed text-muted-foreground">{t(`desktop.plugins.${hint}`)}</p>
    </div>
  )
}
