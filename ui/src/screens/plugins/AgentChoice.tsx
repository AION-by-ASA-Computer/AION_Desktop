/**
 * Checklist of agents: "use it in these agents".
 *
 * Role: activation is per agent only (there is no global switch), so right after a skill is created or a
 * plugin imported the user picks where it applies. Controlled: the parent owns the list of chosen slugs.
 * Used by: `SkillEditorDialog` (new skill) and `ImportPluginDialog`.
 */
import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'

export function AgentChoice({ agents, selected, onChange }: { agents: AgentProfile[]; selected: string[]; onChange: (next: string[]) => void }) {
  const t = useT()
  const toggle = (slug: string) => onChange(selected.includes(slug) ? selected.filter((s) => s !== slug) : [...selected, slug])
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-semibold text-foreground">{t('desktop.plugins.useIn')}</legend>
      <ul className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70 bg-card">
        {agents.map((agent) => (
          <li key={agent.slug}>
            <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm hover:bg-secondary/50">
              <input type="checkbox" checked={selected.includes(agent.slug)} onChange={() => toggle(agent.slug)} className="h-4 w-4 accent-primary" />
              <span className="truncate">{agent.name}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  )
}
