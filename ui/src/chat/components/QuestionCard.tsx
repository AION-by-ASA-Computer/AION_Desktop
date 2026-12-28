/**
 * QuestionCard: a question of the agent (`ask_user` tool) in the chat.
 *
 * Role: while pending, the agent is waiting inside its tool call: the card collects the answers and sends
 * them through the chat port, and the same turn goes on. Several questions share the card and are shown
 * one at a time; the answers are sent together after the last. "Skip" lets the agent decide by itself, as it
 * does when the time runs out (shown as a countdown; pi enforces it). Afterwards it becomes a record of
 * the user's answers, shown in every tools view because it is part of the conversation.
 * Rendered by `TurnTimeline` for elicitation segments that carry `questions`; approvals stay in
 * `ElicitationCard`.
 */
import { useEffect, useState } from 'react'
import { Check, Loader2, MessageCircleQuestion, MessageCircleReply } from 'lucide-react'

import { QuestionForm } from '@/chat/components/QuestionForm'
import { useQuestionSteps } from '@/chat/lib/use-question-steps'
import { useData } from '@/data/data-context'
import { isAnswered, type QuestionAnswer, type UserQuestion } from '@/domain/questions'
import type { ElicitationSegment } from '@/domain/sse/types'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

type Props = {
  seg: ElicitationSegment & { questions: UserQuestion[] }
  /** Missing in read-only renderings: the answers cannot be sent. */
  conversationId?: string
}

/** Time left before the agent goes on alone, as `m:ss`; ticks every second. */
function Countdown({ expiresAt }: { expiresAt: number }) {
  const t = useT()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.ceil(expiresAt - now / 1000))
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
  return <span className="tabular-nums">{t('desktop.questions.countdown', { time })}</span>
}

/** Questions with their answers (or why there are none), once the card is closed. The answers stand out, the questions are context. */
function QuestionRecord({ seg }: Pick<Props, 'seg'>) {
  const t = useT()
  const answered = seg.status === 'answered'
  const Icon = answered ? MessageCircleReply : MessageCircleQuestion
  const heading = answered ? 'desktop.questions.answers' : seg.status === 'declined' ? 'desktop.questions.skipped' : 'desktop.questions.expired'
  return (
    <div
      role="group"
      aria-label={t(heading)}
      className={cn('max-w-2xl rounded-xl border', answered ? 'border-primary/30 bg-card shadow-sm' : 'border-border bg-muted/30')}
    >
      <p className="flex items-center gap-2 px-4 pt-3 text-[0.857em] font-semibold text-foreground">
        <Icon className={cn('size-4 shrink-0', answered ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
        {t(heading)}
      </p>
      <dl className="divide-y divide-border px-4 pb-1">
        {seg.questions.map((q, i) => {
          const { selected = [], text = '' } = seg.answers?.[i] ?? {}
          return (
            <div key={i} className="py-2.5 [overflow-wrap:anywhere]">
              <dt className="whitespace-pre-wrap text-[0.857em] leading-snug text-muted-foreground">{q.question}</dt>
              {answered ? (
                <dd className="mt-1.5 flex flex-wrap items-center gap-1.5 leading-snug">
                  {selected.map((label) => (
                    <span key={label} className="inline-flex items-start gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1 font-semibold text-foreground">
                      <Check className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={2.5} aria-hidden />
                      {label}
                    </span>
                  ))}
                  {/* The user's own words: same weight as the options, on their own line. */}
                  {text.trim() ? (
                    <span className="w-full whitespace-pre-wrap rounded-lg bg-primary/10 px-2.5 py-1 font-semibold text-foreground">{text.trim()}</span>
                  ) : null}
                  {isAnswered(seg.answers?.[i]) ? null : <span className="italic text-muted-foreground">{t('desktop.questions.blank')}</span>}
                </dd>
              ) : null}
            </div>
          )
        })}
      </dl>
    </div>
  )
}

export function QuestionCard({ seg, conversationId }: Props) {
  const t = useT()
  const { chat } = useData()
  const steps = useQuestionSteps(seg.questions, false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(false)

  if (seg.status !== 'pending') return <QuestionRecord seg={seg} />

  const locked = sending || !conversationId

  /** Send the answers, or skip with `null`. On success the turn's "resolved" event closes the card. */
  async function reply(value: QuestionAnswer[] | null) {
    if (!conversationId || sending) return
    setSending(true)
    setError(false)
    try {
      await chat.answerElicitation(conversationId, seg.id, value ? { action: 'respond', answers: value } : { action: 'skip' })
    } catch {
      setError(true)
    } finally {
      setSending(false)
    }
  }

  /** Main button and Ctrl+Enter: next question, or send after the last. */
  const advance = () => {
    if (locked) return
    if (steps.canGoNext) steps.next()
    else if (steps.canSend) void reply(steps.answers)
  }

  return (
    <div
      role="group"
      aria-label={t('desktop.questions.heading')}
      className="max-w-2xl rounded-xl border border-primary/30 bg-card text-[0.857em] shadow-sm"
    >
      <div className="flex items-center gap-2 px-4 pt-3 text-muted-foreground">
        <MessageCircleQuestion className="size-4 shrink-0 text-primary" aria-hidden />
        <span>{t('desktop.questions.heading')}</span>
      </div>
      <div className="px-4 py-3">
        <QuestionForm
          questions={seg.questions}
          answers={steps.answers}
          step={steps.step}
          onChange={steps.setAnswers}
          disabled={locked}
          onSubmit={advance}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5">
        <span className="mr-auto text-[0.92em] text-muted-foreground">
          {error ? (
            <span role="alert" className="text-destructive">
              {t('desktop.questions.error')}
            </span>
          ) : seg.expiresAt ? (
            <Countdown expiresAt={seg.expiresAt} />
          ) : null}
        </span>
        <button
          type="button"
          disabled={locked}
          onClick={() => void reply(null)}
          title={t('desktop.questions.skip_hint')}
          className="focus-ring h-8 rounded-lg px-3 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
        >
          {t('desktop.questions.skip')}
        </button>
        {steps.isFirst ? null : (
          <button
            type="button"
            disabled={locked}
            onClick={steps.back}
            className="focus-ring h-8 rounded-lg border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
          >
            {t('desktop.questions.back')}
          </button>
        )}
        <button
          type="button"
          disabled={locked || !(steps.canGoNext || steps.canSend)}
          // The second click of a double click on "Next" must not land on "Send" and close the card.
          onClick={(e) => (steps.isLast && e.detail > 1 ? undefined : advance())}
          className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {sending ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : null}
          {t(steps.isLast ? 'desktop.questions.send' : 'desktop.questions.next')}
        </button>
      </div>
    </div>
  )
}
