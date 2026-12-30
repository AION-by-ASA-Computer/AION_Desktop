/**
 * The mark of a project: a small stack of paper sheets with its initials on the front one, coming out of its poster.
 *
 * Role: a project is recognised by its initials and its colour; the sheets fan out on hover (poster.css). Decorative: the
 * name is written beside it. Used by: `ProjectsPage`, `ProjectWorkspace`, `NewProjectDialog`, `ProjectSettingsDialog`,
 * `ProjectMark` (sidebar), `shell/ChatHeader`.
 */
import '@/components/poster/styles'
import { initials } from './project-ui'

export function ProjectSheets({ name }: { name: string }) {
  return (
    <span className="po-sheets" aria-hidden>
      <i />
      <i />
      {/* No initials yet while the name is being typed. */}
      <i>{name.trim() ? initials(name) : null}</i>
    </span>
  )
}
