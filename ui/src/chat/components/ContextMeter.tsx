/**
 * Context meter of the composer: how full the model's context is, and what fills it.
 *
 * Role: a small ring with its percentage next to the send button, quiet until the chat gets close to the
 * point where pi summarizes the older messages. It opens a popover with the total, one bar split by
 * group and the groups themselves, each of which opens on what it is made of (which plugin, which tool).
 * Replaces AION Agents' `ContextBudgetBar`, whose panel pushed the composer down and kept the split
 * behind a second click. The numbers come from the `aion-context` pi extension.
 * Used by: `Composer`.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'

import { contextView, formatPercent, formatTokens, type ContextTier } from '@/chat/lib/context-usage'
import { placeMenu, type MenuPlacement } from '@/chat/lib/place-menu'
import { serverDisplayName, toolDisplayName } from '@/chat/lib/tool-names'
import type { ContextBudgetState } from '@/domain/sse/types'
import { getLocale } from '@/i18n/i18n-store'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** Full size of the popover in px, before it is limited to the free space. */
const PANEL_WIDTH = 340
const PANEL_HEIGHT = 460

/** Ring geometry in px. */
const RING = 16
const STROKE = 2.5
const RADIUS = (RING - STROKE) / 2
const LENGTH = 2 * Math.PI * RADIUS

/**
 * Colour of each group: slots of the chart palette in their validated order. The brand red slot is left
 * out because here red means "almost full".
 */
const GROUP_COLOR: Record<string, string> = {
  prompt: 'bg-chart-2',
  plugins: 'bg-chart-3',
  tools: 'bg-chart-4',
  messages: 'bg-chart-7',
  summary: 'bg-chart-5',
}
const OTHER_COLOR = 'bg-muted-foreground'

const RING_COLOR: Record<ContextTier, string> = {
  ok: 'stroke-muted-foreground',
  filling: 'stroke-warning',
  full: 'stroke-destructive',
}

/** Name of one entry of a group (keys: `ContextItem` in `pi/extensions/aion-context-utils.ts`). */
function itemLabel(group: string, key: string, t: ReturnType<typeof useT>): string {
  if (key.startsWith('mcp:')) return serverDisplayName(key.slice('mcp:'.length), t)
  if (key.startsWith('skill:')) return t('chat.context_budget.items.skill', { name: key.slice('skill:'.length) })
  if (group === 'tools' && key !== 'other') return toolDisplayName(key, t)
  return t(`chat.context_budget.items.${key}`)
}

type Props = {
  budget: ContextBudgetState
  /** Window of the model selected now, when known (see `contextView`). */
  modelWindow?: number
}

/** The ring button and its popover. */
export function ContextMeter({ budget, modelWindow }: Props) {
  const t = useT()
  const locale = getLocale()
  /** Placement of the open popover; null when closed. */
  const [panel, setPanel] = useState<MenuPlacement | null>(null)
  /** Group opened on its entries; one at a time, so the popover stays short. */
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  /** Group under the pointer or focus: the rest of the bar fades. */
  const [active, setActive] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const open = panel !== null

  // Close on a click elsewhere or with Escape, which gives the focus back to the button.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setPanel(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setPanel(null)
      buttonRef.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const view = contextView(budget, modelWindow)
  const percent = formatPercent(view.percent)
  const tokens = (n: number) => formatTokens(n, locale)
  const share = (n: number) => `${formatPercent((n / view.window) * 100)}%`
  const label = t('chat.context_budget.button', { pct: percent })
  const hint = view.limit === null ? 'hint_no_limit' : `hint_${view.tier}`

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setPanel(open || !rootRef.current ? null : placeMenu(rootRef.current, PANEL_WIDTH, PANEL_HEIGHT))}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={cn(
          'focus-ring inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2 text-[0.786em] font-medium tabular-nums transition-colors duration-200',
          open ? 'bg-muted text-foreground' : 'hover:bg-muted/70 hover:text-foreground',
          // The number stays in a text colour in every state: the ring carries the warning colour.
          !open && (view.tier === 'ok' ? 'text-muted-foreground' : 'text-foreground'),
        )}
      >
        <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} className="shrink-0 -rotate-90" fill="none" strokeWidth={STROKE} aria-hidden>
          <circle cx={RING / 2} cy={RING / 2} r={RADIUS} className="stroke-foreground/15" />
          <circle
            cx={RING / 2}
            cy={RING / 2}
            r={RADIUS}
            strokeDasharray={LENGTH}
            strokeDashoffset={LENGTH * (1 - view.percent / 100)}
            className={cn(RING_COLOR[view.tier], 'transition-[stroke-dashoffset,stroke] duration-300 ease-out motion-reduce:transition-none')}
          />
        </svg>
        {percent}%
      </button>

      {panel ? (
        <div
          role="dialog"
          aria-label={t('chat.context_budget.title')}
          style={panel.style}
          className={cn(
            'custom-scrollbar absolute z-50 overflow-y-auto rounded-2xl border border-border bg-popover p-4 text-xs text-popover-foreground shadow-2xl ring-1 ring-border/50 animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none',
            panel.below ? 'top-full mt-2 slide-in-from-top-2' : 'bottom-full mb-2 slide-in-from-bottom-2',
          )}
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-semibold">{t('chat.context_budget.title')}</span>
            <span className="tabular-nums text-muted-foreground">
              {t('chat.context_budget.used', { used: tokens(view.used), window: tokens(view.window) })}
            </span>
          </div>

          {/* The whole window: one segment per group, then the free part. The rows below name them. */}
          <div className="relative mt-3" aria-hidden>
            <div className="flex h-2.5 gap-0.5 overflow-hidden rounded bg-foreground/10">
              {view.parts.map((part) => (
                <div
                  key={part.key}
                  // A group too small to be seen still gets a sliver, or its row would match nothing.
                  className={cn(
                    'min-w-[3px] transition-opacity duration-150',
                    GROUP_COLOR[part.key] ?? OTHER_COLOR,
                    active !== null && active !== part.key && 'opacity-30',
                  )}
                  style={{ width: `${(part.tokens / Math.max(view.window, view.used)) * 100}%` }}
                />
              ))}
            </div>
            {/* Where the older messages get summarized. */}
            {view.limit !== null ? (
              <div className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground/70" style={{ left: `${(view.limit / view.window) * 100}%` }} />
            ) : null}
          </div>

          <p className={cn('mt-3 leading-snug', view.tier === 'ok' ? 'text-muted-foreground' : 'font-medium text-foreground')}>
            {t(`chat.context_budget.${hint}`, { limit: tokens(view.limit ?? view.window) })}
          </p>

          <ul className="-mx-2 mt-2.5">
            {view.parts.map((part) => {
              const expanded = openGroup === part.key
              return (
                <li key={part.key} onMouseEnter={() => setActive(part.key)} onMouseLeave={() => setActive(null)}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={expanded ? `${listId}-${part.key}` : undefined}
                    onClick={() => setOpenGroup(expanded ? null : part.key)}
                    onFocus={() => setActive(part.key)}
                    onBlur={() => setActive(null)}
                    className="focus-ring flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
                  >
                    <span className={cn('size-2.5 shrink-0 rounded-[3px]', GROUP_COLOR[part.key] ?? OTHER_COLOR)} aria-hidden />
                    <span className="flex min-w-0 flex-1 items-center gap-1 font-medium">
                      <span className="truncate">{t(`chat.context_budget.parts.${part.key}`)}</span>
                      <ChevronRight
                        size={12}
                        className={cn('shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none', expanded && 'rotate-90')}
                        aria-hidden
                      />
                    </span>
                    <span className="tabular-nums">{tokens(part.tokens)}</span>
                    <span className="w-9 text-right tabular-nums text-muted-foreground">{share(part.tokens)}</span>
                  </button>
                  {expanded ? (
                    <ul id={`${listId}-${part.key}`} className="pb-1.5">
                      {part.items.map((item) => (
                        <li key={item.key} className="flex items-center gap-2 py-0.5 pl-[1.9rem] pr-2 text-muted-foreground">
                          <span className="min-w-0 flex-1 truncate" title={itemLabel(part.key, item.key, t)}>
                            {itemLabel(part.key, item.key, t)}
                          </span>
                          <span className="tabular-nums">{tokens(item.tokens)}</span>
                          {/* Same column as the percentages above, so the token counts line up. */}
                          <span className="w-9 text-right tabular-nums">{share(item.tokens)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              )
            })}
            <li className="flex items-center gap-2 px-2 py-1.5 text-muted-foreground">
              <span className="size-2.5 shrink-0 rounded-[3px] bg-foreground/10" aria-hidden />
              <span className="min-w-0 flex-1">{t('chat.context_budget.free')}</span>
              <span className="tabular-nums">{tokens(view.free)}</span>
              <span className="w-9 text-right tabular-nums">{share(view.free)}</span>
            </li>
          </ul>

          <p className="mt-2 border-t border-border/60 pt-2.5 leading-snug text-muted-foreground">{t('chat.context_budget.estimate')}</p>
        </div>
      ) : null}
    </div>
  )
}
