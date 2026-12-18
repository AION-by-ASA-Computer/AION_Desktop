/**
 * Custom checkbox with an optional inline label (replaces the browser's native `<input type="checkbox">`,
 * whose look cannot be themed and clashes with the rest of the app).
 *
 * Role: a rounded box that fills with the primary colour and shows a check mark when on. It is a
 * `button role="checkbox"` so keyboard (Space) and screen-reader semantics come for free, and the
 * label is part of the click target. Used by: the remote connection dialog.
 */
import { useId, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/cn'

/**
 * @param checked current state
 * @param onChange called with the new state when the user toggles it
 * @param label text shown next to the box (also its accessible name)
 * @param size 'sm' for dense forms (12px text), 'md' for standalone options
 */
export function Checkbox({ checked, onChange, label, disabled, size = 'sm', className }: {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  disabled?: boolean
  size?: 'sm' | 'md'
  className?: string
}) {
  const labelId = useId()
  return (
    <div className={cn('flex items-center gap-2.5', size === 'sm' ? 'text-xs' : 'text-sm', disabled && 'opacity-60', className)}>
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-labelledby={label ? labelId : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'focus-ring flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition disabled:cursor-not-allowed',
          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:border-foreground/40',
        )}
      >
        {checked ? <Check className="h-3 w-3" strokeWidth={3} aria-hidden /> : null}
      </button>
      {label ? (
        // Clicking the text toggles the box too, like a native label.
        <span id={labelId} onClick={() => !disabled && onChange(!checked)} className={cn('select-none', !disabled && 'cursor-pointer')}>
          {label}
        </span>
      ) : null}
    </div>
  )
}
