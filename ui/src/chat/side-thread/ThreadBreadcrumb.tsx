/**
 * Origin of a side thread, shown above its messages when it is open as a full page (`/c/{id}`).
 *
 * Role: desktop copy of the breadcrumb inside the vendor `ChatWorkspace`: a link back to the parent
 * chat, which reopens this thread in the dock (`?thread=`), and the passage it was opened from.
 * Used by: `ChatView`.
 */
import { CornerUpLeft, MessageSquareQuote } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { Link } from '@/router'

type Props = {
  threadId: string
  parentId: string
  parentTitle: string | null | undefined
  quote: string | undefined
}

/** Link to the parent chat and source passage. */
export function ThreadBreadcrumb({ threadId, parentId, parentTitle, quote }: Props) {
  const t = useT()
  return (
    <nav
      aria-label={t('sideThread.breadcrumb.aria')}
      className="mb-6 flex flex-col gap-1.5 border-b border-border/60 pb-4"
    >
      <Link
        href={`/c/${parentId}?thread=${encodeURIComponent(threadId)}`}
        className="focus-ring inline-flex w-fit max-w-full items-center gap-1.5 rounded-md text-[13px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <CornerUpLeft className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">
          {t('sideThread.breadcrumb.from', { title: parentTitle || t('sideThread.breadcrumb.untitled') })}
        </span>
      </Link>
      {quote ? (
        <p className="flex items-start gap-2 text-[14px] leading-relaxed text-foreground/80">
          <MessageSquareQuote className="mt-1 size-3.5 shrink-0 text-primary/80" aria-hidden />
          <span className="line-clamp-3">{quote}</span>
        </p>
      ) : null}
    </nav>
  )
}
