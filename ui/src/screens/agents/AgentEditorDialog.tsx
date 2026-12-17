/**
 * Create / edit dialog of an agent: a live poster on the left, the steps on the right.
 *
 * Role: owns the draft (`AgentProfileInput`) and talks to the `profiles` port. Creating walks through four
 * steps (Inizio: pick an example, Aspetto, Comportamento, Capacità), editing shows the last three as free tabs.
 * The poster always shows the draft as the agent will look in the grid, so colour, name and description are
 * checked at a glance. The X, Esc and a click outside are the ways out (there is no Cancel button); with unsaved
 * changes they ask first, in the top bar where the X was ("Scarta le modifiche" / "Continua a modificare").
 * "Improve with AI" (Comportamento step) is driven from here, so it goes on while another step is shown; saving waits
 * for it and closing the dialog stops it.
 * Saving an existing agent keeps the dialog open (a "Saved" note appears); creating one closes it via `onSaved`.
 * Side effects: `profiles.create` / `profiles.update` on save, then `onSaved`; it loads the installed plugins
 * once (`plugins.list()`) to list the capabilities. The look (colour, symbol) is presentation only.
 * Used by: `AgentsPage`.
 */
import { ArrowLeft, Check, Pencil, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import type { AgentProfile, AgentProfileInput, PluginInfo } from '@/domain/entities'
import { useData } from '@/data/data-context'
import { useT } from '@/i18n/use-t'
import { applyExample, type AgentExample } from './agent-examples'
import { agentErrorText, canSave, formOf, isDirty, stepsFor, stepWithProblem, type EditorStep } from './agent-form'
import { colorStyle, lookOf, NEW_AGENT_LOOK, SymbolIcon } from './agent-look'
import { BehaviorStep, draftLook, LookStep, StartStep } from './EditorSteps'
import { SkillPicker } from './SkillPicker'
import { activeCapabilityTotal } from './skill-selection'
import { useModalDialog } from './useDialog'
import { useInstructionsWriter } from './useInstructionsWriter'
import './agents.css'

export function AgentEditorDialog({
  agent,
  startWith,
  onClose,
  onSaved,
}: {
  /** The agent to edit, or `null` to create one. */
  agent: AgentProfile | null
  /** When creating: an example to start from, skipping the Inizio step (the first-run buttons use it). */
  startWith?: AgentExample
  onClose: () => void
  /** Called after a successful save with the stored agent and whether it was just created. */
  onSaved: (saved: AgentProfile, created: boolean) => void
}) {
  const t = useT()
  const { profiles, plugins: pluginsPort } = useData()
  const creating = agent === null
  // The agent as last stored: starts as the one opened and follows each save, because saving an existing agent
  // keeps the dialog open (the draft is compared with this, not with the stale prop).
  const [stored, setStored] = useState<AgentProfile | null>(agent)
  /** True right after an edit was saved, until the next change: shows the "Saved" note in the footer. */
  const [justSaved, setJustSaved] = useState(false)
  const steps = stepsFor(creating)

  const [form, setForm] = useState<AgentProfileInput>(() => (startWith ? applyExample(startWith, [], t) : formOf(agent)))
  const [step, setStep] = useState<EditorStep>(startWith ? 'look' : steps[0])
  // Furthest step reached while creating: later steps stay disabled until the user gets there.
  const [reached, setReached] = useState(startWith ? 1 : 0)
  // True once the user changed something: the capability list arriving late must not overwrite their work.
  const touched = useRef(false)
  const [nameError, setNameError] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  /** The "unsaved changes" question is shown in place of the steps and the X. */
  const [confirmingClose, setConfirmingClose] = useState(false)
  /** What had the focus when the question appeared. */
  const focusBefore = useRef<HTMLElement | null>(null)
  const [installed, setInstalled] = useState<PluginInfo[]>([])
  const nameRef = useRef<HTMLInputElement | null>(null)
  const instructionsRef = useRef<HTMLTextAreaElement | null>(null)

  // The capability list does not change while the dialog is open, so it is read once.
  useEffect(() => {
    let alive = true
    pluginsPort
      .list()
      .then((list) => {
        if (!alive) return
        setInstalled(list)
        // An example opened before the list was known gets its matching skills now, if nothing was typed yet.
        if (startWith && !touched.current) setForm(applyExample(startWith, list, t))
      })
      .catch(() => alive && setInstalled([]))
    return () => {
      alive = false
    }
    // Runs once per open dialog: `startWith` and `t` are fixed for its lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginsPort])

  // Only the finished text and the undo get here. The "unsaved changes" question, if open, stays: it is still true.
  const writer = useInstructionsWriter(step === 'behavior', (instructions) => {
    touched.current = true
    setForm((f) => ({ ...f, instructions }))
  })
  const writing = writer.state.phase === 'writing'

  // A text being written counts as unsaved work: closing would throw it away.
  const dirty = isDirty(form, stored) || writing
  const request = () => {
    if (saving) return
    if (!dirty) return onClose()
    // Asking twice (Esc again, another click outside) must not overwrite the place to go back to.
    if (!confirmingClose) focusBefore.current = document.activeElement as HTMLElement | null
    setConfirmingClose(true)
  }
  const dialogRef = useModalDialog(request)

  /** Dismiss the question and put the focus back where it was; on the dialog when that was the X, now replaced. */
  const keepEditing = () => {
    setConfirmingClose(false)
    const back = focusBefore.current
    ;(back?.isConnected && dialogRef.current?.contains(back) ? back : dialogRef.current)?.focus()
  }

  // Colour and symbol the poster is drawn with: the draft's, else what the stored agent is drawn with in the grid.
  const fallback = stored ? lookOf(stored) : NEW_AGENT_LOOK
  const look = draftLook(form, fallback)
  const capabilityTotal = useMemo(() => activeCapabilityTotal(form.plugins, installed), [form.plugins, installed])

  const change = (patch: Partial<AgentProfileInput>) => {
    touched.current = true
    setForm((f) => ({ ...f, ...patch }))
    setConfirmingClose(false)
    setJustSaved(false)
    // Typing in the field makes "Improved. Undo" and a past error out of date.
    if (patch.instructions !== undefined) writer.reset()
    if (patch.name !== undefined && patch.name.trim() !== '') setNameError(false)
  }

  // Move focus to the field of the step just shown, so the user can type at once.
  const goTo = (next: EditorStep, focus = true) => {
    // A name is required before leaving the "look" step forward (Next button or step tabs): otherwise the user
    // could walk through the whole wizard and only learn about the missing name at save time.
    if (step === 'look' && steps.indexOf(next) > steps.indexOf('look') && form.name.trim() === '') {
      setNameError(true)
      nameRef.current?.focus()
      return
    }
    setStep(next)
    // Moving on with the footer buttons is an answer too: the user keeps editing.
    setConfirmingClose(false)
    setReached((r) => Math.max(r, steps.indexOf(next)))
    if (focus) setTimeout(() => (next === 'look' ? nameRef.current : next === 'behavior' ? instructionsRef.current : null)?.focus(), 0)
  }
  useEffect(() => {
    // On open `showModal()` focuses the first button, the "Start" step, which then looks marked by a red ring.
    // Put the focus on the name when the dialog opens on it; on the examples, on the dialog itself: nothing is
    // highlighted, screen readers announce its title and Tab starts from the top.
    const target = nameRef.current ?? dialogRef.current
    target?.focus()
    // Only on open: later steps move the focus through `goTo`.
  }, [dialogRef])

  const pickExample = (ex: AgentExample) => {
    touched.current = true
    // The example brings its own instructions: a text still being written must not land on them.
    writer.reset()
    setForm(applyExample(ex, installed, t))
    goTo('look')
  }

  const save = async () => {
    // Saving now would store the old draft while the new one is about to appear.
    if (writing) return
    const problem = stepWithProblem(form)
    if (problem || !canSave(form)) {
      // Show the step with the problem; an empty name also marks and focuses the field.
      if (form.name.trim() === '') setNameError(true)
      goTo(problem ?? 'look')
      return
    }
    setSaving(true)
    setSaveError(null)
    setConfirmingClose(false)
    try {
      const saved = creating ? await profiles.create(form) : await profiles.update(stored!.slug, form)
      if (!creating) {
        // Editing: stay in the dialog; the new stored agent becomes the baseline for "unsaved changes".
        setStored(saved)
        setJustSaved(true)
        setSaving(false)
      }
      onSaved(saved, creating)
    } catch (err) {
      setSaveError(agentErrorText(err, t))
      setSaving(false)
    }
  }

  const index = steps.indexOf(step)
  const last = index === steps.length - 1
  const stepLabel: Record<EditorStep, string> = {
    start: t('desktop.agents.stepStart'),
    look: t('desktop.agents.stepLook'),
    behavior: t('desktop.agents.stepBehavior'),
    abilities: t('desktop.agents.stepAbilities'),
  }

  // Enter inside a text field must not submit or close anything: saving is always an explicit button.
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault()
  }

  const capsLine = capabilityTotal === 0 ? t('desktop.agents.capsNone') : capabilityTotal === 1 ? t('desktop.agents.capsOne') : t('desktop.agents.capsMany', { count: capabilityTotal })

  return (
    <dialog ref={dialogRef} tabIndex={-1} className="ag-dlg ag-edit ag-scope" aria-label={creating ? t('desktop.agents.newAgent') : t('desktop.agents.editing', { name: agent.name })}>
      <form noValidate onSubmit={(e) => e.preventDefault()} onKeyDown={onKeyDown} style={colorStyle(look.color)}>
        {/* Live poster: the agent as it will look in the grid. */}
        <div className="ag-ps ag-pv">
          <SymbolIcon symbol={look.symbol} className="big" />
          <h2>{form.name.trim() || t('desktop.agents.previewFallback')}</h2>
          {form.description.trim() ? <p>{form.description}</p> : null}
          <p className="kn">
            <Sparkles aria-hidden />
            {capsLine}
          </p>
        </div>
        <div className="ag-rt">
          {/* The keys keep the two bars apart: without them React would turn the X, focus included, into "Discard". */}
          {confirmingClose ? (
            <div key="ask" className="ag-steps ask">
              <p role="alert">{t('desktop.agents.unsaved')}</p>
              {/* Red from the start: it is the one that throws work away. */}
              <button type="button" className="ag-btn del-now" onClick={onClose}>
                <Trash2 aria-hidden />
                {t('desktop.agents.discard')}
              </button>
              {/* Last, so it sits under the pointer that pressed the X: a double click never discards the work. */}
              <button type="button" className="ag-btn pri" onClick={keepEditing} autoFocus>
                <Pencil aria-hidden />
                {t('desktop.agents.keepEditing')}
              </button>
            </div>
          ) : (
            <div key="steps" className="ag-steps">
              <ol aria-label={t('desktop.agents.stepsLabel')}>
                {steps.map((s, i) => (
                  <li key={s}>
                    <button type="button" aria-current={step === s ? 'step' : undefined} disabled={creating && i > reached} onClick={() => goTo(s)}>
                      {creating && i < index ? <Check aria-hidden /> : null}
                      {stepLabel[s]}
                    </button>
                  </li>
                ))}
              </ol>
              <button type="button" className="ag-btn q sq" onClick={request} aria-label={t('desktop.agents.close')} title={t('desktop.agents.close')}>
                <X aria-hidden />
              </button>
            </div>
          )}
          <div className="ag-pn">
            {step === 'start' ? <StartStep onExample={pickExample} onScratch={() => goTo('look')} /> : null}
            {step === 'look' ? <LookStep form={form} onChange={change} nameError={nameError} nameRef={nameRef} color={look.color} symbol={look.symbol} /> : null}
            {step === 'behavior' ? <BehaviorStep form={form} onChange={change} instructionsRef={instructionsRef} writer={writer} /> : null}
            {step === 'abilities' ? (
              <>
                <h2>{t('desktop.agents.abilitiesTitle')}</h2>
                <p>{t('desktop.agents.abilitiesText')}</p>
                <SkillPicker plugins={installed} selection={form.plugins} onChange={(next) => change({ plugins: next })} />
              </>
            ) : null}
          </div>
          {/* The examples step has no footer: picking an example or "start from scratch" moves on. */}
          {step === 'start' ? null : (
            <div className="ag-df">
              {saveError ? (
                <p role="alert" style={{ color: 'hsl(var(--dt))' }}>
                  {saveError}
                </p>
              ) : justSaved ? (
                <p role="status">{t('desktop.agents.saved')}</p>
              ) : writing && step !== 'behavior' ? (
                // On the other steps nothing else tells why saving is off.
                <p>{t('desktop.agents.improving')}</p>
              ) : null}
              {creating ? (
                <>
                  <button type="button" className="ag-btn q" onClick={() => goTo(steps[index - 1], false)}>
                    <ArrowLeft aria-hidden />
                    {t('desktop.agents.back')}
                  </button>
                  <span className="sp" />
                  {last ? (
                    <button type="button" className="ag-btn pri" onClick={save} disabled={saving || writing}>
                      {saving ? t('desktop.agents.saving') : t('desktop.agents.create')}
                    </button>
                  ) : (
                    <button type="button" className="ag-btn pri" onClick={() => goTo(steps[index + 1])}>
                      {t('desktop.agents.next')}
                    </button>
                  )}
                </>
              ) : (
                // Nothing to save until the next change: the button stays off right after a save.
                <button type="button" className="ag-btn pri" onClick={save} disabled={saving || writing || !dirty}>
                  {saving ? t('desktop.agents.saving') : t('desktop.agents.save')}
                </button>
              )}
            </div>
          )}
        </div>
      </form>
    </dialog>
  )
}
