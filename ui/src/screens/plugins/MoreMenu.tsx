/**
 * The three-dots menu in the header of the Plugins screen: the ways to bring in a plugin from elsewhere (folder or
 * zip, GitHub link, MCP server) and the marketplace sources.
 *
 * Role: keeps these actions at the top, next to "New skill", instead of at the bottom of a long gallery. It only
 * calls back: the page opens the matching dialog or flow. Keyboard follows the WAI-ARIA menu button pattern:
 * Enter/Space/ArrowDown open on the first item, arrows and Home/End move, Esc closes and returns focus to the button;
 * a press outside closes it. Used by: `PluginsPage.tsx`.
 */
import { Ellipsis, FolderGit2, Loader2, PackagePlus, Server, Store, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'

import { useT } from '@/i18n/use-t'

/** One entry of the menu. */
interface Item {
  icon: LucideIcon
  label: string
  hint: string
  onSelect: () => void
}

/** `busy`: an import is being prepared. `onSources` is missing while the marketplaces are not loaded. */
export function MoreMenu({ busy, onImport, onLink, onAddMcp, onSources }: { busy: boolean; onImport: () => void; onLink: () => void; onAddMcp: () => void; onSources?: () => void }) {
  const t = useT()
  const id = useId()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const items: Item[] = [
    { icon: PackagePlus, label: t('desktop.plugins.importFile'), hint: t('desktop.plugins.importFileHint'), onSelect: onImport },
    { icon: FolderGit2, label: t('desktop.plugins.linkTitle'), hint: t('desktop.plugins.linkMenuHint'), onSelect: onLink },
    { icon: Server, label: t('desktop.plugins.addMcp'), hint: t('desktop.plugins.addMcpHint'), onSelect: onAddMcp },
    ...(onSources ? [{ icon: Store, label: t('desktop.plugins.sourcesTitle'), hint: t('desktop.plugins.sourcesSubtitle'), onSelect: onSources }] : []),
  ]

  /** Close; give focus back to the button when the user closed with the keyboard or picked an item. */
  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }

  // While open: focus the first item and close on a press outside the menu and its button.
  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  /** Arrow/Home/End move between items; Esc and Tab close. */
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const entries = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])]
    const i = entries.indexOf(document.activeElement as HTMLButtonElement)
    const move = (n: number) => entries[(n + entries.length) % entries.length]?.focus()
    if (e.key === 'ArrowDown') move(i + 1)
    else if (e.key === 'ArrowUp') move(i - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(entries.length - 1)
    else if (e.key === 'Escape') close(true)
    else if (e.key === 'Tab') return close(false)
    else return
    e.preventDefault()
  }

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-label={t('desktop.plugins.moreActions')}
        title={t('desktop.plugins.moreActions')}
        disabled={busy}
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className="focus-ring inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-[11px] border border-border bg-card text-foreground transition-colors hover:bg-muted aria-expanded:bg-muted disabled:cursor-wait"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Ellipsis className="h-4 w-4" aria-hidden />}
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={`${id}-menu`}
          role="menu"
          aria-label={t('desktop.plugins.moreActions')}
          onKeyDown={onMenuKey}
          className="absolute right-0 top-[calc(100%+6px)] z-30 w-[300px] plugins-menu origin-top-right rounded-2xl border border-border bg-popover p-1.5 shadow-[0_16px_40px_-16px_rgb(0_0_0/0.55)]"
        >
          {items.map(({ icon: Icon, label, hint, onSelect }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                close(true)
                onSelect()
              }}
              className="focus-ring flex w-full cursor-pointer items-start gap-3 rounded-xl px-2.5 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted"
            >
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-foreground">{label}</span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
