/**
 * Frame around the browser screen that says who drives: red for the agent, amber for the user.
 *
 * A thin still line with a soft light inside it. For the agent the light slowly grows and fades, because the page can
 * stay still for many seconds while the model thinks and the user has to tell "working" from "stuck". Nothing travels
 * along the border on purpose: movement at the edge of the eye takes the attention away from the page. Only the
 * opacity changes (`.browser-breath` in `styles/desktop.css`), which costs nothing even on a slow computer; with
 * reduced motion it stays still. It never takes the pointer: the user can click the page at any time.
 * Rendered by `BrowserPanel.tsx`.
 */
import { cn } from '@/lib/cn'

export function DriveFrame({ by }: { by: 'agent' | 'user' }) {
  const agent = by === 'agent'
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 animate-in rounded-b-[inherit] duration-500 fade-in-0 motion-reduce:animate-none">
      <div
        className={cn(
          'absolute inset-0 rounded-b-[inherit]',
          agent ? 'browser-breath shadow-[inset_0_0_32px_hsl(var(--primary)/0.28)]' : 'shadow-[inset_0_0_32px_hsl(var(--warning)/0.2)]',
        )}
      />
      <div className={cn('absolute inset-0 rounded-b-[inherit] border-[1.5px]', agent ? 'border-primary/80' : 'border-warning/80')} />
    </div>
  )
}
