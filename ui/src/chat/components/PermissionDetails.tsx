/**
 * Body of an approval card raised by the app's own permissions: the whole command, the real path, the Python
 * packages to install (one per line), the document `apply_file` would replace (with the generated file and the
 * agent's summary) or the arguments of an unknown tool, with the warnings the shell attached.
 *
 * Role: what is approved must be what is read, so nothing is shortened (long texts scroll) and invisible
 * characters are spelled out.
 * Used by: `ElicitationCard`.
 */
import { AlertTriangle } from 'lucide-react'

import { visibleText } from '@/chat/lib/visible-text'
import type { PermissionRequest } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'

/** From these sizes on the text does not fit its box: say it scrolls, as macOS hides the scroll bars. */
const LONG_LINES = 9
const LONG_CHARS = 700

export function PermissionDetails({ request }: { request: PermissionRequest }) {
  const t = useT()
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
  return (
    <div className="mx-3 mt-2.5 space-y-2">
      {request.kind === 'apply' && request.summary ? (
        <p className="leading-snug text-foreground [overflow-wrap:anywhere]">{visibleText(request.summary)}</p>
      ) : null}
      {request.kind === 'locked' ? <p className="leading-snug text-foreground">{t('desktop.permissions.card.lockedHint')}</p> : null}
      {empty ? null : (
        <pre
          tabIndex={0}
          aria-label={t('desktop.permissions.card.content')}
          className="focus-ring custom-scrollbar max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-background/70 px-3 py-2 font-mono text-[0.92em] leading-relaxed text-foreground ring-1 ring-border/50 [overflow-wrap:anywhere]"
        >
          {text}
        </pre>
      )}
      {long ? <p className="text-[0.92em] text-muted-foreground">{t('desktop.permissions.card.long')}</p> : null}
      {request.warnings.map((warning) => (
        <p key={warning} className="flex items-start gap-1.5 leading-snug text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{t(`desktop.permissions.warnings.${warning}`)}</span>
        </p>
      ))}
    </div>
  )
}
