/**
 * Small stamp of a project: its poster in miniature, with the same colour, paper sheets and initials.
 *
 * Role: lets the user recognise a project at a glance in dense rows, where the full poster does not fit.
 * Ported from AION_Agents chat-ui (`components/projects/project-ui.tsx`, `ProjectMark`), only in the sidebar size.
 * Decorative: the name is always written beside it. Used by: `shell/Sidebar/ProjectTree`.
 */
import { colorOf, colorStyle } from '@/screens/agents/agent-look'
import { ProjectSheets } from './ProjectSheets'

/** `color` is the one picked by the user; without it the colour comes from `slug`, as on the poster. */
export function ProjectMark({ name, slug, color }: { name: string; slug: string; color?: string | null }) {
  return (
    <span aria-hidden className="po-mark" style={colorStyle(colorOf(color, slug))}>
      <ProjectSheets name={name} />
    </span>
  )
}
