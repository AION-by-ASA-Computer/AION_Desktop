/**
 * Agent menu of the composer: shows the agent of the chat and lets the user pick another one at any time.
 *
 * Ported from AION_Agents chat-ui (agent menu of `components/chat/ChatWorkspace.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Same look and behaviour: search, two-column cards, a star for
 * the default agent, a link to manage the agents. Differences: all texts go through i18n, the link opens the
 * desktop Agents page, Escape closes the menu and its size is limited to the chat pane (the window can be
 * small and the right dock narrows the pane, which clips what overflows it).
 * Used by: `Composer`.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown, Search, Settings, Star, User } from 'lucide-react'

import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { Link } from '@/router'

/** Full size of the menu in px (header, search, list, footer), before it is limited to the free space. */
const MENU_WIDTH = 512
const MENU_HEIGHT = 448
/** Space in px kept between the menu and the edges of the chat pane. */
const MENU_MARGIN = 12

type Props = {
  agents: AgentProfile[]
  /** The agent in use in this chat. */
  value: string
  /** The agent new chats start with (filled star). */
  defaultSlug: string
  onChange: (slug: string) => void
  onSetDefault: (slug: string) => void
}

/**
 * Where the menu opens and how big it can be, measured when it opens: above the trigger, or below it when
 * there is more room there (empty chat, where the composer sits in the middle of the pane).
 */
function placeMenu(trigger: HTMLElement): { below: boolean; style: CSSProperties } {
  const rect = trigger.getBoundingClientRect()
  const pane = (trigger.closest('#chat-pane') ?? document.documentElement).getBoundingClientRect()
  const above = rect.top - pane.top
  const under = pane.bottom - rect.bottom
  const below = above < MENU_HEIGHT && under > above
  return {
    below,
    style: {
      width: Math.min(MENU_WIDTH, pane.right - rect.left - MENU_MARGIN),
      maxHeight: Math.min(MENU_HEIGHT, (below ? under : above) - MENU_MARGIN * 2),
    },
  }
}

/** The agent pill and its menu. */
export function ProfileSelectorDropdown({ agents, value, defaultSlug, onChange, onSetDefault }: Props) {
  const t = useT()
  /** Placement of the open menu; null when closed. */
  const [menu, setMenu] = useState<ReturnType<typeof placeMenu> | null>(null)
  const [search, setSearch] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const open = menu !== null

  /** Close and forget the search, so the next opening shows every agent. */
  const close = () => {
    setMenu(null)
    setSearch('')
  }

  // Close on a click elsewhere or with Escape.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q ? agents.filter((a) => a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q)) : agents
  }, [agents, search])

  const name = agents.find((a) => a.slug === value)?.name ?? t('chat.profile.label')

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => (open ? close() : rootRef.current && setMenu(placeMenu(rootRef.current)))}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t('chat.profile.label')}: ${name}`}
        title={name}
        className={cn(
          'focus-ring inline-flex h-9 max-w-[9.5rem] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[0.825rem] font-medium shadow-2xs backdrop-blur-md transition-all duration-200 sm:h-9.5 sm:max-w-[13.5rem]',
          open
            ? 'border-primary/40 bg-primary/10 text-primary shadow-xs'
            : 'border-black/[0.08] bg-card/70 text-muted-foreground hover:bg-card/95 hover:text-foreground dark:border-white/[0.12] dark:bg-card/80 dark:hover:bg-card/95',
        )}
      >
        <User size={12} className="shrink-0" aria-hidden />
        <span className="truncate">{name}</span>
        <ChevronDown size={10} className="shrink-0 opacity-60" aria-hidden />
      </button>

      {menu ? (
        <div
          role="dialog"
          aria-label={t('chat.profile.select')}
          style={menu.style}
          className={cn(
            'absolute left-0 z-50 flex flex-col rounded-2xl border border-border bg-popover p-2.5 text-popover-foreground shadow-2xl ring-1 ring-border/50 animate-in fade-in-0 zoom-in-95 duration-200',
            menu.below ? 'top-full mt-2 slide-in-from-top-2' : 'bottom-full mb-2 slide-in-from-bottom-2',
          )}
        >
          <div className="flex items-center justify-between border-b border-border/40 px-1 pb-2">
            <div className="text-[0.714em] font-bold uppercase tracking-wider text-muted-foreground">{t('chat.profile.select')}</div>
            <span className="text-[0.68em] font-medium text-muted-foreground/70">{filtered.length}</span>
          </div>

          <div className="relative my-2">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('desktop.chat.agentSearch')}
              aria-label={t('desktop.chat.agentSearch')}
              autoFocus
              className="w-full rounded-xl border border-black/[0.08] bg-muted/40 py-1.5 pl-8 pr-3 text-xs text-foreground transition-all placeholder:text-muted-foreground/60 focus:border-primary/40 focus:bg-background/80 focus:outline-none focus:ring-2 focus:ring-primary/20 dark:border-white/[0.08]"
            />
          </div>

          <div className="custom-scrollbar grid min-h-0 flex-1 grid-cols-1 gap-1.5 overflow-y-auto overflow-x-hidden p-0.5 sm:grid-cols-2">
            {filtered.map((agent) => {
              const selected = agent.slug === value
              const isDefault = agent.slug === defaultSlug
              const starLabel = t(isDefault ? 'chat.profile.favorite_active' : 'chat.profile.favorite_set')
              return (
                // Two sibling buttons (pick, star): a button cannot contain another one.
                <div key={agent.slug} className="group relative">
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      onChange(agent.slug)
                      close()
                    }}
                    className={cn(
                      'focus-ring flex h-full w-full cursor-pointer flex-col rounded-xl border p-2 text-left transition-all duration-200',
                      selected
                        ? 'border-primary/50 bg-primary/10 shadow-xs ring-1 ring-primary/20'
                        : 'border-border/60 bg-muted/30 hover:border-border hover:bg-muted/70 hover:shadow-xs dark:bg-card dark:hover:bg-muted/30',
                    )}
                  >
                    <span className="mb-1 flex w-full min-w-0 items-center gap-1.5 pr-6">
                      <span
                        aria-hidden
                        className={cn(
                          'flex h-5 w-5 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold transition-colors',
                          selected
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted text-muted-foreground group-hover:bg-primary/20 group-hover:text-primary',
                        )}
                      >
                        {agent.name.charAt(0).toUpperCase()}
                      </span>
                      <span className="truncate text-xs font-semibold text-foreground transition-colors group-hover:text-primary">{agent.name}</span>
                    </span>
                    {agent.description ? (
                      <span className="line-clamp-2 text-[0.68em] leading-snug text-muted-foreground">{agent.description}</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetDefault(agent.slug)}
                    aria-pressed={isDefault}
                    aria-label={`${starLabel}: ${agent.name}`}
                    title={starLabel}
                    className={cn(
                      'focus-ring absolute right-2 top-2 cursor-pointer rounded p-1 transition-colors',
                      isDefault
                        ? 'text-amber-500 hover:text-amber-600'
                        : 'text-muted-foreground/50 opacity-0 hover:text-amber-500 focus-visible:opacity-100 group-hover:opacity-100',
                    )}
                  >
                    <Star size={12} className={cn(isDefault && 'fill-current')} aria-hidden />
                  </button>
                </div>
              )
            })}
            {filtered.length === 0 ? (
              <div className="col-span-full py-6 text-center text-xs text-muted-foreground">{t('desktop.chat.agentNoMatch')}</div>
            ) : null}
          </div>

          <div className="mt-1.5 border-t border-border/40 pt-1.5">
            <Link
              href="/profiles"
              className="focus-ring flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-all duration-200 hover:bg-muted/50 hover:text-foreground"
            >
              <Settings size={12} className="shrink-0" aria-hidden />
              <span>{t('desktop.chat.agentManage')}</span>
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  )
}
