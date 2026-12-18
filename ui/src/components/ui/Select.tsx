/**
 * Styled single-choice select (replaces the browser's native `<select>`, whose popup cannot be
 * themed and looks out of place in the app).
 *
 * Role: thin wrapper over Radix Select (keyboard navigation, type-ahead and screen-reader roles come
 * from Radix) dressed like the composer's dropdowns: card background, rounded border, check mark on
 * the chosen row. The popup is portaled above the dialogs (`z-[60]`, dialogs use `z-50`).
 * Used by: the remote connection dialog.
 */
import * as RadixSelect from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/cn'

/** One choice: `value` is what the caller stores, `label` what the user reads. */
export interface SelectOption {
  value: string
  label: string
}

/**
 * @param value the selected value, or '' for "nothing chosen" (the placeholder is shown)
 * @param onChange called with the new value when the user picks a row
 * @param mono render the labels in the monospace font (model ids)
 * @param ariaLabel accessible name when no visible label points at the trigger
 */
export function Select({ value, onChange, options, placeholder, disabled, mono, ariaLabel, className }: {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  disabled?: boolean
  mono?: boolean
  ariaLabel?: string
  className?: string
}) {
  return (
    // Radix rejects an empty-string value on items, so "nothing chosen" is the `undefined` value.
    <RadixSelect.Root value={value || undefined} onValueChange={onChange} disabled={disabled}>
      <RadixSelect.Trigger
        aria-label={ariaLabel}
        className={cn(
          'focus-ring inline-flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 text-left text-sm font-normal transition hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60 data-[placeholder]:text-muted-foreground',
          mono && 'font-mono',
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate"><RadixSelect.Value placeholder={placeholder} /></span>
        <RadixSelect.Icon><ChevronDown className="h-4 w-4 opacity-60" aria-hidden /></RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={6}
          className="z-[60] max-h-64 w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-border bg-card p-1 shadow-2xl"
        >
          <RadixSelect.Viewport className="max-h-60 overflow-y-auto custom-scrollbar">
            {options.map((o) => (
              <RadixSelect.Item
                key={o.value}
                value={o.value}
                className={cn(
                  'relative flex cursor-pointer select-none items-center rounded-lg py-2 pl-8 pr-3 text-sm outline-none data-[highlighted]:bg-muted data-[state=checked]:text-primary',
                  mono && 'font-mono',
                )}
              >
                <RadixSelect.ItemIndicator className="absolute left-2.5"><Check className="h-4 w-4" aria-hidden /></RadixSelect.ItemIndicator>
                <RadixSelect.ItemText>{o.label}</RadixSelect.ItemText>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  )
}
