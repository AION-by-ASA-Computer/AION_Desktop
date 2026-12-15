/**
 * Port `sideThreads`: side threads opened from a passage of an assistant message.
 *
 * Role: replaces the vendor `listSideThreads` / `createSideThread`. A side thread is a child
 * conversation (`parent_conversation_id`) whose messages are read through the `conversations`
 * port. Whether pi can run one is still open: see docs/ui-dock-feasibility.md. Until then no
 * adapter implements this port (the Side thread tab stays out of v1).
 * Interfaces only: no behaviour here.
 */
import type { SideThreadAnchor, SideThreadSummary } from '@/domain/entities'

/** Port `sideThreads`. */
export interface SideThreadsPort {
  /** Side threads opened from a chat (all its messages). */
  list(conversationId: string): Promise<SideThreadSummary[]>
  /** Open a new side thread anchored to a quote of an assistant message. */
  create(input: {
    conversationId: string
    parentMessageId: string
    anchor: SideThreadAnchor
    /** First user question of the thread. */
    message: string
  }): Promise<SideThreadSummary>
}
