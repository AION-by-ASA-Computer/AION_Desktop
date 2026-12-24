/**
 * QuestionForm: the fields to answer one of the agent's questions (options plus an always visible text box).
 *
 * Role: shared by the card in the chat (`QuestionCard`) and by the dialog of the questions asked with a
 * plan (`PlanQuestionsDialog`), so the two look and behave the same. Several questions are shown one at a
 * time, with the position on top. Controlled: the parent owns the answers and the step
 * (`useQuestionSteps`) and draws the back / next / send buttons. Native radio / checkbox inputs (visually
 * hidden) give keyboard and screen-reader behaviour for free.
 */
import { useEffect, useId, useRef } from 'react'
import { Check } from 'lucide-react'

import type { QuestionAnswer, UserQuestion } from '@/domain/questions'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

type Props = {
  questions: UserQuestion[]
  /** One answer per question, same order. */
  answers: QuestionAnswer[]
  /** Index of the question on screen. */
  step: number
  onChange: (answers: QuestionAnswer[]) => void
  disabled?: boolean
  /** Ctrl/Cmd+Enter in the text box, like pressing the parent's main button (next or send). */
  onSubmit: () => void
}

export function QuestionForm({ questions, answers, step, onChange, disabled, onSubmit }: Props) {
  const t = useT()
  const id = useId()
  const q = questions[step]!
  const answer = answers[step]!
  const patch = (change: Partial<QuestionAnswer>) => onChange(answers.map((a, j) => (j === step ? { ...a, ...change } : a)))

  /** Choosing again the chosen option clears it, so a click by mistake is not final (also for radios). */
  const toggle = (label: string) => {
    const { selected } = answer
    if (selected.includes(label)) patch({ selected: selected.filter((l) => l !== label) })
    else patch({ selected: q.multiSelect ? [...selected, label] : [label] })
  }

  // A new question takes the focus, so keyboard and screen-reader users start from it. Not on mount: a
  // card that appears in the chat must not steal the focus from the composer.
  const fieldRef = useRef<HTMLFieldSetElement>(null)
  const shownStep = useRef(step)
  useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    fieldRef.current?.focus({ preventScroll: true })
  }, [step])

  return (
    <div>
      {questions.length > 1 ? (
        <div className="mb-3 flex items-center gap-3">
          <span className="shrink-0 text-[0.92em] tabular-nums text-muted-foreground">
            {t('desktop.questions.progress', { current: step + 1, total: questions.length })}
          </span>
          <span aria-hidden className="flex flex-1 gap-1">
            {questions.map((_, i) => (
              <span key={i} className={cn('h-1 flex-1 rounded-full transition-colors', i <= step ? 'bg-primary' : 'bg-muted')} />
            ))}
          </span>
        </div>
      ) : null}
      <fieldset key={step} ref={fieldRef} tabIndex={-1} disabled={disabled} className="min-w-0 outline-none">
        <legend className="mb-2 whitespace-pre-wrap font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">{q.question}</legend>
        {q.multiSelect && q.options.length > 0 ? (
          <p className="-mt-1 mb-2 text-[0.92em] text-muted-foreground">{t('desktop.questions.multi_hint')}</p>
        ) : null}
        <div className="flex flex-col gap-1.5">
        {q.options.map((o) => {
          const checked = answer.selected.includes(o.label)
          return (
            <label
              key={o.label}
              className={cn(
                // `relative` holds the hidden input: without it the input is laid out outside the chat's
                // scroll area and gives the page a second scrollbar.
                'relative flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring',
                checked ? 'border-primary/60 bg-primary/5' : 'border-border bg-background hover:bg-muted/60',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <input
                type={q.multiSelect ? 'checkbox' : 'radio'}
                name={`${id}-${step}`}
                checked={checked}
                onChange={() => toggle(o.label)}
                // A checked radio fires no `change`: its click is what clears the choice.
                onClick={() => !q.multiSelect && checked && toggle(o.label)}
                className="sr-only"
              />
              <span
                aria-hidden
                className={cn(
                  'mt-0.5 flex size-4 shrink-0 items-center justify-center border',
                  q.multiSelect ? 'rounded-[5px]' : 'rounded-full',
                  checked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50',
                )}
              >
                {checked ? <Check className="size-3" strokeWidth={3} /> : null}
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="block font-medium leading-snug text-foreground">{o.label}</span>
                {o.description ? <span className="block leading-snug text-muted-foreground">{o.description}</span> : null}
              </span>
            </label>
          )
        })}
        <textarea
          rows={q.options.length > 0 ? 1 : 2}
          value={answer.text}
          onChange={(e) => patch({ text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              onSubmit()
            }
          }}
          aria-label={t('desktop.questions.text_label', { question: q.question })}
          placeholder={t(q.options.length > 0 ? 'desktop.questions.text_or' : 'desktop.questions.text_only')}
          className="focus-ring field-sizing-content max-h-40 min-h-9 w-full resize-none rounded-lg border border-border bg-background px-3 py-2 leading-snug text-foreground placeholder:text-muted-foreground disabled:opacity-60"
        />
        </div>
      </fieldset>
    </div>
  )
}
