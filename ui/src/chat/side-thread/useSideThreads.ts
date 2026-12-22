/**
 * State of the side threads of the open chat: the list, which one the dock shows, and how it opens.
 *
 * Role: collects what the vendor keeps inside `ChatWorkspace`. The list is read again whenever the
 * shell reloads the sidebar and when a thread finishes answering, so titles, counts and deletions made
 * elsewhere reach the highlights, the chips and the panel.
 * Used by: `ChatView`, which is remounted per chat: this state never outlives its chat.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import type { TextSelectionState } from '@/chat/side-thread/use-text-selection-anchor'
import { getTurn, subscribeTurns } from '@/chat/turn-store'
import { useData } from '@/data/data-context'
import type { SideThreadAnchor, SideThreadSummary } from '@/domain/entities'
import { useSearchParams } from '@/router'
import { useShellActions } from '@/shell/shell-context'

/** What the panel shows: an existing thread, or a draft that is created on first send. */
export type SideThreadTarget =
  | { kind: 'thread'; thread: SideThreadSummary }
  | { kind: 'draft'; messageId: string; anchor: SideThreadAnchor; truncated: boolean }

export type SideThreadsApi = {
  threads: SideThreadSummary[]
  /** Threads by source assistant message, for the chips (oldest first). */
  byMessage: Map<string, SideThreadSummary[]>
  target: SideThreadTarget | null
  /** Bumped every time the user opens something, to move the focus into the panel. */
  focusKey: number
  openThread: (threadId: string) => void
  /** Open the thread of a passage, or a draft when it has none yet. */
  openSelection: (selection: Pick<TextSelectionState, 'messageId' | 'anchor' | 'truncated'>) => void
  /** Id of the shown thread; creates it when the panel shows a draft. */
  ensureThread: () => Promise<string>
}

/** The answer is stored a moment after the turn ends: re-read the counts only then. */
const REFRESH_AFTER_TURN_MS = 400

/**
 * @param conversationId the open chat
 * @param showPanel brings the thread tab of the dock to the front
 */
export function useSideThreads(conversationId: string, showPanel: () => void): SideThreadsApi {
  const { sideThreads } = useData()
  const { threads: shellList, refreshThreads } = useShellActions()
  const [threads, setThreads] = useState<SideThreadSummary[]>([])
  const [target, setTarget] = useState<SideThreadTarget | null>(null)
  const [focusKey, setFocusKey] = useState(0)
  // Bumped by every load and creation: an older list that answers late must not undo a newer one.
  const versionRef = useRef(0)

  const show = useCallback(
    (next: SideThreadTarget) => {
      setTarget(next)
      setFocusKey((k) => k + 1)
      showPanel()
    },
    [showPanel],
  )

  // `/c/{parent}?thread={id}` (the link back from a thread page) opens that thread, once: closing the
  // panel must not bring it back at the next reload of the list.
  const wanted = useSearchParams().get('thread')
  const handledRef = useRef<string | null>(null)

  useEffect(() => {
    const version = ++versionRef.current
    void sideThreads
      .list(conversationId)
      .then((rows) => {
        if (version !== versionRef.current) return
        setThreads(rows)
        const linked = wanted && handledRef.current !== wanted ? rows.find((r) => r.id === wanted) : undefined
        if (linked) {
          handledRef.current = wanted
          show({ kind: 'thread', thread: linked })
          return
        }
        // Keep the shown thread up to date; a thread deleted from the sidebar leaves the panel.
        setTarget((prev) => {
          if (prev?.kind !== 'thread') return prev
          const fresh = rows.find((r) => r.id === prev.thread.id)
          return fresh ? { kind: 'thread', thread: fresh } : null
        })
      })
      .catch((err) => console.error('Error loading side threads:', err))
    // `shellList` is the signal that something was created, renamed or deleted.
  }, [conversationId, sideThreads, wanted, show, shellList])

  // Threads answering right now, as a string so the snapshot only changes when the set does. Read from
  // the store and not from the panel, because a thread keeps answering with the panel closed.
  const running = useSyncExternalStore(subscribeTurns, () =>
    threads
      .filter((th) => getTurn(th.id)?.status === 'running')
      .map((th) => th.id)
      .join(' '),
  )
  const previousRunning = useRef('')
  useEffect(() => {
    const ended = previousRunning.current.split(' ').some((id) => id && !running.split(' ').includes(id))
    previousRunning.current = running
    if (ended) window.setTimeout(() => void refreshThreads(), REFRESH_AFTER_TURN_MS)
  }, [running, refreshThreads])

  const openThread = useCallback(
    (threadId: string) => {
      const thread = threads.find((th) => th.id === threadId)
      if (thread) show({ kind: 'thread', thread })
    },
    [threads, show],
  )

  const openSelection = useCallback<SideThreadsApi['openSelection']>(
    ({ messageId, anchor, truncated }) => {
      const existing = threads.find((th) => th.parent_message_id === messageId && th.anchor.quote === anchor.quote)
      show(existing ? { kind: 'thread', thread: existing } : { kind: 'draft', messageId, anchor, truncated })
    },
    [threads, show],
  )

  const ensureThread = useCallback(async () => {
    if (!target) throw new Error('no side thread selected')
    if (target.kind === 'thread') return target.thread.id
    const created = await sideThreads.create({
      conversationId,
      parentMessageId: target.messageId,
      anchor: target.anchor,
    })
    versionRef.current += 1
    setThreads((prev) => (prev.some((th) => th.id === created.id) ? prev : [...prev, created]))
    // Only if the draft is still on screen: meanwhile the user may have opened another thread.
    setTarget((prev) => (prev === target ? { kind: 'thread', thread: created } : prev))
    // The sidebar counts the threads of every chat.
    void refreshThreads()
    return created.id
  }, [conversationId, sideThreads, target, refreshThreads])

  const byMessage = useMemo(() => {
    const map = new Map<string, SideThreadSummary[]>()
    for (const th of threads) map.set(th.parent_message_id, [...(map.get(th.parent_message_id) ?? []), th])
    return map
  }, [threads])

  return useMemo(
    () => ({ threads, byMessage, target, focusKey, openThread, openSelection, ensureThread }),
    [threads, byMessage, target, focusKey, openThread, openSelection, ensureThread],
  )
}
