/**
 * Sidebar chat folders: state, lazy loading and mutations for the sidebar.
 *
 * Adapted from AION_Agents chat-ui (`lib/shell/use-chat-folders.ts`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Behaviour is unchanged; the HTTP client became the `folders` and
 * `conversations` ports (no abort signals: a `cancelled` flag drops stale answers instead).
 *
 * - The folder list (with counts) is reloaded whenever the main conversation list changes
 *   (`items` identity), so badges follow deletes/renames/moves.
 * - A folder's chats are fetched only while it is expanded, so a chat missing from the main list
 *   (it is capped on the server) is still shown inside its folder.
 * - Moves are optimistic: `overrides` holds the target folder of each moved chat until the
 *   reloaded data agrees, and is reverted if the port fails.
 * - Expanded folders are a per-install convenience kept in localStorage.
 *
 * Folders are purely organisational (see docs/clients/chat-folders.md in AION_Agents).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useData } from '@/data/data-context'
import type { ChatFolder, ConversationSummary } from '@/domain/entities'

export const FOLDERS_EXPANDED_KEY = 'aion-chat-folders-expanded'

/** Ids of the folders left open last time; malformed storage means "all closed". */
export function readExpandedFolders(): string[] {
  try {
    const raw = localStorage.getItem(FOLDERS_EXPANDED_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function writeExpanded(ids: string[]): void {
  try {
    localStorage.setItem(FOLDERS_EXPANDED_KEY, JSON.stringify(ids))
  } catch {
    /* blocked storage: expansion just is not remembered */
  }
}

/**
 * @param items main sidebar list (most recent chats of every folder)
 * @param onRefresh reloads `items` (shell `refreshThreads`)
 */
export function useChatFolders({
  items,
  onRefresh,
}: {
  items: ConversationSummary[]
  onRefresh: () => void | Promise<void>
}) {
  const { folders: foldersPort, conversations } = useData()
  const [folders, setFolders] = useState<ChatFolder[]>([])
  const [expanded, setExpanded] = useState<string[]>(() => readExpandedFolders())
  /** Chats of expanded folders, as last fetched (entries of collapsed folders are ignored). */
  const [folderItems, setFolderItems] = useState<Record<string, ConversationSummary[]>>({})
  /** Optimistic folder of chats being moved (null = no folder); cleared once the data agrees. */
  const [overrides, setOverrides] = useState<Record<string, string | null>>({})

  // Folder list + counts follow every reload of the main list (`items`).
  useEffect(() => {
    let cancelled = false
    void foldersPort.list().then((rows) => {
      if (!cancelled) setFolders(rows)
    })
    return () => {
      cancelled = true
    }
  }, [foldersPort, items])

  // (Re)load the chats of expanded folders, again whenever the main list changes.
  useEffect(() => {
    if (expanded.length === 0) return
    let cancelled = false
    void Promise.all(
      expanded.map(async (fid) => [fid, await conversations.list({ folderId: fid })] as const),
    )
      .then((pairs) => {
        // Replace (not merge): rows of collapsed folders are dropped so a chat deleted or moved
        // meanwhile cannot linger in Favorites from a stale cache.
        if (!cancelled) setFolderItems(Object.fromEntries(pairs))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [conversations, expanded, items])

  // Ids of existing folders: chats pointing to a folder deleted elsewhere count as "no folder".
  const knownIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders])

  const toggleFolder = useCallback((folderId: string, open?: boolean) => {
    setExpanded((prev) => {
      const isOpen = prev.includes(folderId)
      const want = open ?? !isOpen
      if (want === isOpen) return prev
      const next = want ? [...prev, folderId] : prev.filter((id) => id !== folderId)
      writeExpanded(next)
      return next
    })
  }, [])

  /** Every chat known to the sidebar (main list wins: it is the freshest copy). */
  const allConversations = useMemo(() => {
    const byId = new Map<string, ConversationSummary>()
    for (const fid of expanded) for (const c of folderItems[fid] ?? []) byId.set(c.id, c)
    for (const c of items) byId.set(c.id, c)
    return Array.from(byId.values()).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
  }, [items, folderItems, expanded])

  /** Folder of a chat, taking pending optimistic moves into account. */
  const folderOf = useCallback(
    (c: ConversationSummary): string | null => {
      if (Object.prototype.hasOwnProperty.call(overrides, c.id)) return overrides[c.id]
      const fid = c.folder_id ?? null
      // A chat whose folder was deleted elsewhere is shown under Chats.
      return fid && knownIds.has(fid) ? fid : null
    },
    [overrides, knownIds],
  )

  const createFolder = useCallback(
    async (name: string) => {
      const folder = await foldersPort.create(name)
      setFolders((prev) => [...prev, folder])
      return folder
    },
    [foldersPort],
  )

  const renameFolder = useCallback(
    async (folderId: string, name: string) => {
      const updated = await foldersPort.update(folderId, { name })
      setFolders((prev) => prev.map((f) => (f.id === folderId ? { ...f, name: updated.name } : f)))
    },
    [foldersPort],
  )

  const removeFolder = useCallback(
    async (folderId: string) => {
      await foldersPort.delete(folderId)
      setFolders((prev) => prev.filter((f) => f.id !== folderId))
      setExpanded((prev) => {
        const next = prev.filter((id) => id !== folderId)
        writeExpanded(next)
        return next
      })
      // Its chats are now folder-less: refresh the main list.
      await onRefresh()
    },
    [foldersPort, onRefresh],
  )

  /** Optimistically moves a chat; reverts and rethrows on port errors. */
  const moveConversation = useCallback(
    async (conversationId: string, targetFolderId: string | null) => {
      const had = Object.prototype.hasOwnProperty.call(overrides, conversationId)
      const previous = overrides[conversationId]
      setOverrides((prev) => ({ ...prev, [conversationId]: targetFolderId }))
      try {
        await foldersPort.moveConversation(conversationId, targetFolderId)
        // Keep cached folder rows consistent until the next fetch.
        setFolderItems((prev) => {
          const next: Record<string, ConversationSummary[]> = {}
          for (const [fid, rows] of Object.entries(prev)) {
            next[fid] = rows.map((c) => (c.id === conversationId ? { ...c, folder_id: targetFolderId } : c))
          }
          return next
        })
        // After the refresh `items` carries the new folder_id: drop the override.
        await onRefresh()
        setOverrides((prev) => {
          const next = { ...prev }
          delete next[conversationId]
          return next
        })
      } catch (err) {
        setOverrides((prev) => {
          const next = { ...prev }
          if (had) next[conversationId] = previous
          else delete next[conversationId]
          return next
        })
        throw err
      }
    },
    [overrides, foldersPort, onRefresh],
  )

  /** True once the chats of an expanded folder have been fetched at least once. */
  const folderLoaded = useCallback(
    (folderId: string) => expanded.includes(folderId) && folderId in folderItems,
    [expanded, folderItems],
  )

  return {
    folders,
    expanded,
    folderLoaded,
    allConversations,
    folderOf,
    toggleFolder,
    createFolder,
    renameFolder,
    removeFolder,
    moveConversation,
  }
}

/** Return type of {@link useChatFolders}, passed down to `Sidebar` rows. */
export type ChatFoldersApi = ReturnType<typeof useChatFolders>
