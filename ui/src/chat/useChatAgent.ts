/**
 * The agent of one chat: the agents to choose from, the one in use and the actions to change it.
 *
 * Role: same rules as the agent menu of the AION Agents web chat. The agent can be changed at any time, also
 * in a chat that already has messages, and applies from the next message: the shell activates the stored
 * agent before every prompt (`session-sync.ts`). A new chat starts with the default agent (the starred one).
 * Used by: `ChatView`, which hands the result to `Composer`.
 */
import { useCallback, useEffect, useState } from 'react'

import { rememberDefaultAgent, resolveDefaultAgent } from '@/chat/lib/default-agent'
import { LOCAL_PROFILE_SLUG } from '@/data/adapters/store/profiles'
import { useData } from '@/data/data-context'
import type { AgentProfile, ConversationSummary } from '@/domain/entities'
import { useT } from '@/i18n/use-t'

export type ChatAgent = {
  /** Every agent, the built-in one first; empty while loading or when the list could not be read. */
  agents: AgentProfile[]
  /** The agent the next message uses; undefined until the list is loaded. */
  active: AgentProfile | undefined
  /** Slug of the agent new chats start with. */
  defaultSlug: string
  /** Last failure (list not readable, choice not saved), ready to be shown; null when there is none. */
  error: string | null
  /** Use another agent in this chat. */
  choose: (slug: string) => void
  /** Make an agent the default of new chats and use it here too, like the star of the web chat. */
  setDefault: (slug: string) => void
}

/** Text of a failure, whatever was thrown. */
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * @param conversationId the open chat
 * @param conversation its row, null when the chat is new
 * @param ready the row was read successfully, so a null row really means "new chat"
 */
export function useChatAgent(conversationId: string, conversation: ConversationSummary | null, ready: boolean): ChatAgent {
  const t = useT()
  const { conversations, profiles } = useData()
  const [agents, setAgents] = useState<AgentProfile[]>([])
  const [defaultSlug, setDefaultSlug] = useState(LOCAL_PROFILE_SLUG)
  /**
   * Choice made since the chat was opened. It wins over the row, so the menu answers at once and no
   * transcript reload is needed (which could disturb a running turn).
   */
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Agents are read once per opened chat: the page that edits them is another route, so coming back reloads.
  useEffect(() => {
    let cancelled = false
    profiles
      .list()
      .then((list) => {
        if (cancelled) return
        setAgents(list)
        setDefaultSlug(resolveDefaultAgent(list))
      })
      .catch((err: unknown) => {
        // Without the list the menu is hidden: say why instead of letting it silently disappear.
        if (!cancelled) setError(t('desktop.chat.agentLoadFailed', { error: messageOf(err) }))
      })
    return () => {
      cancelled = true
    }
  }, [profiles, t])

  // A new chat has no row yet and would be created with the built-in agent: store the default one first.
  // Writes of a chat are queued in order, so this also precedes a first message sent right away.
  const isNew = ready && conversation === null
  useEffect(() => {
    if (!isNew || picked !== null || defaultSlug === LOCAL_PROFILE_SLUG) return
    conversations
      .setProfile(conversationId, defaultSlug)
      .catch((err: unknown) => setError(t('desktop.chat.agentChangeFailed', { error: messageOf(err) })))
  }, [isNew, picked, defaultSlug, conversations, conversationId, t])

  const choose = useCallback(
    (slug: string) => {
      setError(null)
      setPicked(slug)
      conversations.setProfile(conversationId, slug).catch((err: unknown) => {
        setError(t('desktop.chat.agentChangeFailed', { error: messageOf(err) }))
        // Show the agent really in use again, unless another choice was made in the meantime.
        setPicked((current) => (current === slug ? picked : current))
      })
    },
    [conversations, conversationId, picked, t],
  )

  const setDefault = useCallback(
    (slug: string) => {
      rememberDefaultAgent(slug)
      setDefaultSlug(slug)
      choose(slug)
    },
    [choose],
  )

  // A chat whose agent was deleted runs with the built-in one (the shell resolves it the same way, see
  // `src-tauri/src/profiles.rs`), so that is the one to show.
  const slug = picked ?? conversation?.profile_slug ?? defaultSlug
  const active = agents.find((a) => a.slug === slug) ?? agents.find((a) => a.slug === LOCAL_PROFILE_SLUG)

  return { agents, active, defaultSlug, error, choose, setDefault }
}
