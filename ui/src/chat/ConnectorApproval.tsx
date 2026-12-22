/**
 * Approval card of a connected service, above the chat composer.
 *
 * Role: Gmail's server stops sensitive actions (sending outside the company, trash, protected mail…) and lets the
 * user choose among options it writes itself. The shell holds the agent's call open and publishes the request
 * (`src-tauri/src/connectors/approval.rs`); this card shows it and sends the choice back, which Google then
 * enforces. Google's rules for the card: show its message and question as they are, never rename the options, one
 * click per choice, the lasting permissions behind a menu next to "allow once".
 * The message can quote an email, so it is rendered by `SkillMarkdown`, which never follows links nor loads images.
 * Rendered by `ChatView.tsx`; there is one card for the whole app, so it shows in whichever chat is open.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ChevronDown, ShieldQuestion } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { SkillMarkdown } from '@/screens/plugins/SkillMarkdown'
import { splitChoices, type ApprovalChoice } from './connector-approval'

/** As in approval.rs (`EVENT`). */
export const APPROVAL_EVENT = 'connector://approval'

/** `Card` of approval.rs. */
export interface ApprovalCard {
  id: number
  /** Service that asks ("Gmail"). */
  service: string
  tool: string
  /** The question, in the user's language. */
  title: string
  /** Preview of the action, Markdown. */
  message: string
  choices: ApprovalChoice[]
}

/**
 * The waiting card, or null. The first value comes from a command (a chat opened while the agent waits must show
 * it); changes arrive as events.
 */
function useApproval(): ApprovalCard | null {
  const [card, setCard] = useState<ApprovalCard | null>(null)
  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    void invoke<ApprovalCard | null>('connector_approval_get').then(
      (value) => {
        if (!disposed) setCard(value)
      },
      () => {},
    )
    const unlisten = listen<ApprovalCard | null>(APPROVAL_EVENT, ({ payload }) => {
      if (!disposed) setCard(payload)
    })
    return () => {
      disposed = true
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])
  return card
}

const button = 'focus-ring cursor-pointer rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors'

/** The card itself, without the shell; `onAnswer(null)` closes it without a choice. */
export function ApprovalCardView({ card, onAnswer }: { card: ApprovalCard; onAnswer: (value: string | null) => void }) {
  const t = useT()
  const [more, setMore] = useState(false)
  const { deny, once, lasting } = splitChoices(card.choices)
  return (
    <div
      role="alertdialog"
      aria-label={card.title || t('desktop.approval.title', { service: card.service })}
      className="mb-2 w-full animate-in rounded-xl border border-primary/40 bg-card px-4 py-3.5 text-sm duration-200 fade-in-0 motion-reduce:animate-none"
    >
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <ShieldQuestion size={16} className="shrink-0 text-primary" aria-hidden />
        {card.service}
        <code className="font-mono">{card.tool}</code>
      </p>
      {card.message ? (
        // Bounded: a long email must not push the buttons off the screen.
        <div className="mt-2.5 max-h-[34vh] overflow-y-auto [&>div]:text-[13.5px] [&>div]:leading-relaxed [&_p]:my-2">
          <SkillMarkdown text={card.message} anchorPrefix="approval" />
        </div>
      ) : null}
      <p className="mt-2.5 font-medium">{card.title || t('desktop.approval.title', { service: card.service })}</p>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {lasting.length > 0 ? (
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={cn(button, 'mr-auto inline-flex items-center gap-1 text-muted-foreground hover:bg-muted/60 hover:text-foreground')}>
            {t('desktop.approval.more')}
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', more && 'rotate-180')} aria-hidden />
          </button>
        ) : null}
        {/* Without a "deny" option closing the card is the refusal. */}
        <button type="button" onClick={() => onAnswer(deny?.value ?? null)} className={cn(button, 'border border-border hover:bg-muted/60')}>
          {deny?.label ?? t('desktop.approval.deny')}
        </button>
        {once ? (
          <button type="button" onClick={() => onAnswer(once.value)} className={cn(button, 'bg-primary text-primary-foreground hover:bg-primary/90')}>
            {once.label}
          </button>
        ) : null}
      </div>
      {more ? (
        <div className="mt-2.5 flex flex-col items-start gap-1 border-t border-border pt-2.5">
          {lasting.map((c) => (
            <button key={c.value} type="button" onClick={() => onAnswer(c.value)} className={cn(button, 'text-left hover:bg-muted/60')}>
              {c.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** The card while a service waits for the user, or nothing. */
export function ConnectorApproval() {
  const card = useApproval()
  if (!card) return null
  // Keyed by id: a second request must not inherit the open menu of the first.
  return <ApprovalCardView key={card.id} card={card} onAnswer={(value) => void invoke('connector_approval_answer', { id: card.id, value }).catch(() => {})} />
}
