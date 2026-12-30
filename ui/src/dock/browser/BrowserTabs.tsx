/**
 * Tabs of the open chat in the browser bar. The shown tab is the address field itself (`AddressField.tsx`); here are
 * the others, in two forms:
 * - `TabChips`: one mark per tab, next to the field. Only where the panel is wide enough;
 * - `TabsMenu`: a counter that opens the full list with titles, to change, close or open a tab. Always there.
 *
 * Both show what the shell says (session.ts) and never guess: a click asks the shell, whose event then updates
 * them. The user and the agent share these tabs; the one the agent is working on has a dot. Looking at another tab
 * does not disturb the agent, which stays on its own.
 *
 * Closing: the button in the list, the Delete key or a middle click. Rendered by `BrowserBar.tsx`.
 */
import { ExternalLink, Plus, X } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { BarMenu, MenuItem } from './BarMenu'
import { siteAddress } from './site'
import { SiteMark } from './SiteMark'
import { tabLabel, type BrowserTab, type BrowserTabs as TabsView } from './session'

export interface TabsProps {
  view: TabsView
  /** The agent is working now: its tab gets the dot. */
  agentDrives: boolean
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onOpen: () => void
}

/** Most marks next to the field. Popups can bring the tabs above the usual limit: the list has them all. */
const MAX_CHIPS = 4

/** Says that the agent works on this tab. */
function AgentDot({ label, className }: { label?: string; className?: string }) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('size-[7px] shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none', className)}
    />
  )
}

/** The tabs that are not shown, as marks. */
export function TabChips({ view, agentDrives, onSelect, onClose }: TabsProps) {
  const t = useT()
  const others = view.tabs.filter((tab) => !tab.shown).slice(0, MAX_CHIPS)
  if (others.length === 0) return null
  return (
    <div role="group" aria-label={t('browser.tabs_label')} className="hidden shrink-0 items-center @min-[640px]:flex">
      {others.map((tab) => {
        const working = agentDrives && tab.agent
        const label = tabLabel(tab, t('browser.tab_untitled'))
        const name = working ? `${label} · ${t('browser.tab_agent')}` : label
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelect(tab.id)}
            // Middle click closes, as in every browser.
            onAuxClick={(e) => {
              if (e.button === 1) onClose(tab.id)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Delete') onClose(tab.id)
            }}
            aria-label={name}
            title={name}
            className="focus-ring relative flex size-[30px] shrink-0 items-center justify-center rounded-[10px] transition-colors hover:bg-foreground/[0.07]"
          >
            <SiteMark url={tab.url} loading={tab.loading} />
            {working ? <AgentDot className="absolute right-0.5 top-0.5 ring-2 ring-card" /> : null}
          </button>
        )
      })}
    </div>
  )
}

/**
 * The counter and the list behind it.
 *
 * @param onWindow "open in a window", for the narrow panel whose bar has no room for its button
 * @param windowBusy why the window cannot be opened now, or null
 */
export function TabsMenu({ view, agentDrives, onSelect, onClose, onOpen, onWindow, windowBusy }: TabsProps & { onWindow: () => void; windowBusy: string | null }) {
  const t = useT()
  const { tabs, limit } = view
  const full = tabs.length >= limit
  const works = (tab: BrowserTab) => agentDrives && tab.agent
  const chips = tabs.filter((tab) => !tab.shown).slice(0, MAX_CHIPS)
  // The dot is on the counter only when no mark in the bar can carry it.
  const hiddenWork = tabs.some((tab) => works(tab) && !tab.shown)
  const onChip = chips.some(works)

  return (
    <BarMenu
      label={t('browser.tabs_count', { n: tabs.length })}
      triggerClassName="focus-ring relative flex size-[30px] shrink-0 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground aria-expanded:bg-foreground/10 aria-expanded:text-foreground"
      menuClassName="right-2.5 w-[min(320px,calc(100%-20px))]"
      trigger={
        <>
          <span className="flex size-[18px] items-center justify-center rounded-[6px] border-[1.6px] border-current text-[11px] font-semibold leading-none tabular-nums">{tabs.length}</span>
          {hiddenWork ? <AgentDot className={cn('absolute right-0.5 top-0.5 ring-2 ring-card', onChip && '@min-[640px]:hidden')} /> : null}
        </>
      }
    >
      <div role="group" aria-label={t('browser.tabs_label')} className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
        {tabs.map((tab) => {
          const label = tabLabel(tab, t('browser.tab_untitled'))
          const site = siteAddress(tab.url)?.site
          return (
            <div key={tab.id} className="group relative shrink-0">
              <MenuItem
                icon={<SiteMark url={tab.url} loading={tab.loading} />}
                label={label}
                // A page without a title is already named after its site.
                hint={works(tab) ? t('browser.tab_agent') : site === label ? undefined : site}
                checked={tab.shown}
                onSelect={() => onSelect(tab.id)}
                onDelete={() => onClose(tab.id)}
                className="pr-10"
              />
              {works(tab) ? <AgentDot className="pointer-events-none absolute right-[17px] top-1/2 -translate-y-1/2 group-hover:hidden" /> : null}
              <button
                type="button"
                // Reached with Delete from the entry: a second stop per tab would double the way through.
                tabIndex={-1}
                onClick={() => onClose(tab.id)}
                title={t('browser.tab_close', { title: label })}
                aria-label={t('browser.tab_close', { title: label })}
                className={cn(
                  'absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/10 hover:text-foreground',
                  works(tab) && 'opacity-0 group-hover:opacity-100',
                )}
              >
                <X size={14} aria-hidden />
              </button>
            </div>
          )
        })}
      </div>
      <div role="separator" className="mx-1 my-0.5 border-t border-border" />
      <MenuItem
        icon={<Plus size={16} className="shrink-0" aria-hidden />}
        label={full ? t('browser.tab_limit', { n: limit }) : t('browser.tab_new')}
        disabled={full}
        onSelect={onOpen}
      />
      <MenuItem
        icon={<ExternalLink size={16} className="shrink-0" aria-hidden />}
        label={windowBusy ?? t('browser.open_window')}
        disabled={windowBusy !== null}
        onSelect={onWindow}
        className="@min-[560px]:hidden"
      />
    </BarMenu>
  )
}
