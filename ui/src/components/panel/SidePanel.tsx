/**
 * Frame of the panels on the right of the window: a row of tabs with their icons, the close button and the content below.
 *
 * Role: the dock of a chat and the panel of a project look and work the same because both are drawn here; each caller
 * decides which tabs exist and what they show. No data, no open/closed state.
 * Used by: `dock/DockShell.tsx` (chats) and `screens/projects/ProjectSidePanel.tsx` (project page).
 */
import type { LucideIcon } from 'lucide-react'
import { X } from 'lucide-react'
import { useId, type KeyboardEvent, type ReactNode } from 'react'

import { cn } from '@/lib/cn'

/** One tab of the row. */
export interface SidePanelTab<Id extends string> {
  id: Id
  label: string
  icon: LucideIcon
}

/** Up to this many tabs every name fits the narrowest panel; with more, the inactive ones shrink to their icon. */
const ALL_LABELS_MAX = 4

type Props<Id extends string> = {
  /** Name of the row of tabs for screen readers. */
  label: string
  tabs: SidePanelTab<Id>[]
  /** The tab shown; an id that is not in `tabs` (panel closing) leaves none selected. */
  active: string
  onSelect: (id: Id) => void
  onClose: () => void
  closeLabel: string
  /** False for contents that scroll, or fit, on their own. */
  scroll?: boolean
  children: ReactNode
}

/** The frame. It fills its parent, which gives it width, border and background. */
export function SidePanel<Id extends string>({ label, tabs, active, onSelect, onClose, closeLabel, scroll = true, children }: Props<Id>) {
  const base = useId()
  const collapse = tabs.length > ALL_LABELS_MAX
  const selected = tabs.some((tab) => tab.id === active)

  /** Arrows, Home and End move between the tabs, which are a single stop for the Tab key. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((tab) => tab.id === active)
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key]
    if (to === undefined || tabs.length === 0) return
    e.preventDefault()
    const next = tabs[(to + tabs.length) % tabs.length]!
    onSelect(next.id)
    document.getElementById(`${base}-${next.id}`)?.focus()
  }

  return (
    <div className="@container flex h-full min-h-0 w-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2.5 py-2">
        <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 items-center gap-1">
          {tabs.map(({ id, label: name, icon: Icon }, i) => {
            const on = id === active
            return (
              <button
                key={id}
                id={`${base}-${id}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls={`${base}-panel`}
                aria-label={name}
                title={name}
                tabIndex={on || (!selected && i === 0) ? 0 : -1}
                onClick={() => onSelect(id)}
                className={cn(
                  'focus-ring flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors duration-150',
                  on ? 'bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                )}
              >
                {/* The accent is on the icon: small red text on the red tint would be hard to read. */}
                <Icon className={cn('size-3.5 shrink-0', on && 'text-primary')} aria-hidden />
                <span className={cn('truncate', collapse && !on && 'hidden @min-[560px]:inline')}>{name}</span>
              </button>
            )
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          className="focus-ring flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div
        id={`${base}-panel`}
        role="tabpanel"
        aria-labelledby={selected ? `${base}-${active}` : undefined}
        className={cn('min-h-0 flex-1', scroll ? 'overflow-y-auto' : 'overflow-hidden')}
      >
        {children}
      </div>
    </div>
  )
}
