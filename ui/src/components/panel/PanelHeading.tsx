/**
 * Title row at the top of a side panel tab: name, optional count, then the actions on the right.
 *
 * Role: keeps the same rhythm in the tabs of a chat and of a project.
 * Used by: `dock/ArtifactsPanel`, `screens/projects/DocumentsSection`, `screens/projects/ProjectSidePanel`.
 */
import type { ReactNode } from 'react'

/** Icon-only button for the actions of the row; callers add `title` and `aria-label`. */
export const panelActionCls =
  'focus-ring flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground'

/** The row. `children` are the actions. */
export function PanelHeading({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-2 pl-1">
      <h3 className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</h3>
      {count === undefined ? null : <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
      <div className="ml-auto flex shrink-0 items-center gap-0.5">{children}</div>
    </div>
  )
}
