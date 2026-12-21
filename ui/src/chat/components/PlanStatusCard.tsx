/**
 * PlanStatusCard — compact Plan Mode status shown above the composer ("Percorso" look).
 *
 * Role: keeps the plan visible in the conversation while the dock tab is closed. A proposed plan
 * (`review`) shows its size and a "Rivedi piano" button; a running plan (`executing`) shows one dot per
 * step (green = done, pulsing red = current) and the text of the current step. Both open the dock's
 * Piano tab through `onOpen`. Finished/cleared plans render nothing (the dock tab keeps the summary).
 * Pure presentation: the plan snapshot comes from `usePlanState`, owned by `ChatView`.
 * Used by: `chat/ChatView.tsx`.
 */
import { ListChecks } from 'lucide-react'

import type { PlanExecutionState } from '@/domain/sse/types'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

type Props = {
  plan: PlanExecutionState | null
  /** Opens the dock's Piano tab. */
  onOpen: () => void
}

export function PlanStatusCard({ plan, onOpen }: Props) {
  const t = useT()
  if (!plan || (plan.status !== 'review' && plan.status !== 'executing')) return null
  const total = plan.steps.length
  const activeIdx = plan.status === 'executing' ? plan.steps.findIndex((s) => !s.completed) : -1
  return (
    <div
      data-testid="plan-status-card"
      className="mb-2 flex w-full flex-col gap-1.5 rounded-2xl border border-border bg-card px-4 py-3"
    >
      <div className="flex items-center gap-3">
        {plan.status === 'executing' ? (
          <>
            {/* One dot per step: the same encoding as the rail in the dock. */}
            <span className="flex items-center gap-1.5" aria-hidden>
              {plan.steps.map((s, i) => (
                <i
                  key={s.step}
                  className={cn(
                    'size-2 rounded-full',
                    s.completed ? 'bg-success' : i === activeIdx ? 'plan-node-active bg-plan' : 'bg-muted-foreground/35',
                  )}
                />
              ))}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {t('plan.card.step', { n: Math.max(activeIdx, 0) + 1, total })}
            </span>
          </>
        ) : (
          <>
            <ListChecks size={15} className="shrink-0 text-plan" aria-hidden />
            <b className="text-[13px] font-semibold">{t('plan.card.proposed')}</b>
            <span className="text-xs text-muted-foreground">{t('plan.card.count', { total })}</span>
          </>
        )}
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            'ml-auto shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors',
            plan.status === 'review'
              ? 'bg-plan text-plan-foreground hover:bg-plan/90'
              : 'bg-secondary text-foreground hover:bg-muted',
          )}
        >
          {t(plan.status === 'review' ? 'plan.card.review' : 'plan.card.open')}
        </button>
      </div>
      {plan.status === 'executing' && activeIdx >= 0 ? (
        <p className="truncate text-[13px]">{plan.steps[activeIdx]!.text}</p>
      ) : null}
    </div>
  )
}
