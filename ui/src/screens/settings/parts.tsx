/**
 * Building blocks shared by the sections of the Settings screen: the group, its rows and the segmented choice.
 * Styles in `settings.css` (`st-panel`).
 */
import { useId, type ReactNode } from 'react'

import { Switch } from '@/components/ui/Switch'
import { cn } from '@/lib/cn'

/**
 * Rows about the same thing, on one surface.
 *
 * @param title heading above the surface
 * @param intro what the group is about, under the heading
 * @param action button next to the heading, for what concerns the whole group
 */
export function SettingsGroup({ title, intro, action, children }: { title?: string; intro?: string; action?: ReactNode; children: ReactNode }) {
  const titleId = useId()
  return (
    <section aria-labelledby={title ? titleId : undefined} className="mt-9">
      {title ? (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-56 flex-1">
            <h2 id={titleId} className="text-base font-semibold tracking-tight">
              {title}
            </h2>
            {intro ? <p className="mt-1 max-w-[70ch] text-[0.93em] leading-snug text-muted-foreground">{intro}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      <div className="st-panel">{children}</div>
    </section>
  )
}

/** One setting (or one fact): what it is on the left, its control on the right (below, when there is no room). */
export function SettingsRow({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 px-6 py-5">
      <div className="min-w-52 flex-1">
        <p className="text-sm font-medium">{title}</p>
        {hint ? <p className="mt-1 text-[0.93em] leading-snug text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}

/**
 * A row that is on or off; a click anywhere on its text changes it too.
 *
 * @param onPoint called when the row gets the pointer or the focus (the notifications show an example of it)
 */
export function SwitchRow({ title, hint, checked, onChange, onPoint }: {
  title: string
  hint: string
  checked: boolean
  onChange: (checked: boolean) => void
  onPoint?: () => void
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-8 px-6 py-5" onPointerEnter={onPoint} onFocus={onPoint}>
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer select-none">
        <span className="block text-sm font-medium">{title}</span>
        <span className="mt-1 block max-w-[58ch] text-[0.93em] leading-snug text-muted-foreground">{hint}</span>
      </label>
      <Switch id={id} checked={checked} onChange={onChange} />
    </div>
  )
}

export interface Choice<T extends string> {
  value: T
  label: string
  /** Font the label is written in (`data-ui-font`, see `desktop.css`), for the choice of the font. */
  font?: string
}

/**
 * One choice among a few short ones, side by side. Native radio buttons underneath, so arrow keys and screen
 * readers work without extra code.
 *
 * @param label accessible name of the group (the visible one is the title of the row)
 */
export function SegmentedChoice<T extends string>({ label, value, onChange, choices }: {
  label: string
  value: T
  onChange: (value: T) => void
  choices: readonly Choice<T>[]
}) {
  const name = useId()
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-[14px] bg-foreground/[0.07] p-1">
      {choices.map((choice) => (
        <label
          key={choice.value}
          data-ui-font={choice.font}
          className={cn(
            'inline-flex min-h-10 cursor-pointer items-center whitespace-nowrap rounded-[10px] px-4 text-sm font-medium leading-none transition-colors',
            'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
            choice.font && 'ui-font-sample',
            choice.value === value
              ? 'bg-background text-foreground shadow-sm dark:bg-foreground/15'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={choice.value === value}
            onChange={() => onChange(choice.value)}
            className="sr-only"
          />
          {choice.label}
        </label>
      ))}
    </div>
  )
}
