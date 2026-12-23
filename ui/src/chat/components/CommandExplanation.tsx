/**
 * "Spiegami meglio" on the permission card of a command: a small button and the bubble with a short
 * explanation written by the model.
 *
 * Role: tells a non-technical user more than the agent's one-line description: the steps, the files involved,
 * what can be undone. It opens inside the card, not over it, so the answers stay in view while reading.
 * Closing the bubble while the model writes stops it; a finished text is kept for the next opening.
 * Used by: `PermissionDetails`, only while the card waits for an answer.
 */
import { useId, useState, type ReactNode } from 'react'
import { Lightbulb } from 'lucide-react'

import { visibleText } from '@/chat/lib/visible-text'
import { useCommandExplanation } from '@/chat/useCommandExplanation'
import { useT } from '@/i18n/use-t'

type Props = {
  conversationId: string
  command: string
  /** The agent's description, so the explanation adds to it instead of repeating it. */
  description?: string
  /** What shares the button's row, before it (the "show the command" toggle). */
  leading?: ReactNode
}

export function CommandExplanation({ conversationId, command, description = '', leading }: Props) {
  const t = useT()
  const bubbleId = useId()
  const [open, setOpen] = useState(false)
  const { state, explain, stop } = useCommandExplanation(conversationId, command, description)

  const toggle = () => {
    if (open) stop()
    else if (state.phase !== 'done') void explain()
    setOpen(!open)
  }
  const text = state.phase === 'writing' || state.phase === 'done' ? visibleText(state.text) : ''

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {leading}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bubbleId}
          onClick={toggle}
          className="focus-ring inline-flex cursor-pointer items-center gap-1 rounded text-[0.92em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <Lightbulb className="size-3.5 shrink-0" aria-hidden />
          {t(open ? 'desktop.permissions.explain.hide' : 'desktop.permissions.explain.show')}
        </button>
      </div>
      {/* Always in the page, so screen readers announce what is written into it; busy until it is complete. */}
      <div id={bubbleId} role="status" aria-busy={state.phase === 'writing'}>
        {open ? (
          <div className="mt-2 rounded-xl border border-border/60 bg-background/70 px-3 py-2.5 leading-relaxed text-foreground">
            {state.phase === 'failed' ? (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {t(`desktop.permissions.explain.${state.key}`)}
                <button type="button" onClick={() => void explain()} className="focus-ring cursor-pointer rounded font-medium underline underline-offset-2">
                  {t('desktop.permissions.explain.retry')}
                </button>
              </p>
            ) : text ? (
              <p className="max-w-[65ch] whitespace-pre-line [overflow-wrap:anywhere]">{text}</p>
            ) : (
              <p className="text-muted-foreground motion-safe:animate-pulse">{t('desktop.permissions.explain.writing')}</p>
            )}
            {state.phase === 'done' ? (
              <p className="mt-1.5 text-[0.92em] text-muted-foreground">{t('desktop.permissions.explain.note')}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
