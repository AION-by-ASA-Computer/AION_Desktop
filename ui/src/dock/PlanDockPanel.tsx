/**
 * PlanDockPanel — the "Piano" tab of the right dock (Plan Mode, desktop-specific).
 *
 * Role: shows the plan of the `aion-plan` pi extension and lets the user act on it. NOT a port of the
 * vendor `TaskPlanManagerV4` (bound to the server orchestration endpoints that do not exist here).
 *  - `review`: editable steps (text, reorder, add, delete). "Salva modifiche" sends the edit to the
 *    extension (`onSave`); "Esegui piano" runs the plan with the CURRENT draft, saved or not
 *    (`onExecute`); "Continua a pianificare" closes the tab and leaves the chip on Piano
 *    (`onContinue`); "Scarta" drops the plan (`onDiscard`). If the agent publishes a new revision
 *    while the user has unsaved edits, a banner asks which version to keep (the draft is never
 *    overwritten silently).
 *  - `executing` / `done`: read-only checklist with a progress bar; `executing` offers "Interrompi"
 *    (reuses `onDiscard`: the escape hatch when the agent stops without finishing the plan); `done`
 *    offers a close button.
 * While a turn runs (`busy`) every control is disabled: pi has a single session and the extension
 * refuses plan commands during a run (`plan_busy`).
 * Pure presentation: ChatView owns the commands, `usePlanState` owns the snapshot.
 * Used by: `dock/DockShell.tsx`.
 */
import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Circle, Plus, Trash2 } from 'lucide-react'

import type { PlanExecutionState } from '@/domain/sse/types'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { randomUUID } from '@/lib/uuid'

/** Callbacks the panel drives (implemented by `ChatView`). */
export type PlanPanelActions = {
  /** Persist the edited steps in the extension; rejects with `plan_busy` while a turn runs. */
  onSave: (steps: { text: string; completed?: boolean }[]) => Promise<void>
  /** Run the plan with these step texts (the panel passes its current draft). */
  onExecute: (steps: { text: string }[]) => void
  /** Drop the plan; rejects with `plan_busy` while a turn runs. */
  onDiscard: () => Promise<void>
  /** Close the tab and keep planning in chat (chip stays on Piano). */
  onContinue: () => void
  /** Close the tab after a finished plan. */
  onClose: () => void
}

type Props = PlanPanelActions & {
  state: PlanExecutionState
  /** A turn is running: controls disabled. */
  busy: boolean
}

/** A draft step with a stable key (steps can be reordered while their text is edited). */
type DraftStep = { id: string; text: string }

const toDraft = (state: PlanExecutionState): DraftStep[] => state.steps.map((s) => ({ id: randomUUID(), text: s.text }))

/** Shared look of the small icon buttons of a step row. */
const ICON_BTN =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-40'

/**
 * Runs a plan command (`onSave`, `onDiscard`) with a busy flag and an inline error message
 * (`plan_busy` has its own text). Shared by the review editor and the executing view so both
 * report failures the same way.
 */
function useGuardedCommand() {
  const t = useT()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const guarded = async (fn: () => Promise<void>) => {
    setError(null)
    setPending(true)
    try {
      await fn()
    } catch (e) {
      setError(t(e instanceof Error && e.message === 'plan_busy' ? 'plan.panel.busy_error' : 'plan.panel.error'))
    } finally {
      setPending(false)
    }
  }
  return { guarded, pending, error }
}

/** Executing view: checklist plus the Interrompi button (disabled while a turn runs, as `planCommand` would refuse). */
function ExecutingView({ state, busy, onDiscard }: Pick<Props, 'state' | 'busy' | 'onDiscard'>) {
  const t = useT()
  const { guarded, pending, error } = useGuardedCommand()
  return (
    <div data-testid="plan-panel-progress">
      <Progress state={state} />
      <div className="flex flex-col gap-2 px-4 pb-4">
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <p className="text-xs text-muted-foreground">{t('plan.panel.stop_hint')}</p>
          <button
            type="button"
            disabled={busy || pending}
            onClick={() => void guarded(onDiscard)}
            className="ml-auto rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40"
          >
            {t('plan.panel.stop')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Read-only checklist + progress bar (executing and done states). */
function Progress({ state }: { state: PlanExecutionState }) {
  const t = useT()
  const done = state.steps.filter((s) => s.completed).length
  const total = state.steps.length
  const pct = total === 0 ? 0 : Math.round((done / total) * 100)
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{t(state.status === 'done' ? 'plan.panel.done_title' : 'plan.panel.executing_title')}</span>
          <span>{t('plan.panel.progress', { done, total })}</span>
        </div>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <ol className="flex flex-col gap-1.5">
        {state.steps.map((s) => (
          <li key={s.step} className="flex items-start gap-2 text-xs" data-completed={s.completed}>
            {s.completed ? (
              <Check size={14} className="mt-0.5 shrink-0 text-primary" aria-label={t('plan.panel.step_done')} />
            ) : (
              <Circle size={14} className="mt-0.5 shrink-0 text-muted-foreground/60" aria-hidden />
            )}
            <span className={cn(s.completed && 'text-muted-foreground line-through')}>{s.text}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** The editable draft of a plan in review. Mounted per review so its draft resets with the plan. */
function ReviewEditor({ state, busy, onSave, onExecute, onDiscard, onContinue }: Props) {
  const t = useT()
  const [draft, setDraft] = useState<DraftStep[]>(() => toDraft(state))
  // Revision the draft was last aligned with: a different incoming revision is "the agent changed the plan".
  const [seenRevision, setSeenRevision] = useState(state.revision)
  // Step texts of that revision: what "unsaved edits" are measured against (not the newest snapshot).
  const [base, setBase] = useState(() => state.steps.map((s) => s.text))
  const [conflict, setConflict] = useState(false)
  const { guarded, pending: saving, error } = useGuardedCommand()

  // Dirty = the draft differs from the aligned revision (derived, so a revert-by-hand clears it).
  const dirty = draft.length !== base.length || draft.some((d, i) => d.text !== base[i])

  // A new revision arrived. Adopt it silently when there is nothing to lose (or when it is the echo of
  // our own save); otherwise keep the draft and ask. Derived-state-in-render, not an effect.
  if (state.revision !== seenRevision) {
    setSeenRevision(state.revision)
    if (!dirty || saving) {
      setDraft(toDraft(state))
      setBase(state.steps.map((s) => s.text))
    } else setConflict(true)
  }

  const locked = busy || saving
  const nonEmpty = draft.map((d) => d.text.trim()).filter(Boolean)

  const edit = (id: string, text: string) => setDraft((d) => d.map((x) => (x.id === id ? { ...x, text } : x)))
  const move = (i: number, by: -1 | 1) =>
    setDraft((d) => {
      const j = i + by
      if (j < 0 || j >= d.length) return d
      const next = d.slice()
      ;[next[i], next[j]] = [next[j]!, next[i]!]
      return next
    })
  const remove = (id: string) => setDraft((d) => d.filter((x) => x.id !== id))
  const add = () => setDraft((d) => [...d, { id: randomUUID(), text: '' }])

  return (
    <div className="flex flex-col gap-3 p-4">
      <div>
        <h3 className="text-sm font-semibold">{t('plan.panel.review_title')}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{t('plan.panel.review_hint')}</p>
      </div>

      {conflict ? (
        <div role="alert" className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <span>{t('plan.panel.conflict', { rev: state.revision })}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConflict(false)}
              className="rounded-md border border-border bg-card px-2.5 py-1 font-medium hover:bg-muted/60"
            >
              {t('plan.panel.keep_mine')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(toDraft(state))
                setBase(state.steps.map((s) => s.text))
                setConflict(false)
              }}
              className="rounded-md border border-border bg-card px-2.5 py-1 font-medium hover:bg-muted/60"
            >
              {t('plan.panel.take_agent')}
            </button>
          </div>
        </div>
      ) : null}

      <ol className="flex flex-col gap-1.5">
        {draft.map((d, i) => (
          <li key={d.id} className="flex items-center gap-1.5">
            <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">{i + 1}.</span>
            <input
              value={d.text}
              disabled={locked}
              onChange={(e) => edit(d.id, e.target.value)}
              placeholder={t('plan.panel.step_placeholder')}
              aria-label={t('plan.panel.step_label', { n: i + 1 })}
              className="focus-ring min-w-0 flex-1 rounded-md border border-border/60 bg-background/60 px-2 py-1 text-xs disabled:opacity-60"
            />
            <button type="button" className={ICON_BTN} disabled={locked || i === 0} onClick={() => move(i, -1)} aria-label={t('plan.panel.move_up')}>
              <ArrowUp size={13} />
            </button>
            <button type="button" className={ICON_BTN} disabled={locked || i === draft.length - 1} onClick={() => move(i, 1)} aria-label={t('plan.panel.move_down')}>
              <ArrowDown size={13} />
            </button>
            <button type="button" className={ICON_BTN} disabled={locked} onClick={() => remove(d.id)} aria-label={t('plan.panel.delete_step')}>
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ol>

      <button
        type="button"
        disabled={locked}
        onClick={add}
        className="flex w-fit items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
      >
        <Plus size={13} />
        {t('plan.panel.add_step')}
      </button>

      {busy ? <p className="text-xs text-muted-foreground">{t('plan.panel.busy_hint')}</p> : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <button
          type="button"
          disabled={locked || nonEmpty.length === 0}
          onClick={() => onExecute(nonEmpty.map((text) => ({ text })))}
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40"
        >
          {t('plan.panel.execute')}
        </button>
        <button
          type="button"
          disabled={locked || !dirty}
          onClick={() => void guarded(() => onSave(nonEmpty.map((text) => ({ text }))))}
          className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-40"
        >
          {t('plan.panel.save')}
        </button>
        <button
          type="button"
          disabled={locked}
          onClick={onContinue}
          className="rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          {t('plan.panel.continue')}
        </button>
        <button
          type="button"
          disabled={locked}
          onClick={() => void guarded(onDiscard)}
          className="ml-auto rounded-md px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40"
        >
          {t('plan.panel.discard')}
        </button>
      </div>
    </div>
  )
}

/** The Plan tab body: picks the view for the plan's status. */
export function PlanDockPanel(props: Props) {
  const t = useT()
  const { state, onClose } = props
  if (state.status === 'review') return <ReviewEditor {...props} />
  if (state.status === 'executing') return <ExecutingView state={state} busy={props.busy} onDiscard={props.onDiscard} />
  return (
    <div data-testid="plan-panel-progress">
      <Progress state={state} />
      {state.status === 'done' ? (
        <div className="flex items-center gap-2 px-4 pb-4">
          <p className="text-xs text-muted-foreground">{t('plan.panel.done_summary')}</p>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted/60"
          >
            {t('plan.panel.close')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
