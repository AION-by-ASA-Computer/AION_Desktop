/**
 * Permission menu of the composer: how much the agent may do without asking in this chat. MCP servers are not
 * listed: those in the agent's profile always run without asking.
 *
 * Role: shows and changes the mode kept by `useChatPermissions`. Full access needs a second click, and its
 * pill stays highlighted, because it is the only mode that can touch anything on the computer unseen.
 * Folders are not managed here: the user attaches them from the composer's "+" menu, and attaching one is
 * what enables it (see `Composer`).
 * Used by: `Composer`.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ShieldAlert, ShieldCheck, ShieldQuestion, type LucideIcon } from 'lucide-react'

import { placeMenu, type MenuPlacement } from '@/chat/lib/place-menu'
import type { ChatPermissionsState } from '@/chat/useChatPermissions'
import { PERMISSION_MODES, type PermissionMode } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** Full size of the menu in px, before it is limited to the free space. */
const MENU_WIDTH = 400
const MENU_HEIGHT = 330

const MODE_ICON: Record<PermissionMode, LucideIcon> = { ask: ShieldQuestion, auto: ShieldCheck, full: ShieldAlert }

const SECTION_TITLE = 'px-1 text-[0.714em] font-bold uppercase tracking-wider text-muted-foreground'
const SMALL_BUTTON =
  'focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted'

/** The permission pill and its menu. Nothing is shown until the permissions are read. */
export function PermissionModeMenu({ state }: { state: ChatPermissionsState }) {
  const t = useT()
  /** Placement of the open menu; null when closed. */
  const [menu, setMenu] = useState<MenuPlacement | null>(null)
  /** Full access was picked and waits for the second click. */
  const [confirming, setConfirming] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const open = menu !== null

  const close = () => {
    setMenu(null)
    setConfirming(false)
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

  const { permissions } = state
  if (!permissions) return null
  const { mode } = permissions
  const Icon = MODE_ICON[mode]
  const name = t(`desktop.permissions.modes.${mode}.name`)

  const pick = (next: PermissionMode) => {
    if (next === 'full' && mode !== 'full') {
      setConfirming(true)
      return
    }
    if (next !== mode) state.setMode(next)
    setConfirming(false)
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          if (open) return close()
          if (!rootRef.current) return
          // Read again: the mode may have changed elsewhere (a branch, another window) since the last reading.
          state.refresh()
          setMenu(placeMenu(rootRef.current, MENU_WIDTH, MENU_HEIGHT))
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t('desktop.permissions.label')}: ${name}`}
        title={name}
        className={cn(
          'focus-ring inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[0.825rem] font-medium shadow-2xs backdrop-blur-md transition-all duration-200 sm:h-9.5',
          mode === 'full'
            ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
            : open
              ? 'border-primary/40 bg-primary/10 text-primary shadow-xs'
              : 'border-black/[0.08] bg-card/70 text-muted-foreground hover:bg-card/95 hover:text-foreground dark:border-white/[0.12] dark:bg-card/80 dark:hover:bg-card/95',
        )}
      >
        <Icon size={13} className="shrink-0" aria-hidden />
        {/* Only the icon on narrow windows, where the text field needs the room. */}
        <span className="hidden truncate sm:inline">{t(`desktop.permissions.modes.${mode}.short`)}</span>
        <ChevronDown size={10} className="shrink-0 opacity-60" aria-hidden />
      </button>

      {menu ? (
        <div
          role="dialog"
          aria-label={t('desktop.permissions.label')}
          style={menu.style}
          className={cn(
            'custom-scrollbar absolute z-50 flex flex-col gap-3 overflow-y-auto overflow-x-hidden rounded-2xl border border-border bg-popover p-2.5 text-left text-popover-foreground shadow-2xl ring-1 ring-border/50 animate-in fade-in-0 zoom-in-95 duration-200',
            menu.below ? 'top-full mt-2 slide-in-from-top-2' : 'bottom-full mb-2 slide-in-from-bottom-2',
          )}
        >
          <div className="space-y-1" role="group" aria-label={t('desktop.permissions.title')}>
            <div className={cn(SECTION_TITLE, 'pb-1')}>{t('desktop.permissions.title')}</div>
            {PERMISSION_MODES.map((option) => {
              const OptionIcon = MODE_ICON[option]
              const selected = option === mode
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => pick(option)}
                  className={cn(
                    'focus-ring flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors',
                    selected ? 'border-primary/50 bg-primary/10' : 'border-transparent hover:bg-muted/70',
                  )}
                >
                  <OptionIcon
                    size={15}
                    className={cn('mt-0.5 shrink-0', option === 'full' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-semibold text-foreground">{t(`desktop.permissions.modes.${option}.name`)}</span>
                    <span className="block text-[0.72rem] leading-snug text-muted-foreground">{t(`desktop.permissions.modes.${option}.description`)}</span>
                  </span>
                  {selected ? <Check size={14} className="mt-0.5 shrink-0 text-primary" aria-hidden /> : null}
                </button>
              )
            })}
            {confirming ? (
              <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[0.75rem] leading-snug">
                <p className="text-foreground">{t('desktop.permissions.confirmFull')}</p>
                <div className="mt-2.5 flex justify-end gap-2">
                  <button type="button" className={SMALL_BUTTON} onClick={() => setConfirming(false)}>
                    {t('desktop.permissions.cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      state.setMode('full')
                      setConfirming(false)
                    }}
                    className="focus-ring cursor-pointer rounded-lg bg-amber-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-700"
                  >
                    {t('desktop.permissions.enableFull')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <p className="border-t border-border/40 px-1 pt-2 text-[0.68rem] leading-snug text-muted-foreground">{t('desktop.permissions.limits')}</p>
        </div>
      ) : null}
    </div>
  )
}
