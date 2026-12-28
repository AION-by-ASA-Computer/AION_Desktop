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
 * When the agent left questions (`state.questions`), answering them (`onAnswer`, opens the dialog) takes the
 * place of "Esegui piano": a plan with open questions cannot be approved.
 * While a turn runs (`busy`) every control is disabled: pi has a single session and the extension
 * refuses plan commands during a run (`plan_busy`).
 * Look ("Percorso"): the plan is a vertical rail, steps are stations joined by a line that fills as steps
 * complete; the step being executed (the first uncompleted one: the extension has no explicit "current"
 * flag) gets a pulsing node and a raised card. Actions live in a sticky footer so they never scroll away.
 * Pure presentation: ChatView owns the commands, `usePlanState` owns the snapshot.
 * Used by: `dock/DockShell.tsx`.
 */
import { useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check, GripVertical, Plus, Square, Trash2 } from 'lucide-react'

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
  /** Open the dialog with the agent's questions (they must be answered before running the plan). */
  onAnswer: () => void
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
  'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40'

/** Secondary footer actions (text buttons). */
const TEXT_BTN =
  'rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40'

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

/** Visual state of a station on the rail. */
type StationKind = 'todo' | 'active' | 'done'

/**
 * One station of the rail: a numbered node, the connector down to the next station (filled green once
 * this step is done) and the step card. `children` is the card content (an input in review, text otherwise).
 */
function Station({
  kind,
  n,
  last,
  completed,
  children,
}: {
  kind: StationKind
  n: number
  last: boolean
  completed?: boolean
  children: ReactNode
}) {
  const t = useT()
  return (
    <li
      data-completed={completed}
      aria-current={kind === 'active' ? 'step' : undefined}
      className={cn('relative grid grid-cols-[1.75rem_1fr] gap-3', !last && 'pb-3')}
    >
      {/* Connector: starts under the node, grey until the step is done. */}
      {!last ? (
        <span
          aria-hidden
          className={cn('absolute left-[13px] top-7 bottom-0 w-0.5 rounded-full', kind === 'done' ? 'bg-success' : 'bg-border')}
        />
      ) : null}
      <span
        className={cn(
          'relative z-10 flex size-7 items-center justify-center rounded-full border-2 border-card text-xs font-semibold tabular-nums',
          kind === 'done' && 'bg-success text-card',
          kind === 'active' && 'plan-node-active bg-plan text-plan-foreground',
          kind === 'todo' && 'bg-muted text-muted-foreground',
        )}
      >
        {kind === 'done' ? <Check size={14} strokeWidth={2.5} aria-label={t('plan.panel.step_done')} /> : n}
      </span>
      {children}
    </li>
  )
}

/** Panel header: title + hint on the left, the big step counter on the right. */
function Header({ title, hint, value, caption }: { title: string; hint: string; value: string; caption: string }) {
  return (
    <div className="flex items-start gap-3 px-5 pb-2 pt-5">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="ml-auto shrink-0 text-right text-xs text-muted-foreground">
        <b className="block text-2xl font-semibold leading-none tracking-tight text-foreground tabular-nums">{value}</b>
        {caption}
      </div>
    </div>
  )
}

/** Sticky footer holding the panel actions (they stay reachable however long the plan is). */
function Footer({ children }: { children: ReactNode }) {
  return <div className="sticky bottom-0 mt-auto flex flex-col gap-2 border-t border-border bg-card px-4 py-3">{children}</div>
}

/** Read-only rail (executing and done states) with the progress bar and the live step. */
function ProgressRail({ state }: { state: PlanExecutionState }) {
  const t = useT()
  const done = state.steps.filter((s) => s.completed).length
  const total = state.steps.length
  const pct = total === 0 ? 0 : Math.round((done / total) * 100)
  // The step being executed: the first uncompleted one while the plan runs.
  const activeIdx = state.status === 'executing' ? state.steps.findIndex((s) => !s.completed) : -1
  return (
    <>
      <Header
        title={t(state.status === 'done' ? 'plan.panel.done_title' : 'plan.panel.executing_title')}
        hint={t('plan.panel.progress', { done, total })}
        value={`${done}/${total}`}
        caption={t('plan.panel.steps_label')}
      />
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="mx-5 mt-2 h-1 overflow-hidden rounded-full bg-muted"
      >
        {/* Orange while running, fully green once the plan is done. */}
        <div className={cn('h-full rounded-full transition-all duration-500', state.status === 'done' ? 'bg-success' : 'bg-plan')} style={{ width: `${pct}%` }} />
      </div>
      <ol className="px-5 pb-5 pt-4">
        {state.steps.map((s, i) => {
          const kind: StationKind = s.completed ? 'done' : i === activeIdx ? 'active' : 'todo'
          return (
            <Station key={s.step} kind={kind} n={i + 1} last={i === total - 1} completed={s.completed}>
              <div
                className={cn(
                  'min-w-0 rounded-xl border px-3 py-2 text-[13px]',
                  kind === 'active' && 'border-plan/50 bg-background shadow-[0_6px_18px_-8px_hsl(var(--plan)/0.45)]',
                  kind === 'todo' && 'border-border',
                  kind === 'done' && 'border-transparent py-1.5 text-muted-foreground',
                )}
              >
                {kind === 'active' ? (
                  <div className="mb-0.5 flex items-center gap-1.5 text-[11px] font-semibold text-plan">
                    <span className="size-1.5 rounded-full bg-plan" aria-hidden />
                    {t('plan.panel.in_progress')}
                  </div>
                ) : null}
                {s.text}
              </div>
            </Station>
          )
        })}
      </ol>
    </>
  )
}

/** Executing view: rail plus the Interrompi button (disabled while a turn runs, as `planCommand` would refuse). */
function ExecutingView({ state, busy, onDiscard }: Pick<Props, 'state' | 'busy' | 'onDiscard'>) {
  const t = useT()
  const { guarded, pending, error } = useGuardedCommand()
  return (
    <div data-testid="plan-panel-progress" className="flex min-h-full flex-col">
      <ProgressRail state={state} />
      <Footer>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex items-center gap-3">
          <p className="text-xs text-muted-foreground">{t('plan.panel.stop_hint')}</p>
          <button
            type="button"
            disabled={busy || pending}
            onClick={() => void guarded(onDiscard)}
            className="ml-auto flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40"
          >
            <Square size={11} fill="currentColor" aria-hidden />
            {t('plan.panel.stop')}
          </button>
        </div>
      </Footer>
    </div>
  )
}

/** The editable draft of a plan in review. Mounted per review so its draft resets with the plan. */
function ReviewEditor({ state, busy, onSave, onExecute, onAnswer, onDiscard, onContinue }: Props) {
  const t = useT()
  const openQuestions = state.questions?.length ?? 0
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
  // Drag-to-reorder with POINTER events on the grip (not HTML5 drag-and-drop: the Tauri webview captures
  // native drag events for file drops, so `draggable` rows would silently never fire). `dragFrom` is the
  // row being moved, `dragOver` the row under the pointer (drop indicator); both index into `draft`.
  const listRef = useRef<HTMLOListElement>(null)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  const reorder = (from: number, to: number) =>
    setDraft((d) => {
      if (from === to || from < 0 || to < 0 || from >= d.length || to >= d.length) return d
      const next = d.slice()
      next.splice(to, 0, next.splice(from, 1)[0]!)
      return next
    })
  const endDrag = () => {
    setDragFrom(null)
    setDragOver(null)
  }
  /** Row index under a viewport Y (clamped to the first/last row when the pointer leaves the list). */
  const rowAt = (clientY: number) => {
    const rows = Array.from(listRef.current?.children ?? [])
    const hit = rows.findIndex((r) => {
      const b = r.getBoundingClientRect()
      return clientY >= b.top && clientY <= b.bottom
    })
    if (hit >= 0) return hit
    const first = rows[0]?.getBoundingClientRect()
    return first && clientY < first.top ? 0 : rows.length - 1
  }
  const remove = (id: string) => setDraft((d) => d.filter((x) => x.id !== id))
  const add = () => setDraft((d) => [...d, { id: randomUUID(), text: '' }])

  return (
    <div className="flex min-h-full flex-col">
      <Header
        title={t('plan.panel.review_title')}
        hint={t('plan.panel.review_hint')}
        value={String(draft.length)}
        caption={t('plan.panel.steps_label')}
      />

      {conflict ? (
        <div role="alert" className="mx-5 mt-2 flex flex-col gap-2 rounded-xl border border-warning/50 bg-warning/10 p-3 text-xs">
          <span>{t('plan.panel.conflict', { rev: state.revision })}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConflict(false)}
              className="rounded-lg border border-border bg-card px-2.5 py-1 font-medium hover:bg-muted"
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
              className="rounded-lg border border-border bg-card px-2.5 py-1 font-medium hover:bg-muted"
            >
              {t('plan.panel.take_agent')}
            </button>
          </div>
        </div>
      ) : null}

      <ol ref={listRef} className="px-5 pb-2 pt-4">
        {draft.map((d, i) => (
          <Station key={d.id} kind="todo" n={i + 1} last={i === draft.length - 1}>
            {/* Tools sit on the card's right edge and only show on hover/focus, so the text keeps the full width. */}
            <div
              className={cn(
                'group relative flex min-w-0 items-center gap-2 rounded-xl border border-border bg-background px-3 py-2 transition-colors focus-within:border-plan/50 hover:border-muted-foreground/50',
                dragFrom === i && 'opacity-40',
                dragOver === i && dragFrom !== null && dragFrom !== i && 'border-plan ring-2 ring-plan/30',
              )}
            >
              <span
                data-testid="plan-step-grip"
                aria-hidden
                onPointerDown={(e) => {
                  if (locked) return
                  e.preventDefault() // no text selection while dragging
                  e.currentTarget.setPointerCapture?.(e.pointerId)
                  setDragFrom(i)
                  setDragOver(i)
                }}
                onPointerMove={(e) => {
                  if (dragFrom !== null) setDragOver(rowAt(e.clientY))
                }}
                onPointerUp={(e) => {
                  if (dragFrom !== null) reorder(dragFrom, rowAt(e.clientY))
                  endDrag()
                }}
                onPointerCancel={endDrag}
                className={cn('shrink-0 touch-none text-muted-foreground/60', locked ? 'cursor-default' : 'cursor-grab hover:text-foreground active:cursor-grabbing')}
              >
                <GripVertical size={14} />
              </span>
              <input
                value={d.text}
                disabled={locked}
                onChange={(e) => edit(d.id, e.target.value)}
                placeholder={t('plan.panel.step_placeholder')}
                aria-label={t('plan.panel.step_label', { n: i + 1 })}
                className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground disabled:opacity-60"
              />
              <span className="absolute right-1.5 top-1/2 flex -translate-y-1/2 bg-gradient-to-r from-transparent to-background pl-5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                <button type="button" className={ICON_BTN} disabled={locked || i === 0} onClick={() => move(i, -1)} aria-label={t('plan.panel.move_up')}>
                  <ArrowUp size={13} />
                </button>
                <button type="button" className={ICON_BTN} disabled={locked || i === draft.length - 1} onClick={() => move(i, 1)} aria-label={t('plan.panel.move_down')}>
                  <ArrowDown size={13} />
                </button>
                <button type="button" className={ICON_BTN} disabled={locked} onClick={() => remove(d.id)} aria-label={t('plan.panel.delete_step')}>
                  <Trash2 size={13} />
                </button>
              </span>
            </div>
          </Station>
        ))}
      </ol>

      <div className="px-5 pb-4 pl-[3.75rem]">
        <button
          type="button"
          disabled={locked}
          onClick={add}
          className="flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <Plus size={13} />
          {t('plan.panel.add_step')}
        </button>
      </div>

      <Footer>
        {busy ? <p className="text-xs text-muted-foreground">{t('plan.panel.busy_hint')}</p> : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        {openQuestions > 0 && !busy ? <p className="text-xs text-muted-foreground">{t('desktop.questions.plan_blocked')}</p> : null}
        <button
          type="button"
          disabled={locked || (openQuestions === 0 && nonEmpty.length === 0)}
          onClick={() => (openQuestions > 0 ? onAnswer() : onExecute(nonEmpty.map((text) => ({ text }))))}
          className="w-full rounded-xl bg-plan px-4 py-2.5 text-[13px] font-semibold text-plan-foreground transition-colors hover:bg-plan/90 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-40"
        >
          {openQuestions > 0 ? t('desktop.questions.plan_answer', { count: openQuestions }) : t('plan.panel.execute')}
        </button>
        <div className="flex items-center gap-1">
          <button type="button" disabled={locked || !dirty} onClick={() => void guarded(() => onSave(nonEmpty.map((text) => ({ text }))))} className={TEXT_BTN}>
            {t('plan.panel.save')}
          </button>
          <button type="button" disabled={locked} onClick={onContinue} className={TEXT_BTN}>
            {t('plan.panel.continue')}
          </button>
          <button
            type="button"
            disabled={locked}
            onClick={() => void guarded(onDiscard)}
            className={cn(TEXT_BTN, 'ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive')}
          >
            {t('plan.panel.discard')}
          </button>
        </div>
      </Footer>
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
    <div data-testid="plan-panel-progress" className="flex min-h-full flex-col">
      <ProgressRail state={state} />
      {state.status === 'done' ? (
        <Footer>
          <div className="flex items-center gap-3">
            <p className="text-xs text-muted-foreground">{t('plan.panel.done_summary')}</p>
            <button
              type="button"
              onClick={onClose}
              className="ml-auto shrink-0 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted"
            >
              {t('plan.panel.close')}
            </button>
          </div>
        </Footer>
      ) : null}
    </div>
  )
}
