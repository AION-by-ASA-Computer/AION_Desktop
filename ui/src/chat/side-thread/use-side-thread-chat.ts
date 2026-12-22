/**
 * Chat engine of the side-thread panel: transcript, running turn, send, stop and errors.
 *
 * Role: same API as the vendor `lib/side-thread/use-side-thread-chat.ts`, but built on the hooks of
 * the main chat instead of a second streaming engine. A thread is an ordinary conversation, and its
 * turn is consumed by `turn-store` outside React: closing the panel or opening another thread never
 * stops it, and the panel finds it again when it comes back.
 * That is also why a draft needs no special hand-over: the first question creates the thread and
 * starts the turn under the new id, then the panel is remounted for that id and reads the same record.
 * Used by: `dock/SideThreadPanel.tsx`, mounted with one React `key` per thread or draft.
 */
import { useCallback, useMemo, useState } from 'react'

import { buildFeed } from '@/chat/lib/build-feed'
import type { ChatMessage } from '@/chat/lib/chat-message'
import { settleTurn } from '@/chat/lib/refused-turn'
import { usePanelState } from '@/chat/side-thread/panel-state'
import { getTurnMeta, type TurnRecord } from '@/chat/turn-store'
import { useChatTurn } from '@/chat/useChatTurn'
import { useConversation } from '@/chat/useConversation'
import { useData } from '@/data/data-context'
import type { ThinkingLevel } from '@/domain/entities'

/** Settings of a thread turn: always the current ones of the parent chat. */
export type SideThreadChatSettings = {
  /** Model slug, already resolved: a side pi process may be on another model from an earlier thread. */
  model: string | undefined
  thinking: ThinkingLevel
  /** Agent of the parent chat (undefined while the agents load: the thread then keeps its own). */
  profileSlug: string | undefined
}

type Options = {
  /** The open thread, or null for a draft that does not exist yet. */
  threadId: string | null
  /** Entry of `panel-state.ts` for this thread or draft: it holds the refused question. */
  stateKey: string
  settings: SideThreadChatSettings
  /** Returns the id of the thread, creating it when the panel shows a draft. */
  ensureThread: () => Promise<string>
}

/** What the panel renders and can do. */
export type SideThreadChat = {
  messages: ChatMessage[]
  /** The running (or just finished and not yet stored) turn. */
  turn: TurnRecord | undefined
  /** True from the click on send until the answer is complete. */
  streaming: boolean
  loading: boolean
  error: string | null
  /** Text of a question that never reached the thread, to offer "try again". */
  failedInput: string | null
  send: (text: string) => Promise<void>
  stop: () => Promise<void>
  dismissError: () => void
}

/** Id of the bubble shown before the turn starts; it never reaches the store. */
const PENDING_ID = 'side-thread-pending'

/** Drive one thread (see the module header for how a draft becomes a thread). */
export function useSideThreadChat({ threadId, stateKey, settings, ensureThread }: Options): SideThreadChat {
  const { conversations } = useData()
  const convo = useConversation(threadId)
  // The question just sent, shown while the thread is being created or prepared for its turn.
  const [pending, setPending] = useState<string | null>(null)
  const {
    state: { failure },
    patch,
  } = usePanelState(stateKey)

  // No conversation has the empty id: a draft simply has no turn to show.
  const { turn, streaming, send: startTurn, stop } = useChatTurn(threadId ?? '', async (finished) => {
    const refused = await settleTurn(finished, convo.reload, conversations)
    if (refused) patch(() => ({ failure: refused }))
  })

  const send = useCallback(
    async (text: string) => {
      const prompt = text.trim()
      if (!prompt || streaming || pending !== null) return
      patch(() => ({ failure: null }))
      setPending(prompt)
      let id = threadId
      try {
        if (id === null) id = await ensureThread()
        // The agent is read from the stored chat at every turn, and a thread keeps a copy made at its
        // creation: bring it up to date, since the parent may have changed agent since then.
        else if (settings.profileSlug) await conversations.setProfile(id, settings.profileSlug)
      } catch (err) {
        setPending(null)
        const error = err instanceof Error ? err.message : String(err)
        patch(() => ({ failure: { error, input: prompt } }))
        return
      }
      // Threads never plan: they answer about a passage, whatever the mode of the parent chat.
      const run = startTurn({ prompt, model: settings.model, thinking: settings.thinking, agentMode: 'normal' }, id)
      // The turn has its own record from here on, with the same question in it.
      setPending(null)
      await run
    },
    [threadId, streaming, pending, ensureThread, startTurn, conversations, patch, settings.model, settings.thinking, settings.profileSlug],
  )

  const feed = useMemo(() => buildFeed(convo.messages, turn, getTurnMeta), [convo.messages, turn])
  const messages = useMemo<ChatMessage[]>(
    () => (pending === null ? feed.messages : [...feed.messages, { id: PENDING_ID, role: 'user', content: pending }]),
    [feed.messages, pending],
  )
  const dismissError = useCallback(() => patch(() => ({ failure: null })), [patch])

  return {
    messages,
    turn: feed.live,
    streaming: streaming || pending !== null,
    // A thread created a moment ago already has its turn: show that instead of the loader.
    loading: convo.loading && !turn,
    error: failure?.error ?? convo.error,
    failedInput: failure?.input ?? null,
    send,
    stop,
    dismissError,
  }
}
