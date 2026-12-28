/**
 * Small building blocks shared by the Models screens: badge, status line, buttons, fields, tabs, notices, dialog.
 *
 * Role: keeps the look of the Models section the same everywhere and close to the rest of Settings (borderless
 * tonal surfaces, `settings/settings.css`). Colours come from the design tokens (`success`, `warning`,
 * `destructive`, `foreground`), so light and dark follow the app.
 * Used by: every file under screens/models.
 */
import { Brain, Search, Wrench } from 'lucide-react'
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { ModalShell } from '@/components/ui/ModalShell'
import { Select, type SelectOption } from '@/components/ui/Select'
import type { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

export type T = ReturnType<typeof useT>
export type Tone = 'neutral' | 'good' | 'warn' | 'bad'

const BADGE: Record<Tone, string> = {
  neutral: 'bg-foreground/[0.09] text-foreground/80',
  good: 'bg-success/15 text-success',
  warn: 'bg-warning/15 text-warning',
  bad: 'bg-destructive/15 text-destructive dark:text-red-400',
}
const TEXT: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  good: 'text-success',
  warn: 'text-warning',
  // The dark theme's red is too dark for text on a dark surface.
  bad: 'text-destructive dark:text-red-400',
}
const DOT: Record<Tone, string> = { neutral: 'bg-foreground/35', good: 'bg-success', warn: 'bg-warning', bad: 'bg-destructive' }

/** Small rounded label, for the few facts that must stand out from the text of a row. */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', BADGE[tone])}>{children}</span>
}

/** A state in words, with a dot of its colour. */
export function Status({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-[0.93em] font-medium', TEXT[tone], className)}>
      <span aria-hidden className={cn('h-2 w-2 shrink-0 rounded-full', DOT[tone])} />
      {children}
    </span>
  )
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  /** `icon`: a square button with only an icon; give it an `aria-label`. */
  size?: 'sm' | 'md' | 'icon'
}

const VARIANT = {
  primary: 'bg-foreground text-background hover:bg-foreground/85',
  secondary: 'bg-foreground/[0.09] hover:bg-foreground/[0.16]',
  ghost: 'text-muted-foreground hover:bg-foreground/[0.09] hover:text-foreground',
  danger: 'text-destructive hover:bg-destructive/10 dark:text-red-400',
}
const SIZE = { sm: 'min-h-9 px-3', md: 'min-h-10 px-4', icon: 'h-9 w-9' }

/** Button with the app's focus ring; the same colours as the buttons of the other sections (`st-btn`). */
export function Btn({ variant = 'secondary', size = 'md', className, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        'focus-ring inline-flex shrink-0 items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors disabled:pointer-events-none disabled:opacity-45',
        VARIANT[variant],
        SIZE[size],
        className,
      )}
    />
  )
}

/** Look of the text fields. */
export const FIELD =
  'focus-ring h-10 min-w-0 rounded-xl bg-foreground/[0.07] px-3.5 text-sm font-normal text-foreground placeholder:text-muted-foreground'

/** Search box with its icon. */
export function SearchField({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <div className="relative min-w-48 flex-1">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className={cn(FIELD, 'w-full pl-10')} />
    </div>
  )
}

/** Stands for the empty value, which Radix does not accept for an option. */
const NONE = '__none__'

/** Select dressed like the fields. An option with an empty value is allowed ("use the default"). */
export function Pick({ value, onChange, options, label, placeholder, disabled, mono, className }: {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  /** Accessible name, when no visible label wraps the select. */
  label?: string
  /** Shown when nothing is chosen, for a list without an option for the empty value. */
  placeholder?: string
  disabled?: boolean
  /** Labels in the fixed-width font (model ids). */
  mono?: boolean
  className?: string
}) {
  return (
    <Select
      placeholder={placeholder}
      disabled={disabled}
      mono={mono}
      ariaLabel={label}
      value={value || (placeholder ? '' : NONE)}
      onChange={(v) => onChange(v === NONE ? '' : v)}
      options={options.map((o) => ({ ...o, value: o.value || NONE }))}
      className={cn('h-10 rounded-xl border-0 bg-foreground/[0.07] px-3.5 hover:bg-foreground/[0.12]', className)}
    />
  )
}

/** A labelled field of a dialog, with an optional explanation underneath. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      {label}
      {children}
      {hint ? <span className="text-xs font-normal leading-snug text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

/** Fields of a dialog about the same thing, in two columns when there is room. */
export function FieldGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-3 text-base font-semibold tracking-tight">{title}</legend>
      <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">{children}</div>
    </fieldset>
  )
}

/** Tabs drawn as one bar. Arrow keys move between them, as in any tab list. */
export function Tabs<K extends string>({ label, value, onChange, tabs, className }: {
  label: string
  value: K
  onChange: (id: K) => void
  tabs: ReadonlyArray<{ id: K; label: string; count?: number }>
  className?: string
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex w-fit max-w-full flex-wrap rounded-[14px] bg-foreground/[0.07] p-1', className)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        const next = (tabs.findIndex((x) => x.id === value) + step + tabs.length) % tabs.length
        onChange(tabs[next]!.id)
        e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus()
      }}
    >
      {tabs.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          aria-selected={value === x.id}
          tabIndex={value === x.id ? 0 : -1}
          onClick={() => onChange(x.id)}
          className={cn(
            'focus-ring inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-[10px] px-4 text-sm font-medium leading-none transition-colors',
            value === x.id ? 'bg-background text-foreground shadow-sm dark:bg-foreground/15' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {x.label}
          {x.count ? <span className="text-xs tabular-nums opacity-70">{x.count}</span> : null}
        </button>
      ))}
    </div>
  )
}

/** Message on a tinted surface: an error (announced), a warning or a note. */
export function Notice({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <p role={tone === 'bad' ? 'alert' : 'note'} className={cn('break-words rounded-xl px-4 py-3 text-[0.93em] leading-snug', BADGE[tone], className)}>
      {children}
    </p>
  )
}

/** Progress of a download, from 0 to 1. */
export function Bar({ value }: { value: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-foreground transition-[width]" style={{ width: `${pct}%` }} />
    </div>
  )
}

/** Facts about a model on one line, divided by dots; empty ones are left out. */
export function Facts({ items }: { items: Array<string | null | undefined | false> }) {
  return (
    <p className="mt-1 text-[0.93em] leading-snug tabular-nums text-muted-foreground">
      {items.filter(Boolean).map((item, i) => (
        <span key={i}>
          {i ? ' · ' : ''}
          <span className="whitespace-nowrap">{item}</span>
        </span>
      ))}
    </p>
  )
}

/** What a model can do, as icons next to its name (the words are in the tooltip and for screen readers). */
export function Capabilities({ of, t }: { of: string[]; t: T }) {
  return (
    <>
      {([['tools', Wrench], ['reasoning', Brain]] as const).map(([cap, Icon]) =>
        of.includes(cap) ? (
          <span key={cap} title={t(`desktop.models.cap.${cap}`)} className="text-muted-foreground">
            <Icon className="h-4 w-4" aria-hidden />
            <span className="sr-only">{t(`desktop.models.cap.${cap}`)}</span>
          </span>
        ) : null,
      )}
    </>
  )
}

/**
 * Dialog of the Models screens: the app's modal frame, drawn over the whole window.
 *
 * It is attached to `<body>` because the Settings screen is a size container, which would otherwise hold the
 * "fixed" overlay inside itself. While it is open the app behind it is inert, so the focus stays in the dialog.
 * Escape closes it; a click outside does not, because these dialogs hold things the user typed.
 */
export function Dialog({ onClose, ...shell }: Parameters<typeof ModalShell>[0]) {
  const wrapper = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => {
    const app = document.getElementById('root')
    const before = document.activeElement as HTMLElement | null
    if (app) app.inert = true
    wrapper.current?.focus()
    // A menu open inside the dialog handles Escape first and marks it as handled.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (app) app.inert = false
      before?.focus()
    }
  }, [])
  return createPortal(
    <div
      ref={wrapper}
      tabIndex={-1}
      className="settings-scope text-foreground outline-none"
      onClickCapture={(e) => {
        if ((e.target as HTMLElement).getAttribute('role') === 'presentation') e.stopPropagation()
      }}
    >
      <ModalShell {...shell} onClose={onClose} />
    </div>,
    document.body,
  )
}

/** Asks before something that cannot be undone. */
export function Confirm({ icon, title, body, confirm, cancel, danger, onConfirm, onClose }: {
  icon: ReactNode
  title: string
  body: string
  confirm: string
  cancel: string
  danger?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Dialog
      icon={icon}
      title={title}
      closeLabel={cancel}
      danger={danger}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>{cancel}</Btn>
          <Btn variant="primary" className={danger ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : undefined} onClick={onConfirm}>{confirm}</Btn>
        </>
      }
    >
      <p className="text-sm leading-relaxed">{body}</p>
    </Dialog>
  )
}
