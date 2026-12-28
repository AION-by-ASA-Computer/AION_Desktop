/**
 * State of "Spiegami meglio" on the permission card of a command: the request to the model and its text.
 *
 * Role: drives `permissions.explainCommand` for `CommandExplanation`. The agent is already waiting for the
 * answer on the card, so nothing here pauses or resumes it. The model is the chat's own: the command reaches
 * nobody who has not already seen it.
 * Side effects: one model request at a time, stopped when the bubble closes or the card is answered (unmount).
 */
import { useEffect, useRef, useState } from 'react'

import { pickModel, resolveComposerSettings } from '@/chat/lib/composer-settings'
import { AgentWriterError } from '@/data/agent-writer'
import { useData } from '@/data/data-context'
import { getLocale } from '@/i18n/i18n-store'

/** Where the explanation is. */
export type ExplanationState =
  | { phase: 'idle' }
  /** `text` is what arrived so far; empty until the first word. */
  | { phase: 'writing'; text: string }
  | { phase: 'done'; text: string }
  /** `key`: translation key under `desktop.permissions.explain`. */
  | { phase: 'failed'; key: string }

/** Translation key of a failure. The provider's own words are left out: they would not help here. */
function errorKey(error: unknown): string {
  const code = error instanceof AgentWriterError ? error.code : ''
  if (code === 'writer_timeout') return 'errorTimeout'
  if (code === 'writer_busy') return 'errorBusy'
  if (code === 'writer_unavailable') return 'errorUnavailable'
  return 'errorFailed'
}

export function useCommandExplanation(conversationId: string, command: string, description: string) {
  const { conversations, models, permissions } = useData()
  const [state, setState] = useState<ExplanationState>({ phase: 'idle' })
  /** The running request. One that is no longer this must not touch the state. */
  const running = useRef<AbortController | null>(null)

  // The card was answered or left the screen: nobody is there to read.
  useEffect(() => () => running.current?.abort(), [])

  /** Asks the model. Does nothing while a request is running. */
  const explain = async () => {
    if (running.current) return
    const controller = new AbortController()
    running.current = controller
    const current = () => running.current === controller
    setState({ phase: 'writing', text: '' })
    let next: ExplanationState
    try {
      const [chat, list] = await Promise.all([conversations.get(conversationId).catch(() => null), models.list()])
      const model = pickModel(list, resolveComposerSettings(chat?.metadata).model)
      if (!model) throw new AgentWriterError('writer_unavailable')
      const text = await permissions.explainCommand(
        { conversationId, model: model.slug, command, description, language: getLocale() },
        { signal: controller.signal, onText: (text) => current() && setState({ phase: 'writing', text }) },
      )
      next = { phase: 'done', text }
    } catch (error) {
      next = { phase: 'failed', key: errorKey(error) }
    }
    if (!current()) return
    running.current = null
    setState(next)
  }

  /** Stops a request in progress and forgets its partial text; a finished one is left alone. */
  const stop = () => {
    if (!running.current) return
    running.current.abort()
    running.current = null
    setState({ phase: 'idle' })
  }

  return { state, explain, stop }
}
