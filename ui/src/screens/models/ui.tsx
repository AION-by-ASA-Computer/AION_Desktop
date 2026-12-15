/**
 * Small presentational primitives shared by the Models screens: badge, meter, button, chip.
 *
 * Role: keeps the look of the Models section consistent (one badge style, one meter, one
 * button set) without pulling in a component library. Colours come from chat-ui's design
 * tokens (`success`, `warning`, `destructive`, `primary`, `muted`), so light/dark follow the app.
 * Used by: every file under screens/models.
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { ENGINE_NAME, type Engine } from '../../backend/models/api'

export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info'

const TONES: Record<Tone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  good: 'bg-success/15 text-success',
  warn: 'bg-warning/15 text-warning',
  bad: 'bg-destructive/15 text-destructive',
  // Neutral emphasis: the brand colour is red, which would read as an error on a badge.
  info: 'bg-foreground/10 text-foreground',
}

/** Small rounded label. */
export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4', TONES[tone], className)}>{children}</span>
}

/** Coloured dot for status lines. */
export function Dot({ tone }: { tone: Tone }) {
  const color = { neutral: 'bg-muted-foreground/50', good: 'bg-success', warn: 'bg-warning', bad: 'bg-destructive', info: 'bg-foreground/60' }[tone]
  return <span aria-hidden className={cn('inline-block h-2 w-2 shrink-0 rounded-full', color)} />
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' }

/** Button with the app's focus ring. */
export function Btn({ variant = 'secondary', size = 'md', className, ...rest }: BtnProps) {
  const v = {
    primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
    secondary: 'border border-border bg-card hover:bg-muted',
    ghost: 'hover:bg-muted text-muted-foreground hover:text-foreground',
    danger: 'text-destructive hover:bg-destructive/10',
  }[variant]
  const s = size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3.5 text-sm'
  return <button type="button" {...rest} className={cn('focus-ring inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:pointer-events-none disabled:opacity-45', v, s, className)} />
}

/** One horizontal bar split into segments (fractions of the total, in order). */
export function Meter({ segments, label, value }: { segments: Array<{ fraction: number; className: string; title?: string }>; label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-muted">
        {segments.map((s, i) => (
          <div key={i} title={s.title} className={cn('h-full transition-[width] duration-500', s.className)} style={{ width: `${Math.max(0, Math.min(1, s.fraction)) * 100}%` }} />
        ))}
      </div>
    </div>
  )
}

/** Section title used inside cards and the side rail. */
export function Eyebrow({ children }: { children: ReactNode }) {
  return <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{children}</h3>
}

/** Small label saying which engine runs a model; tells the user why a model needs a given app. */
export function EngineBadge({ engine, className }: { engine: Engine; className?: string }) {
  return <Badge tone="neutral" className={cn('font-mono', className)}>{ENGINE_NAME[engine]}</Badge>
}
