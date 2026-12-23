/**
 * The user's own skills, each with the agents that use it.
 *
 * Role: the body of the "My skills" page. Skills the user wrote have nothing to do with each other, so there is no
 * switch for all of them: under every skill there is one toggle per agent, and pressing it gives (or takes away)
 * that skill only. The title opens the skill. Used by: `PluginReader.tsx`.
 */
import { ChevronRight } from 'lucide-react'

import type { AgentProfile, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { isSkillOn, setCapabilityOn } from '../agents/skill-selection'
import { AgentSwitches } from './AgentSwitches'
import { useAgentToggle } from './agent-toggle'

export function SkillAgentRows({
  plugin,
  agents,
  onOpen,
  onChanged,
}: {
  plugin: PluginInfo
  agents: AgentProfile[]
  onOpen: (name: string) => void
  /** An agent got or lost a skill: the agent as saved. */
  onChanged: (agent: AgentProfile) => void
}) {
  const t = useT()
  // One save at a time for the whole list: two rows may change the same agent.
  const toggle = useAgentToggle(onChanged)
  return (
    <>
      {toggle.error ? (
        <p role="alert" className="mb-3 text-[13px] text-destructive">
          {toggle.error}
        </p>
      ) : null}
      <ul className="space-y-3">
        {plugin.skills.map((s) => (
          <li key={s.name} className="pl-skill">
            <button type="button" onClick={() => onOpen(s.name)} className="pl-hit group flex w-full items-start gap-3 text-left">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold tracking-[-0.01em]">{s.title}</span>
                {s.description ? <span className="mt-1 line-clamp-2 block max-w-[80ch] text-[13px] leading-snug text-muted-foreground">{s.description}</span> : null}
              </span>
              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:translate-x-0.5" aria-hidden />
            </button>
            <div className="mt-3.5">
              <AgentSwitches label={t('desktop.plugins.skillAgents', { name: s.title })} scope={s.name} agents={agents} isOn={(a) => isSkillOn(a.plugins, plugin.id, s.name)} edit={(sel, on) => setCapabilityOn(sel, plugin, 'skill', s.name, on)} toggle={toggle} />
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}
