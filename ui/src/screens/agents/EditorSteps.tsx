/**
 * Panels of the agent editor, one per step: Inizio (examples), Aspetto, Comportamento (Capacità is `SkillPicker`).
 *
 * Role: presentational pieces driven by the draft the dialog owns; they hold no state of their own except what
 * is purely visual. Texts come from `desktop.agents.*` in the translations.
 * Used by: `AgentEditorDialog`.
 */
import { Check, ChevronRight, Plus, Sparkles, Square, TriangleAlert } from 'lucide-react'
import { useEffect, type KeyboardEvent, type RefObject } from 'react'

import { AGENT_COLORS, AGENT_LIMITS, type AgentColor, type AgentSymbol } from '@/data/profiles'
import type { AgentProfileInput } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { COLOR_HSL, colorStyle, isAgentColor, isAgentSymbol, NEW_AGENT_LOOK, PICKABLE_SYMBOLS, SymbolIcon } from './agent-look'
import { EXAMPLES, type AgentExample } from './agent-examples'
import { showCounter } from './agent-form'
import { writerErrorText, type InstructionsWriter } from './useInstructionsWriter'

/**
 * Arrow-key navigation of a radio group (roving tabindex): moves focus and selection to the neighbouring
 * radio, wrapping around. Only the selected radio is in the tab order, as WAI-ARIA expects.
 */
function arrowKeys(e: KeyboardEvent<HTMLElement>) {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  const radios = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
  const at = radios.indexOf(document.activeElement as HTMLButtonElement)
  if (at < 0) return
  e.preventDefault()
  const next = radios[(at + step + radios.length) % radios.length]
  next.focus()
  next.click()
}

/** Inizio: pick one of the ready examples or start from scratch. */
export function StartStep({ onExample, onScratch }: { onExample: (example: AgentExample) => void; onScratch: () => void }) {
  const t = useT()
  return (
    <>
      <h2>{t('desktop.agents.startTitle')}</h2>
      <p>{t('desktop.agents.startText')}</p>
      <ul className="ag-st">
        {EXAMPLES.map((ex) => (
          <li key={ex.id}>
            <button type="button" className="ag-ps" style={colorStyle(ex.color)} onClick={() => onExample(ex)} data-example={ex.id}>
              <SymbolIcon symbol={ex.symbol} className="big" />
              <b className="t">{t(`desktop.agents.examples.${ex.id}.title`)}</b>
              <span>{t(`desktop.agents.examples.${ex.id}.short`)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="ag-ze" onClick={onScratch}>
        <Plus aria-hidden />
        {t('desktop.agents.scratch')}
        <small>{t('desktop.agents.scratchHint')}</small>
        <ChevronRight aria-hidden />
      </button>
    </>
  )
}

/** Aspetto: name, purpose, colour and symbol. */
export function LookStep({
  form,
  onChange,
  nameError,
  nameRef,
  color,
  symbol,
}: {
  form: AgentProfileInput
  onChange: (patch: Partial<AgentProfileInput>) => void
  /** The name is empty after a failed save: show the message and mark the field. */
  nameError: boolean
  nameRef: RefObject<HTMLInputElement | null>
  /** Colour and symbol the preview is drawn with (the stored ones, or the defaults of an agent that never chose). */
  color: AgentColor
  symbol: AgentSymbol
}) {
  const t = useT()
  return (
    <>
      <h2>{t('desktop.agents.lookTitle')}</h2>
      <p>{t('desktop.agents.lookText')}</p>
      <label className="ag-f">
        <b>{t('desktop.agents.name')}</b>
        <input
          ref={nameRef}
          className="ag-in"
          value={form.name}
          maxLength={AGENT_LIMITS.name}
          placeholder={t('desktop.agents.namePlaceholder')}
          aria-invalid={nameError}
          aria-describedby={nameError ? 'ag-name-err' : undefined}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        {nameError ? (
          <span className="ag-err" id="ag-name-err">
            <TriangleAlert aria-hidden />
            {t('desktop.agents.nameError')}
          </span>
        ) : null}
      </label>
      <label className="ag-f">
        <b>{t('desktop.agents.purpose')}</b>
        <small>{t('desktop.agents.purposeHint')}</small>
        <textarea
          className="ag-in"
          rows={3}
          value={form.description}
          maxLength={AGENT_LIMITS.description}
          placeholder={t('desktop.agents.purposePlaceholder')}
          onChange={(e) => onChange({ description: e.target.value })}
        />
      </label>
      <div className="ag-pk">
        <fieldset>
          <span className="ag-lb" id="ag-lc">
            {t('desktop.agents.color')}
          </span>
          <div className="ag-sws" role="radiogroup" aria-labelledby="ag-lc" onKeyDown={arrowKeys}>
            {AGENT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                tabIndex={color === c ? 0 : -1}
                aria-label={t(`desktop.agents.colors.${c}`)}
                title={t(`desktop.agents.colors.${c}`)}
                style={{ '--f': COLOR_HSL[c] } as React.CSSProperties}
                onClick={() => onChange({ color: c })}
              >
                <Check aria-hidden />
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset style={colorStyle(color)}>
          <span className="ag-lb" id="ag-ls">
            {t('desktop.agents.symbol')}
          </span>
          <div className="ag-sys" role="radiogroup" aria-labelledby="ag-ls" onKeyDown={arrowKeys}>
            {PICKABLE_SYMBOLS.map((s, i) => {
              const checked = symbol === s
              // A symbol outside the offered list (the built-in agent's sparkles) leaves the first one tabbable.
              const tabbable = checked || (!PICKABLE_SYMBOLS.includes(symbol) && i === 0)
              return (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={tabbable ? 0 : -1}
                  aria-label={t(`desktop.agents.symbols.${s}`)}
                  title={t(`desktop.agents.symbols.${s}`)}
                  onClick={() => onChange({ symbol: s })}
                >
                  <SymbolIcon symbol={s} />
                </button>
              )
            })}
          </div>
        </fieldset>
      </div>
    </>
  )
}

/**
 * Comportamento: the instructions and the button that lets the AI turn them into a complete prompt.
 *
 * While the model writes, the field shows the incoming text and is read-only; the draft itself changes only when
 * the text is complete (see `useInstructionsWriter`).
 */
export function BehaviorStep({
  form,
  onChange,
  instructionsRef,
  writer,
}: {
  form: AgentProfileInput
  onChange: (patch: Partial<AgentProfileInput>) => void
  instructionsRef: RefObject<HTMLTextAreaElement | null>
  writer: InstructionsWriter
}) {
  const t = useT()
  const { state, model } = writer
  const writing = state.phase === 'writing'
  // Until the first word arrives (a model may think for a while) the draft stays visible: an empty field would look lost.
  const shown = state.phase === 'writing' && state.text ? state.text : form.instructions
  const length = form.instructions.length
  const over = length > AGENT_LIMITS.instructions

  // Follow the text while it is written, then go back to the top: that is where the user starts reading.
  const incoming = writing ? state.text : ''
  useEffect(() => {
    const field = instructionsRef.current
    if (field && incoming) field.scrollTop = field.scrollHeight
  }, [incoming, instructionsRef])
  const done = state.phase === 'done'
  useEffect(() => {
    if (done) instructionsRef.current?.scrollTo?.(0, 0)
  }, [done, instructionsRef])

  return (
    <>
      <h2>{t('desktop.agents.behaviorTitle')}</h2>
      <p>{t('desktop.agents.behaviorText')}</p>
      <div className="ag-wri">
        {/* One button for both actions, so the keyboard focus stays on it when the writing starts and ends. */}
        <button
          type="button"
          className="ag-btn"
          disabled={!writing && (!model || form.instructions.trim() === '' || over)}
          title={!writing && model ? t('desktop.agents.improveWith', { model: model.display_name }) : undefined}
          onClick={(e) => {
            // The second click of a double click would stop the writing the first one started.
            if (e.detail > 1) return
            if (writing) writer.stop()
            else void writer.improve(form)
          }}
        >
          {writing ? <Square aria-hidden /> : <Sparkles aria-hidden />}
          {writing ? t('desktop.agents.improveStop') : t('desktop.agents.improve')}
        </button>
        {/* Always mounted: screen readers only announce changes of a live region that was already there. */}
        <div role="status">
          {writing ? t('desktop.agents.improving') : null}
          {done ? (
            <>
              {t('desktop.agents.improved')}
              <button
                type="button"
                className="ag-lnk"
                onClick={() => {
                  writer.undo()
                  // This button disappears: without a new place the focus would leave the dialog's content.
                  instructionsRef.current?.focus()
                }}
              >
                {t('desktop.agents.improveUndo')}
              </button>
            </>
          ) : null}
          {state.phase === 'failed' ? (
            <span className="ag-err">
              <TriangleAlert aria-hidden />
              {writerErrorText(state.error, t)}
            </span>
          ) : null}
          {state.phase === 'idle' && model === null ? t('desktop.agents.improveNoModel') : null}
        </div>
        {/* No maxLength on purpose: a long paste must be kept so the user can shorten it. The counter appears near the limit. */}
        <span id="ag-count" className={`ag-cnt${over ? ' bad' : ''}`}>
          {!writing && showCounter(length) ? (
            <>
              {t('desktop.agents.counter', { count: length.toLocaleString(), max: AGENT_LIMITS.instructions.toLocaleString() })}
              {over ? t('desktop.agents.counterOver') : ''}
            </>
          ) : null}
        </span>
      </div>
      <textarea
        ref={instructionsRef}
        className="ag-in tall"
        value={shown}
        readOnly={writing}
        aria-busy={writing}
        aria-label={t('desktop.agents.instructions')}
        aria-describedby="ag-count"
        placeholder={t('desktop.agents.instructionsPlaceholder')}
        onChange={(e) => onChange({ instructions: e.target.value })}
      />
    </>
  )
}

/** Colour and symbol to draw: the draft's when valid, else the ones of a blank new agent. */
// eslint-disable-next-line react-refresh/only-export-components -- tiny helper used only by the editor next to its steps
export function draftLook(form: AgentProfileInput, fallback: { color: AgentColor; symbol: AgentSymbol }) {
  return {
    color: isAgentColor(form.color) ? form.color : fallback.color,
    symbol: isAgentSymbol(form.symbol) ? form.symbol : fallback.symbol,
  }
}

export { NEW_AGENT_LOOK }
