/**
 * A button of the browser bar that opens a small menu under it.
 *
 * Role: the bar is one row, so what does not fit in it (the other dock panels, the list of tabs) sits behind a
 * button. Follows the WAI-ARIA menu button pattern: Enter, Space or ArrowDown open it on the current entry, arrows
 * and Home/End move, Esc closes and gives the focus back, a press outside closes. The entries are `MenuItem`s.
 * Used by: `BrowserBar.tsx` (dock panels) and `BrowserTabs.tsx` (tabs).
 */
import { createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { cn } from '@/lib/cn'

interface Props {
  /** Name of the button and of the menu. */
  label: string
  /** What the button shows. */
  trigger: ReactNode
  triggerClassName: string
  /** Position and width of the menu inside the panel. */
  menuClassName: string
  /** The entries (`MenuItem`), shown while it is open. */
  children: ReactNode
}

/** Closes the menu around an entry: choosing one always ends the choice. */
const CloseMenu = createContext<() => void>(() => {})

/** Entries reached with the arrows; the current one (`aria-checked`) gets the focus first. */
const ENTRIES = '[role^="menuitem"]'

/** The button and, while open, its menu. */
export function BarMenu({ label, trigger, triggerClassName, menuClassName, children }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  // After every render, not only on opening: closing a tab from the menu removes the focused entry, and the
  // keyboard would be left on nothing.
  useEffect(() => {
    const menu = menuRef.current
    if (!open || !menu || menu.contains(document.activeElement)) return
    ;(menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector<HTMLElement>(ENTRIES))?.focus()
  })

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const onMenuKey = (e: KeyboardEvent) => {
    const entries = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENTRIES) ?? [])]
    const at = entries.indexOf(document.activeElement as HTMLElement)
    const move = (n: number) => entries[(n + entries.length) % entries.length]?.focus()
    if (e.key === 'ArrowDown') move(at + 1)
    else if (e.key === 'ArrowUp') move(at - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(entries.length - 1)
    else if (e.key === 'Escape' || e.key === 'Tab') close()
    else return
    e.preventDefault()
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown') return
          e.preventDefault()
          setOpen(true)
        }}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className={cn(
            // The gap keeps the current entry and the one under the pointer apart: they have the same tint.
            'absolute top-[46px] z-30 flex animate-in flex-col gap-1 rounded-2xl bg-popover p-1.5 text-popover-foreground shadow-[var(--preview-float-shadow)] duration-150 fade-in-0 slide-in-from-top-1 motion-reduce:animate-none',
            menuClassName,
          )}
        >
          <CloseMenu value={close}>{children}</CloseMenu>
        </div>
      ) : null}
    </>
  )
}

/** One entry. `checked`: it is one of several to choose from, and whether it is the current one. */
export function MenuItem({
  icon,
  label,
  hint,
  checked,
  disabled,
  onSelect,
  onDelete,
  className,
}: {
  icon: ReactNode
  label: string
  hint?: string
  checked?: boolean
  /** Greyed out and inert, but still readable: the label says why. */
  disabled?: boolean
  onSelect: () => void
  /** Delete key and middle click. */
  onDelete?: () => void
  className?: string
}) {
  const close = useContext(CloseMenu)
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      aria-disabled={disabled}
      tabIndex={-1}
      onClick={() => {
        if (disabled) return
        close()
        onSelect()
      }}
      onAuxClick={(e) => {
        if (e.button === 1) onDelete?.()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Delete' || !onDelete) return
        e.preventDefault()
        onDelete()
      }}
      className={cn(
        'flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[0.9rem] outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.09]',
        checked && 'bg-foreground/[0.06]',
        disabled && 'cursor-not-allowed text-muted-foreground',
        className,
      )}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className={cn('block font-medium', disabled ? 'text-pretty' : 'truncate')}>{label}</span>
        {hint ? <span className="block truncate text-[0.82rem] text-muted-foreground">{hint}</span> : null}
      </span>
    </button>
  )
}
