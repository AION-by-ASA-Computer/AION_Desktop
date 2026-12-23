/**
 * Tab strip of the Browser panel: the tabs of the open chat, "+" to add one.
 *
 * The strip shows what the shell says (session.ts) and never guesses: a click asks the shell, whose event
 * then updates the strip. The user and the agent share these tabs; the one the agent is working on has a
 * dot. Looking at another tab does not disturb the agent, which stays on its own.
 *
 * Keyboard: arrow keys, Home and End move between the tabs and show them, Delete closes one (the WAI-ARIA
 * "tabs" pattern with a single tab stop). Rendered by BrowserPanel.tsx.
 */
import { useEffect, useRef } from 'react'
import { Globe, Loader2, Plus, X } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { tabLabel, type BrowserTabs as TabsView } from './session'

interface Props {
  view: TabsView
  /** The agent is working now: its tab gets the dot. */
  agentDrives: boolean
  /** Id of the page area, for `aria-controls`. */
  panelId: string
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onOpen: () => void
}

/** The strip. */
export function BrowserTabs({ view, agentDrives, panelId, onSelect, onClose, onOpen }: Props) {
  const t = useT()
  const listRef = useRef<HTMLDivElement>(null)
  const { tabs, limit } = view
  const full = tabs.length >= limit
  const shownId = tabs.find((tab) => tab.shown)?.id

  // The agent, or a popup, may show a tab that is scrolled out of the strip.
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [shownId, tabs.length])

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    const last = tabs.length - 1
    const target = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[e.key]
    if (target !== undefined) {
      e.preventDefault()
      onSelect(tabs[target]!.id)
      listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus()
    } else if (e.key === 'Delete') {
      e.preventDefault()
      onClose(tabs[index]!.id)
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 pt-1.5">
      <div ref={listRef} role="tablist" aria-label={t('browser.tabs_label')} className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab, index) => {
          const label = tabLabel(tab, t('browser.tab_untitled'))
          const working = agentDrives && tab.agent
          return (
            <div
              key={tab.id}
              className={cn(
                'group flex min-w-16 max-w-44 flex-1 items-center rounded-t-md border border-b-0 text-[11px] transition-colors',
                tab.shown ? 'border-border/60 bg-background text-foreground' : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
              // Middle click closes, as in every browser.
              onAuxClick={(e) => {
                if (e.button === 1) onClose(tab.id)
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.shown}
                aria-controls={panelId}
                tabIndex={tab.shown ? 0 : -1}
                onClick={() => onSelect(tab.id)}
                onKeyDown={(e) => onKeyDown(e, index)}
                title={working ? `${label} · ${t('browser.tab_agent')}` : label}
                className="focus-ring flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 pl-2 text-left"
              >
                {working ? (
                  <span role="img" aria-label={t('browser.tab_agent')} className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
                ) : tab.loading ? (
                  <Loader2 size={11} className="shrink-0 animate-spin" aria-hidden />
                ) : (
                  <Globe size={11} className="shrink-0 opacity-60" aria-hidden />
                )}
                <span className="truncate">{label}</span>
              </button>
              <button
                type="button"
                // Reached with Delete from the tab: a second tab stop per tab would double the way through.
                tabIndex={-1}
                onClick={() => onClose(tab.id)}
                title={t('browser.tab_close', { title: label })}
                aria-label={t('browser.tab_close', { title: label })}
                className={cn(
                  'mx-1 shrink-0 rounded p-0.5 hover:bg-muted hover:text-foreground',
                  !tab.shown && 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100',
                )}
              >
                <X size={11} />
              </button>
            </div>
          )
        })}
      </div>
      <button
        type="button"
        // Not `disabled`: a disabled button shows no tooltip, and the reason is the useful part.
        aria-disabled={full}
        onClick={() => {
          if (!full) onOpen()
        }}
        title={full ? t('browser.tab_limit', { n: limit }) : t('browser.tab_new')}
        aria-label={full ? t('browser.tab_limit', { n: limit }) : t('browser.tab_new')}
        className={cn(
          'mb-1 flex shrink-0 items-center justify-center rounded-md p-1 text-muted-foreground transition-colors',
          full ? 'cursor-not-allowed opacity-40' : 'hover:bg-muted/60 hover:text-foreground',
        )}
      >
        <Plus size={13} />
      </button>
    </div>
  )
}
