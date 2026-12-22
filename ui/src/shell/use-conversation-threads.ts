/**
 * Conversation list of the sidebar and its mutations (select, rename, delete, favorite).
 *
 * Adapted from AION_Agents chat-ui (`lib/shell/use-conversation-threads.ts`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. The HTTP calls (`listChatUiConversations`,
 * `updateConversationTitle`, ...) became the `conversations` port, the Next router became `@/router`
 * and the user id / token are gone (the desktop has a single local user).
 *
 * Used by `ShellProvider`, which exposes the result to `Sidebar` and to the chat view (Phase 4).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useData } from '@/data/data-context'
import type { ConversationSummary } from '@/domain/entities'
import { randomUUID } from '@/lib/uuid'
import { usePathname, useRouter } from '@/router'
import { stopTurnsOfChat } from './stop-turns-of-chat'

/** Id of the conversation open at `/c/:id`, or "" on any other route. */
export function conversationIdFromPath(pathname: string): string {
  return pathname.match(/^\/c\/([^/]+)/)?.[1] ?? ''
}

/** Section of the app a path belongs to; drives the highlighted sidebar nav link. */
export type ShellSection = 'chat' | 'integrations' | 'schedules' | 'profiles' | 'plugins' | 'projects' | 'models' | 'settings'

/** Map a pathname to its {@link ShellSection} (anything unknown is a chat). */
export function sectionFromPath(pathname: string): ShellSection {
  if (pathname.startsWith('/integrations')) return 'integrations'
  if (pathname.startsWith('/schedules')) return 'schedules'
  if (pathname.startsWith('/profiles')) return 'profiles'
  if (pathname.startsWith('/plugins')) return 'plugins'
  // Project workspaces: the list and every project page.
  if (pathname.startsWith('/projects')) return 'projects'
  if (pathname.startsWith('/models')) return 'models'
  if (pathname.startsWith('/settings')) return 'settings'
  return 'chat'
}

/** Id of the open conversation, derived from the URL. */
export function useConversationIdFromPath(): string {
  const pathname = usePathname()
  return useMemo(() => conversationIdFromPath(pathname), [pathname])
}

/**
 * Load the conversation list from the `conversations` port and expose the sidebar actions.
 *
 * Mutations refresh the list afterwards; errors are logged, never thrown, so one failed rename
 * cannot break the sidebar. Deleting a chat first stops the answers in progress in it and in what is
 * deleted with it; when the open chat (or a branch or thread removed with it) goes, the app moves to a
 * fresh `/c/<uuid>`.
 */
export function useConversationThreads() {
  const { chat, conversations } = useData()
  const router = useRouter()
  const pathname = usePathname()
  const currentId = useConversationIdFromPath()
  const [threads, setThreads] = useState<ConversationSummary[]>([])

  const refreshThreads = useCallback(async () => {
    setThreads(await conversations.list())
  }, [conversations])

  // Initial load; the chat view calls `refreshThreads` again after each turn.
  // Written as a promise chain (not by calling `refreshThreads`) so state is only set after the
  // port answers, never synchronously in the effect body, and not after unmount.
  useEffect(() => {
    let cancelled = false
    conversations
      .list()
      .then((list) => {
        if (!cancelled) setThreads(list)
      })
      .catch((err) => console.error('Error loading conversations:', err))
    return () => {
      cancelled = true
    }
  }, [conversations])

  const handleSelectConversation = useCallback(
    (newId: string) => {
      router.push(`/c/${newId}`)
    },
    [router],
  )

  const handleDeleteConversation = useCallback(
    async (idToDelete: string) => {
      try {
        await stopTurnsOfChat(chat, conversations, idToDelete)
        const deletedIds = await conversations.delete(idToDelete)
        await refreshThreads()
        // The open chat may be a branch or a thread removed together with the deleted one.
        if (currentId === idToDelete || deletedIds.includes(currentId)) {
          router.push(`/c/${randomUUID()}`)
        }
      } catch (err) {
        console.error('Error deleting conversation:', err)
      }
    },
    [chat, conversations, currentId, refreshThreads, router],
  )

  const handleRenameConversation = useCallback(
    async (idToRename: string, newTitle: string) => {
      try {
        await conversations.rename(idToRename, newTitle)
        await refreshThreads()
      } catch (err) {
        console.error('Error renaming conversation:', err)
      }
    },
    [conversations, refreshThreads],
  )

  const handleToggleFavorite = useCallback(
    async (idToToggle: string, isFav: boolean) => {
      try {
        await conversations.updateMetadata(idToToggle, { favorite: !isFav })
        await refreshThreads()
      } catch (err) {
        console.error('Error toggling favorite:', err)
      }
    },
    [conversations, refreshThreads],
  )

  const activeSection = useMemo(() => sectionFromPath(pathname), [pathname])

  return useMemo(
    () => ({
      threads,
      currentId,
      activeSection,
      refreshThreads,
      handleSelectConversation,
      handleDeleteConversation,
      handleRenameConversation,
      handleToggleFavorite,
    }),
    [
      threads,
      currentId,
      activeSection,
      refreshThreads,
      handleSelectConversation,
      handleDeleteConversation,
      handleRenameConversation,
      handleToggleFavorite,
    ],
  )
}
