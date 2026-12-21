/**
 * Shared components of the "Progetti" screens: the project monogram and the heading row of the side
 * sections.
 *
 * Ported from AION_Agents chat-ui (`components/projects/project-ui.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Split from `project-ui.ts` (class names and helpers) so that each module
 * either exports only components or none (React Fast Refresh). A project is recognised by its monogram,
 * never by a per-project colour.
 */
import type { ReactNode } from 'react'
import { FolderKanban } from 'lucide-react'

import { cn } from '@/lib/cn'
import { initials } from './project-ui'

/**
 * Monogram of a project: its initials on the primary tint, or the folder icon while the name is not
 * known yet. `size` follows the place it is shown in.
 */
export function ProjectMark({ name, size = 'md' }: { name?: string | null; size?: 'sm' | 'md' | 'lg' }) {
  const box = { sm: 'h-9 w-9 rounded-xl text-xs', md: 'h-11 w-11 rounded-2xl text-sm', lg: 'h-14 w-14 rounded-2xl text-base' }[size]
  return (
    <div
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center border border-primary/20 bg-primary/10 font-bold tracking-tight text-primary',
        box,
      )}
    >
      {name ? initials(name) : <FolderKanban className="h-4 w-4" />}
    </div>
  )
}

/**
 * Heading row of the project side sections (Documenti): icon, title, optional count badge and an
 * action on the right.
 */
export function SectionHeading({
  icon,
  title,
  count,
  action,
}: {
  icon: ReactNode
  title: string
  count?: number
  action?: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-5 pt-4 pb-3">
      <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
        <span className="text-muted-foreground">{icon}</span>
        <span className="truncate">{title}</span>
        {count !== undefined ? (
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold tabular-nums text-muted-foreground dark:bg-zinc-800">
            {count}
          </span>
        ) : null}
      </h2>
      {action}
    </div>
  )
}
