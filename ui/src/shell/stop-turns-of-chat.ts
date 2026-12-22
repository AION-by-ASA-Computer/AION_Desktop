/**
 * Stops the turns that a chat deletion would leave running.
 *
 * Deleting a chat also deletes its branches and side threads, and any of them may be answering at
 * that moment. The pi adapter stores the answer when the turn ends, and storing a message creates
 * the conversation when it is missing: without this step a deleted chat would come back, empty of
 * everything but its last answer. Used by `useConversationThreads` before it deletes.
 */
import { getTurn, runningConversationIds, stopStoredTurn, subscribeTurns } from '@/chat/turn-store'
import type { ChatPort } from '@/data/chat'
import type { ConversationsPort } from '@/data/conversations'

/** Longest wait for a stopped turn. pi settles in well under a second; a hung one must not block the user. */
const SETTLE_TIMEOUT_MS = 5000

/** Resolves when the turn of `id` is over (its messages are stored by then), or after the timeout. */
function settled(id: string): Promise<void> {
  return new Promise((resolve) => {
    let unsubscribe = () => {}
    const timer = setTimeout(done, SETTLE_TIMEOUT_MS)
    function done() {
      clearTimeout(timer)
      unsubscribe()
      resolve()
    }
    const check = () => {
      if (getTurn(id)?.status !== 'running') done()
    }
    unsubscribe = subscribeTurns(check)
    check()
  })
}

/** True when `id` is `rootId`, or a branch or thread below it. */
async function isBelow(conversations: ConversationsPort, id: string, rootId: string): Promise<boolean> {
  // `seen` guards against a malformed cycle in stored data.
  const seen = new Set<string>()
  let current: string | null | undefined = id
  while (current && !seen.has(current)) {
    if (current === rootId) return true
    seen.add(current)
    const chat: Awaited<ReturnType<ConversationsPort['get']>> = await conversations.get(current).catch(() => null)
    current = chat?.parent_conversation_id ?? chat?.forked_from_id
  }
  return false
}

/**
 * Stop every running turn of `rootId` and of the chats deleted with it, and wait until they have
 * stored their last message. Walks up from the running turns (a handful at most) instead of listing
 * the whole subtree. Never throws: the deletion goes on in any case.
 */
export async function stopTurnsOfChat(
  chat: ChatPort,
  conversations: ConversationsPort,
  rootId: string,
): Promise<void> {
  await Promise.all(
    runningConversationIds().map(async (id) => {
      if (!(await isBelow(conversations, id, rootId))) return
      await stopStoredTurn(chat, id).catch(() => undefined)
      await settled(id)
    }),
  )
}
