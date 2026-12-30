/**
 * The one bar above the browser screen: dock panels, history, address, tabs, window, close.
 *
 * It replaces the tab bar of the dock while the browser is shown (`DockShell.tsx` gives the panels to it), so the
 * page gets the room of three rows. Everything is in one line of fixed height: the shown tab is the address field,
 * and what the agent is doing is written in it. Only a request to the user (sign in, CAPTCHA, ...) adds a row, since
 * it needs a sentence and two buttons, and lasts long enough for the page to be resized once.
 *
 * The bar follows the width of the panel (320-800 px, container queries): below 560 px "forward", "new tab" and "open
 * in a window" are left to the list of tabs or dropped, below 640 px the marks of the other tabs too.
 *
 * Pure view: state and commands come from `BrowserPanel.tsx`, which renders it.
 */
import { ArrowLeft, ArrowRight, ChevronDown, ExternalLink, Hand, Plus, RotateCw, X, type LucideIcon } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { AddressField, type DriveStatus } from './AddressField'
import { BarMenu, MenuItem } from './BarMenu'
import type { BrowserControl } from './control'
import { TabChips, TabsMenu, type TabsProps } from './BrowserTabs'

/** The dock around the browser: its panels, and how to leave this one. Given by `DockShell.tsx`. */
export interface DockNav {
  panels: { id: string; label: string; icon: LucideIcon }[]
  current: string
  onOpen: (id: string) => void
  onClose: () => void
}

interface Props {
  dock: DockNav
  /** The page can be used: false while the browser starts, after it closed or failed. */
  live: boolean
  /** The shown page. */
  page: { url: string; title: string; loading: boolean }
  /** Tabs of the chat; null while unknown, or when they are in a real window. */
  tabs: TabsProps | null
  control: BrowserControl
  /** What the agent is doing, while it drives; null otherwise. */
  agent: { text: string; short: string } | null
  inWindow: boolean
  /** Another chat's agent is using the browser: opening a window would restart it. */
  busyElsewhere: boolean
  onHistory: (action: 'back' | 'forward' | 'reload') => void
  onEditing: (editing: boolean) => void
  onNavigate: (address: string) => void
  onWindow: () => void
  onTake: () => void
  /** Gives the browser back; `cancelled`: the user did not do what the agent asked. */
  onRelease: (cancelled?: boolean) => void
}

const iconButton =
  'focus-ring flex size-[30px] shrink-0 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground disabled:pointer-events-none disabled:opacity-40'
const textButton = 'focus-ring flex h-7 shrink-0 items-center justify-center rounded-[9px] px-2.5 text-[0.86rem] font-semibold transition-colors'
const userButton = cn(textButton, 'bg-[hsl(var(--browser-user-text))] text-background hover:opacity-90')

export function BrowserBar({ dock, live, page, tabs, control, agent, inWindow, busyElsewhere, onHistory, onEditing, onNavigate, onWindow, onTake, onRelease }: Props) {
  const t = useT()
  const status: DriveStatus | null = agent
    ? { by: 'agent', ...agent }
    : control.mode === 'user'
      ? { by: 'user', text: t('browser.user_waits'), short: t('browser.user_drives') }
      : null
  const CurrentIcon = dock.panels.find((p) => p.id === dock.current)?.icon
  const full = tabs !== null && tabs.view.tabs.length >= tabs.view.limit
  const newTab = full ? t('browser.tab_limit', { n: tabs.view.limit }) : t('browser.tab_new')
  const windowLabel = busyElsewhere ? t('browser.window_busy') : inWindow ? t('browser.back_to_panel') : t('browser.open_window')

  return (
    // Above the screen: the menus open over it. `isolate` keeps their z-index inside the panel.
    <div className="@container relative isolate z-20 shrink-0">
      <div className="flex h-[50px] items-center gap-1 px-2.5" data-testid="browser-bar">
        <BarMenu
          label={t('dock.switch')}
          triggerClassName="focus-ring flex h-8 shrink-0 items-center gap-1 rounded-[10px] pl-2 pr-1.5 text-foreground transition-colors hover:bg-foreground/[0.07] aria-expanded:bg-foreground/[0.07]"
          menuClassName="left-2.5 w-52"
          trigger={
            <>
              {CurrentIcon ? <CurrentIcon size={16} aria-hidden /> : null}
              <ChevronDown size={12} className="opacity-60" aria-hidden />
            </>
          }
        >
          {dock.panels.map(({ id, label, icon: Icon }) => (
            <MenuItem
              key={id}
              icon={<Icon size={16} className="shrink-0 text-muted-foreground" aria-hidden />}
              label={label}
              checked={id === dock.current}
              onSelect={() => {
                if (id !== dock.current) dock.onOpen(id)
              }}
            />
          ))}
        </BarMenu>
        <button
          type="button"
          // The narrowest panel needs the room to say who drives.
          className={cn(iconButton, status && '@max-[379px]:hidden')}
          disabled={!live}
          onClick={() => onHistory('back')}
          title={t('browser.back')}
          aria-label={t('browser.back')}
        >
          <ArrowLeft size={16} aria-hidden />
        </button>
        <button type="button" className={cn(iconButton, 'hidden @min-[560px]:flex')} disabled={!live} onClick={() => onHistory('forward')} title={t('browser.forward')} aria-label={t('browser.forward')}>
          <ArrowRight size={16} aria-hidden />
        </button>

        <AddressField {...page} disabled={!live} status={status} onEditing={onEditing} onNavigate={onNavigate}>
          {/* The agent reloads by itself when it needs to; whoever else drives keeps the button. */}
          {status?.by === 'agent' ? null : (
            <button type="button" className={cn(iconButton, 'size-7')} disabled={!live} onClick={() => onHistory('reload')} title={t('browser.reload')} aria-label={t('browser.reload')}>
              <RotateCw size={14} aria-hidden />
            </button>
          )}
          {status?.by === 'agent' ? (
            <button type="button" onClick={onTake} title={t('browser.take_control')} aria-label={t('browser.take_control')} className={cn(textButton, 'bg-primary text-primary-foreground hover:bg-primary/90')}>
              {t('browser.take_short')}
            </button>
          ) : status?.by === 'user' ? (
            <button type="button" onClick={() => onRelease()} title={t('browser.give_back')} aria-label={t('browser.give_back')} className={userButton}>
              {t('browser.give_short')}
            </button>
          ) : null}
        </AddressField>

        {tabs ? (
          <>
            <TabChips {...tabs} />
            <button
              type="button"
              // Not `disabled`: a disabled button shows no tooltip, and the reason is the useful part.
              aria-disabled={full}
              onClick={() => {
                if (!full) tabs.onOpen()
              }}
              title={newTab}
              aria-label={newTab}
              className={cn(iconButton, 'hidden @min-[560px]:flex', full && 'cursor-not-allowed opacity-40')}
            >
              <Plus size={16} aria-hidden />
            </button>
            <TabsMenu {...tabs} onWindow={onWindow} windowBusy={busyElsewhere ? t('browser.window_busy') : null} />
          </>
        ) : null}
        <button
          type="button"
          className={cn(iconButton, 'hidden @min-[560px]:flex', inWindow && 'bg-primary/10 text-primary')}
          disabled={!live || busyElsewhere}
          onClick={onWindow}
          title={windowLabel}
          aria-label={windowLabel}
        >
          <ExternalLink size={16} aria-hidden />
        </button>
        <button type="button" className={iconButton} onClick={dock.onClose} title={t('dock.close')} aria-label={t('dock.close')}>
          <X size={16} aria-hidden />
        </button>
      </div>

      {control.mode === 'handoff' ? (
        // The agent waits for the user: what it asks, and how control comes back.
        <div role="status" className="flex items-center gap-2.5 bg-warning/[0.14] py-2.5 pl-4 pr-3 text-[0.9rem]">
          <Hand size={16} className="shrink-0 text-[hsl(var(--browser-user-text))]" aria-hidden />
          <div className="min-w-0 flex-1">
            {/* The reason is written by the agent: three lines at most, whole in the tooltip. */}
            <p className="line-clamp-3 break-words font-semibold text-foreground" title={control.reason}>
              {t('browser.handoff_title', { reason: control.reason })}
            </p>
            <p className="text-[0.86rem] text-[hsl(var(--browser-user-text))]">{t(control.kind === 'other' ? 'browser.handoff_hint_manual' : 'browser.handoff_hint_auto')}</p>
          </div>
          <div className="flex shrink-0 gap-1 @max-[419px]:flex-col-reverse">
            <button type="button" onClick={() => onRelease(true)} className={cn(textButton, 'text-foreground hover:bg-foreground/[0.08]')}>
              {t('browser.handoff_cancel')}
            </button>
            <button type="button" onClick={() => onRelease()} className={userButton}>
              {t('browser.handoff_done')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
