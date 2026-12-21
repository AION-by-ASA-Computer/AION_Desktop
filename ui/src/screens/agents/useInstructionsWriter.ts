/**
 * State of "Improve with AI" in the agent editor: the model used, the text being written, the outcome and the undo.
 *
 * Role: drives the `agentWriter` port for `AgentEditorDialog`. It lives in the dialog and not in the Comportamento
 * step, so moving to another step neither stops the writing nor loses the undo. The draft changes only once, when
 * the complete text arrives: after a stop or an error it is still what the user wrote.
 * Side effects: reads the model list; runs one model request at a time and stops it when the dialog closes.
 * Used by: `AgentEditorDialog` (state), `EditorSteps.tsx` (`BehaviorStep` draws it).
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { resolveComposerSettings } from '@/chat/lib/composer-settings'
import { AgentWriterError } from '@/data/agent-writer'
import { useData } from '@/data/data-context'
import type { AgentProfileInput, ModelOption } from '@/domain/entities'
import type { useT } from '@/i18n/use-t'

/** What the writer needs from a form: the draft plus the name and description it is written for. */
export type WriterDraft = Pick<AgentProfileInput, 'name' | 'description' | 'instructions'>

/** Where the writer is. */
export type WriterState =
  | { phase: 'idle' }
  /** `text` is what arrived so far; empty until the model writes its first word. */
  | { phase: 'writing'; text: string }
  /** The draft was replaced; `previous` is what the undo brings back. */
  | { phase: 'done'; previous: string }
  | { phase: 'failed'; error: unknown }

/** What {@link useInstructionsWriter} returns. */
export interface InstructionsWriter {
  state: WriterState
  /** Model that will write; `null` when none is ready, `undefined` while the list is loading. */
  model: ModelOption | null | undefined
  /** Rewrite the instructions of `form`. Does nothing without a model or while another text is being written. */
  improve: (form: WriterDraft) => Promise<void>
  /** Stop the writing; the draft stays as it was. */
  stop: () => void
  /** Bring back the draft from before the last rewrite. */
  undo: () => void
  /** Forget the outcome and stop a running request: the instructions were changed in another way. */
  reset: () => void
}

/**
 * Model for the rewrite: the one last chosen in the chats when it is available, else the runtime's current one,
 * else the first. `null` when the list is empty.
 */
export function pickModel(models: ModelOption[], lastChosen: string | null): ModelOption | null {
  return models.find((m) => m.slug === lastChosen) ?? models.find((m) => m.is_default) ?? models[0] ?? null
}

/** Text shown for a failed rewrite. The reason given by the provider is added as is: often only it tells what to fix. */
export function writerErrorText(err: unknown, t: ReturnType<typeof useT>): string {
  if (err instanceof AgentWriterError) {
    if (err.code === 'writer_busy') return t('desktop.agents.improveErrorBusy')
    if (err.code === 'writer_timeout') return t('desktop.agents.improveErrorTimeout')
    if (err.code === 'writer_unavailable') return t('desktop.agents.improveErrorUnavailable')
    return t('desktop.agents.improveErrorFailed', { reason: err.detail ?? err.code })
  }
  return t('desktop.agents.improveErrorFailed', { reason: err instanceof Error ? err.message : String(err) })
}

/**
 * @param visible true while the Comportamento step is shown: the model list is read every time it opens, because pi
 *   may still be starting when the dialog does
 * @param kind what is written: an agent's instructions (default) or the prompt of an automation, whose dialog
 *   passes its prompt as `instructions`
 * @param onText replaces the instructions of the draft (called with the finished text, and with the old one on undo)
 */
export function useInstructionsWriter(
  visible: boolean,
  onText: (instructions: string) => void,
  kind: 'agent' | 'automation' = 'agent',
): InstructionsWriter {
  const { agentWriter, models } = useData()
  const [state, setState] = useState<WriterState>({ phase: 'idle' })
  const [model, setModel] = useState<ModelOption | null | undefined>(undefined)
  /** The running request. A request that is no longer this one must not touch the state. */
  const running = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!visible) return
    let alive = true
    models
      .list()
      .catch(() => [])
      .then((list) => alive && setModel(pickModel(list, resolveComposerSettings(undefined).model)))
    return () => {
      alive = false
    }
  }, [models, visible])

  const reset = useCallback(() => {
    running.current?.abort()
    running.current = null
    setState({ phase: 'idle' })
  }, [])

  // Closing the dialog stops the model: nobody is left to read the text.
  useEffect(() => () => running.current?.abort(), [])

  const improve = async (form: WriterDraft) => {
    if (!model || running.current) return
    const controller = new AbortController()
    running.current = controller
    setState({ phase: 'writing', text: '' })
    let next: WriterState
    try {
      const text = await agentWriter.improve(
        { kind, model: model.slug, name: form.name, description: form.description, instructions: form.instructions },
        { signal: controller.signal, onText: (text) => running.current === controller && setState({ phase: 'writing', text }) },
      )
      // "Stop" can cross the end of the writing: the user's choice wins.
      next = controller.signal.aborted ? { phase: 'idle' } : { phase: 'done', previous: form.instructions }
      if (next.phase === 'done') onText(text)
    } catch (error) {
      next = controller.signal.aborted ? { phase: 'idle' } : { phase: 'failed', error }
    }
    // After a `reset` another request may be running already.
    if (running.current !== controller) return
    running.current = null
    setState(next)
  }

  return {
    state,
    model,
    improve,
    // The phase changes when the request really ends, so a new click cannot find the writer still busy.
    stop: () => running.current?.abort(),
    undo: () => {
      if (state.phase !== 'done') return
      onText(state.previous)
      setState({ phase: 'idle' })
    },
    reset,
  }
}
