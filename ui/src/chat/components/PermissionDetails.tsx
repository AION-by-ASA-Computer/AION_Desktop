/**
 * Body of an approval card raised by the app's own permissions: the whole command, the real path, the Python
 * packages to install (one per line), the document `apply_file` would replace (with the generated file and the
 * agent's summary) or the arguments of an unknown tool, with the warnings the shell attached.
 *
 * Role: what is approved must be what is read, so nothing is shortened (long texts scroll) and invisible
 * characters are spelled out. A command the agent described in plain words is the one thing folded away: the
 * card's title shows the description, and the command is one click below it. The description is only the
 * agent's word, so the command starts unfolded when there is a reason to look at it.
 * While the card waits for an answer, a command can also be explained by the model (`CommandExplanation`).
 * Used by: `ElicitationCard`.
 */
import { useId, useState } from 'react'
import { AlertTriangle, ChevronRight } from 'lucide-react'

import { CommandExplanation } from '@/chat/components/CommandExplanation'
import { visibleText } from '@/chat/lib/visible-text'
import type { PermissionRequest } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** From these sizes on the text does not fit its box: say it scrolls, as macOS hides the scroll bars. */
const LONG_LINES = 9
const LONG_CHARS = 700

/**
 * @param expanded show a described command unfolded in any case (the "full" view of an answered card)
 * @param explainIn the chat of a card still waiting for an answer: offers "Spiegami meglio" for a command
 */
export function PermissionDetails({
  request,
  expanded = false,
  explainIn,
}: {
  request: PermissionRequest
  expanded?: boolean
  explainIn?: string
}) {
  const t = useT()
  const commandId = useId()
  const raw =
    request.kind === 'command'
      ? request.command
      : request.kind === 'path' || request.kind === 'locked'
        ? request.path
        : request.kind === 'apply'
          ? `${request.path ?? ''}\n${t('desktop.permissions.card.from', { source: request.source ?? '' })}`
        : request.kind === 'packages'
          ? (request.packages ?? []).join('\n')
          : JSON.stringify(request.input ?? {}, null, 2)
  const text = visibleText(raw ?? '')
  const long = text.length > LONG_CHARS || text.split('\n').length > LONG_LINES
  // A tool without arguments has nothing to show.
  const empty = text === '' || text === '{}'
  const folds = request.kind === 'command' && Boolean(request.description)
  // Reasons to look: a warning of the app, or characters that would have been invisible.
  const [unfolded, setUnfolded] = useState(expanded || request.warnings.length > 0 || text !== raw)
  const body = empty ? null : (
    <pre
      tabIndex={0}
      aria-label={t('desktop.permissions.card.content')}
      className="focus-ring custom-scrollbar max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-background/70 px-3 py-2 font-mono text-[0.92em] leading-relaxed text-foreground ring-1 ring-border/50 [overflow-wrap:anywhere]"
    >
      {text}
    </pre>
  )
  const scrollHint = long ? <p className="text-[0.92em] text-muted-foreground">{t('desktop.permissions.card.long')}</p> : null
  const commandToggle = folds ? (
    <button
      type="button"
      aria-expanded={unfolded}
      aria-controls={commandId}
      onClick={() => setUnfolded(!unfolded)}
      className="focus-ring inline-flex cursor-pointer items-center gap-1 rounded text-[0.92em] text-muted-foreground transition-colors hover:text-foreground"
    >
      <ChevronRight className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', unfolded && 'rotate-90')} aria-hidden />
      {t(unfolded ? 'desktop.permissions.card.hideCommand' : 'desktop.permissions.card.showCommand')}
    </button>
  ) : null
  return (
    <div className="mx-3 mt-2.5 space-y-2">
      {request.kind === 'apply' && request.summary ? (
        <p className="leading-snug text-foreground [overflow-wrap:anywhere]">{visibleText(request.summary)}</p>
      ) : null}
      {request.kind === 'locked' ? <p className="leading-snug text-foreground">{t('desktop.permissions.card.lockedHint')}</p> : null}
      {folds ? null : body}
      {folds ? null : scrollHint}
      {request.warnings.map((warning) => (
        <p key={warning} className="flex items-start gap-1.5 leading-snug text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{t(`desktop.permissions.warnings.${warning}`)}</span>
        </p>
      ))}
      {request.kind === 'command' && explainIn ? (
        <CommandExplanation
          conversationId={explainIn}
          command={request.command ?? ''}
          description={request.description}
          leading={commandToggle}
        />
      ) : (
        commandToggle
      )}
      {folds ? (
        <div id={commandId} hidden={!unfolded} className="space-y-2">
          {body}
          {scrollHint}
        </div>
      ) : null}
    </div>
  )
}
