/**
 * `chat` port over several pi processes ("lanes"): decides which pi serves which conversation.
 *
 * Role: a pi process runs one turn at a time, but a side thread must be able to answer while its
 * parent chat is still answering. The shell therefore owns the `main` pi and a few `side-N` ones
 * (`src-tauri/src/lane.rs`). This module builds one single-process chat adapter (`chat.ts`) per lane
 * and routes every call of the port to the right one:
 *  - a normal chat always uses `main`, so chats behave as they did with one process;
 *  - a side thread (a conversation with a parent) uses a side lane, also when it is open as a page.
 *
 * INVARIANT, one conversation is open in one lane only: pi keeps the open session in memory and the
 * session sync does not reopen a file pi already holds. If a thread ran on lane A, then on B, then on
 * A again, A would continue from a stale copy and lose the turn of B. So a thread stays bound to its
 * lane until that lane is given to another thread; at that point the lane opens another file, and a
 * later return reopens the thread from disk.
 *
 * Used by: the composition root (`data/index.ts`).
 */
import type { ChatPort, RunTurnInput } from '@/data/chat'
import type { ConversationsPort } from '@/data/conversations'
import type { ChatChunk } from '@/domain/sse/types'
import { t as defaultTranslate } from '@/i18n/i18n-store'
import { createChannel } from './channel'
import { SIDE_LANES, type SideLane } from './client'

/** Dependencies of {@link createLaneChat}. */
export interface LaneChatDeps {
  /** Chat adapter of the `main` pi. */
  main: ChatPort
  /** Build the chat adapter of a side lane; called once per lane, on its first use. */
  createSide: (lane: SideLane) => ChatPort
  /** Tells a side thread (`parent_conversation_id`) from a normal chat. */
  conversations: Pick<ConversationsPort, 'get'>
  /** Side lanes available; injectable so a test can run with fewer. */
  lanes?: readonly SideLane[]
  /** Translates `desktop.chat.*` messages; defaults to the app's i18n store. */
  translate?: (key: string, vars?: Record<string, string | number>) => string
}

/** A side lane that has been used at least once. */
interface SideSlot {
  chat: ChatPort
  /** Thread whose session this pi holds (see the invariant in the module header). */
  conversationId: string
  /** Turns and plan commands in progress; a slot in use is never given to another thread. */
  inUse: number
  /** Order of last use, to give away the lane that has been idle the longest. */
  lastUsed: number
}

/** Create the routing `chat` port. One instance per app: it owns the thread-to-lane bindings. */
export function createLaneChat(deps: LaneChatDeps): ChatPort {
  const { main, createSide, conversations } = deps
  const lanes = deps.lanes ?? SIDE_LANES
  const translate = deps.translate ?? defaultTranslate

  const slots = new Map<SideLane, SideSlot>()
  /** Turns whose lane is still being looked up, so that a stop in that short window is not lost. */
  const starting = new Map<string, AbortController>()
  let clock = 0

  /** Slot bound to a thread, if it has one. */
  const boundSlot = (conversationId: string) => [...slots.values()].find((s) => s.conversationId === conversationId)

  /**
   * Slot for a thread: the one it is bound to, else a lane never used, else the one idle the longest.
   * Synchronous on purpose: choosing and marking the slot must not be interleaved with another turn.
   *
   * @returns null when every lane is working for another thread
   */
  function claimSlot(conversationId: string): SideSlot | null {
    let slot = boundSlot(conversationId)
    if (!slot) {
      const unused = lanes.find((lane) => !slots.has(lane))
      if (unused) {
        slot = { chat: createSide(unused), conversationId, inUse: 0, lastUsed: 0 }
        slots.set(unused, slot)
      } else {
        slot = [...slots.values()].filter((s) => s.inUse === 0).sort((a, b) => a.lastUsed - b.lastUsed)[0]
        if (!slot) return null
        slot.conversationId = conversationId
      }
    }
    clock += 1
    slot.lastUsed = clock
    slot.inUse += 1
    return slot
  }

  /** A failed lookup counts as a normal chat: `main` always exists and reports the real problem. */
  async function isSideThread(conversationId: string): Promise<boolean> {
    if (boundSlot(conversationId)) return true
    const conversation = await conversations.get(conversationId).catch(() => null)
    return Boolean(conversation?.parent_conversation_id)
  }

  /**
   * Run `task` on the adapter that serves the conversation, keeping its lane reserved meanwhile.
   *
   * @throws `threads_busy` when it is a thread and no side lane is free
   */
  async function withLane<T>(conversationId: string, task: (chat: ChatPort) => Promise<T>): Promise<T> {
    if (!(await isSideThread(conversationId))) return task(main)
    const slot = claimSlot(conversationId)
    if (!slot) throw new Error('threads_busy')
    try {
      return await task(slot.chat)
    } finally {
      slot.inUse -= 1
    }
  }

  /** Adapters created so far, `main` first. */
  const chats = () => [main, ...[...slots.values()].map((s) => s.chat)]

  return {
    runTurn(input: RunTurnInput, signal?: AbortSignal) {
      const { conversationId } = input
      const channel = createChannel<ChatChunk>()
      // One controller for the three ways to stop: the caller's signal, a consumer that left the
      // loop, and `stop()` before the lane is known.
      const abort = new AbortController()
      if (signal?.aborted) abort.abort()
      signal?.addEventListener('abort', () => abort.abort(), { once: true })
      starting.set(conversationId, abort)

      void (async () => {
        try {
          await withLane(conversationId, async (chat) => {
            const stream = chat.runTurn(input, abort.signal)
            if (starting.get(conversationId) === abort) starting.delete(conversationId)
            // Already stopped during the lookup: the adapter only listens for a later abort.
            if (abort.signal.aborted) void chat.stop(conversationId)
            // Read to the end even if the consumer left, so the lane is released only when pi has
            // settled and the partial answer is stored.
            for await (const chunk of stream) channel.push(chunk)
          })
        } catch (err) {
          const busy = err instanceof Error && err.message === 'threads_busy'
          channel.push({
            type: 'error',
            content: busy ? translate('desktop.chat.threadsBusy', { n: lanes.length }) : String(err instanceof Error ? err.message : err),
          })
          channel.push({ type: 'final' })
        } finally {
          if (starting.get(conversationId) === abort) starting.delete(conversationId)
          channel.close()
        }
      })()

      return channel.iterable(() => abort.abort())
    },

    async stop(conversationId) {
      if (conversationId === undefined) starting.forEach((abort) => abort.abort())
      else starting.get(conversationId)?.abort()
      await Promise.all(chats().map((chat) => chat.stop(conversationId)))
    },

    answerElicitation(conversationId, elicitationId, answer) {
      // The question came from the pi that is running the turn, and only that one can take the answer.
      const chat = chats().find((c) => c.isStreaming(conversationId)) ?? boundSlot(conversationId)?.chat ?? main
      return chat.answerElicitation(conversationId, elicitationId, answer)
    },

    planCommand: (conversationId, cmd) => withLane(conversationId, (chat) => chat.planCommand(conversationId, cmd)),

    isStreaming: (conversationId) => chats().some((chat) => chat.isStreaming(conversationId)),

    activeConversationIds: () => chats().flatMap((chat) => chat.activeConversationIds()),
  }
}
