/**
 * `chat` port over several pi processes ("lanes"): decides which pi serves which conversation.
 *
 * Role: a pi process runs one turn at a time, but several chats, and the side threads of a chat, must
 * be able to answer together. The shell therefore owns the `main` pi and a few `side-N` ones
 * (`src-tauri/src/lane.rs`). This module builds one single-process chat adapter (`chat.ts`) per lane
 * and routes every call of the port to the right one:
 *  - a normal chat prefers `main`, so using one chat at a time never starts another process; while
 *    `main` is answering another chat it takes a side lane;
 *  - a side thread (a conversation with a parent) uses a side lane only, also when it is open as a
 *    page: `main` stays free for the chat the thread was opened from.
 * Chats and threads share the side lanes: with none free the turn is refused, not queued.
 *
 * INVARIANT, one conversation is open in one lane only: pi keeps the open session in memory and the
 * session sync does not reopen a file pi already holds. If a chat ran on lane A, then on B, then on
 * A again, A would continue from a stale copy and lose the turn of B. So a conversation stays bound to
 * its lane until that lane is given to another one; at that point the lane opens another file, and a
 * later return reopens the conversation from disk.
 *
 * Used by: the composition root (`data/index.ts`).
 */
import type { ChatPort, RunTurnInput } from '@/data/chat'
import type { ConversationsPort } from '@/data/conversations'
import type { ChatChunk } from '@/domain/sse/types'
import { t as defaultTranslate } from '@/i18n/i18n-store'
import { markLaneStreaming } from '@/lib/stream-activity'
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

/** A lane in service: `main` from the start, a side lane from its first use. */
interface LaneSlot {
  /** Name of the lane, as the shell knows it (`Lane::id` in lane.rs). */
  lane: 'main' | SideLane
  chat: ChatPort
  /** Conversation whose session this pi holds (see the invariant in the module header); null = none yet. */
  conversationId: string | null
  /** Turns and plan commands in progress; a slot in use is never given to another conversation. */
  inUse: number
  /** Turns only: while there is one the lane is marked as streaming (`lib/stream-activity.ts`). */
  turns: number
  /** Order of last use, to give away the lane that has been idle the longest. */
  lastUsed: number
}

/** Internal error code of a call that found every lane working. */
const LANES_BUSY = 'lanes_busy'

/** Create the routing `chat` port. One instance per app: it owns the conversation-to-lane bindings. */
export function createLaneChat(deps: LaneChatDeps): ChatPort {
  const { createSide, conversations } = deps
  const lanes = deps.lanes ?? SIDE_LANES
  const translate = deps.translate ?? defaultTranslate

  const main: LaneSlot = { lane: 'main', chat: deps.main, conversationId: null, inUse: 0, turns: 0, lastUsed: 0 }
  const sides = new Map<SideLane, LaneSlot>()
  /** Turns whose lane is still being looked up, so that a stop in that short window is not lost. */
  const starting = new Map<string, AbortController>()
  let clock = 0

  /** Every lane in service, `main` first. */
  const slots = () => [main, ...sides.values()]

  /** Slot bound to a conversation, if it has one. */
  const boundSlot = (conversationId: string) => slots().find((s) => s.conversationId === conversationId)

  /** Side lane never used so far, if any. */
  const unusedLane = () => lanes.find((lane) => !sides.has(lane))

  /** Side lane at rest that has been idle the longest, if any. */
  const idleSide = () => [...sides.values()].filter((s) => s.inUse === 0).sort((a, b) => a.lastUsed - b.lastUsed)[0]

  /**
   * Slot for a conversation: the one it is bound to, else `main` (normal chats only), else a side lane
   * never used, else the one idle the longest.
   * Synchronous on purpose: choosing and marking the slot must not be interleaved with another turn.
   *
   * A bound slot is returned even when it is in use: it can only be busy with this same conversation,
   * and its adapter then refuses the second turn ("already answering").
   *
   * @returns null when every lane this conversation may use is working for another one
   */
  function claimSlot(conversationId: string, isThread: boolean): LaneSlot | null {
    let slot = boundSlot(conversationId)
    if (!slot) {
      const unused = unusedLane()
      if (!isThread && main.inUse === 0) {
        slot = main
      } else if (unused) {
        slot = { lane: unused, chat: createSide(unused), conversationId, inUse: 0, turns: 0, lastUsed: 0 }
        sides.set(unused, slot)
      } else {
        slot = idleSide()
        if (!slot) return null
      }
      slot.conversationId = conversationId
    }
    clock += 1
    slot.lastUsed = clock
    slot.inUse += 1
    return slot
  }

  /** A failed lookup counts as a normal chat: the turn then starts and reports the real problem. */
  async function isSideThread(conversationId: string): Promise<boolean> {
    // Already bound: `claimSlot` returns that lane whatever the kind, so the lookup is not needed.
    if (boundSlot(conversationId)) return false
    const conversation = await conversations.get(conversationId).catch(() => null)
    return Boolean(conversation?.parent_conversation_id)
  }

  /**
   * Run `task` on the lane that serves the conversation, keeping it reserved meanwhile.
   *
   * @throws `lanes_busy` when no lane is free
   */
  async function withLane<T>(conversationId: string, task: (slot: LaneSlot) => Promise<T>): Promise<T> {
    const slot = claimSlot(conversationId, await isSideThread(conversationId))
    if (!slot) throw new Error(LANES_BUSY)
    try {
      return await task(slot)
    } finally {
      slot.inUse -= 1
    }
  }

  /**
   * Count a turn that starts (`1`) or ends (`-1`) on a lane and publish whether the lane is working.
   * Counted, because a second turn of the same chat is refused by the adapter and must not clear the
   * mark of the first one.
   */
  function countTurn(slot: LaneSlot, change: 1 | -1) {
    slot.turns += change
    markLaneStreaming(slot.lane, slot.turns > 0)
  }

  const isLanesBusy = (err: unknown) => err instanceof Error && err.message === LANES_BUSY

  /** What the user reads when no lane is free; the number counts `main` too. */
  const allBusyText = () => translate('desktop.chat.allBusy', { n: lanes.length + 1 })

  /** Adapters created so far, `main` first. */
  const chats = () => slots().map((s) => s.chat)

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
          await withLane(conversationId, async (slot) => {
            const { chat } = slot
            countTurn(slot, 1)
            try {
              const stream = chat.runTurn(input, abort.signal)
              if (starting.get(conversationId) === abort) starting.delete(conversationId)
              // Already stopped during the lookup: the adapter only listens for a later abort.
              if (abort.signal.aborted) void chat.stop(conversationId)
              // Read to the end even if the consumer left, so the lane is released only when pi has
              // settled and the partial answer is stored.
              for await (const chunk of stream) channel.push(chunk)
            } finally {
              countTurn(slot, -1)
            }
          })
        } catch (err) {
          channel.push({
            type: 'error',
            content: isLanesBusy(err) ? allBusyText() : String(err instanceof Error ? err.message : err),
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
      const chat = chats().find((c) => c.isStreaming(conversationId)) ?? (boundSlot(conversationId) ?? main).chat
      return chat.answerElicitation(conversationId, elicitationId, answer)
    },

    async planCommand(conversationId, cmd) {
      try {
        return await withLane(conversationId, ({ chat }) => chat.planCommand(conversationId, cmd))
      } catch (err) {
        // Same code as a pi that is answering: to the plan panel both mean "wait, then try again".
        throw isLanesBusy(err) ? new Error('plan_busy') : err
      }
    },

    async busyReason(conversationId) {
      const bound = conversationId === undefined ? undefined : boundSlot(conversationId)
      if (bound) return conversationId === undefined ? null : bound.chat.busyReason(conversationId)
      const isThread = conversationId !== undefined && (await isSideThread(conversationId))
      const free = (!isThread && main.inUse === 0) || unusedLane() !== undefined || idleSide() !== undefined
      return free ? null : allBusyText()
    },

    isStreaming: (conversationId) => chats().some((chat) => chat.isStreaming(conversationId)),

    activeConversationIds: () => chats().flatMap((chat) => chat.activeConversationIds()),
  }
}
