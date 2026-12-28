/**
 * The chat view's message model and the mappers that build it from stored history and live turns.
 *
 * Role: `ChatMessage` is what the message list renders. It is a superset of the stored
 * `ChatHistoryMessage` (adds web-source cards, the "reasoning unavailable" hint, the turn duration
 * and the generated files). Everything here is pure so it can be unit-tested without React.
 * Derived from the types/helpers inside the vendor `components/chat/ChatWorkspace.tsx` (commit
 * c860fcd, Apache-2.0); the plan/memorization parts are gone because the desktop does not have them.
 * Used by: `useConversation`, `ChatView`, `MessageList`.
 */
import type { AttachmentRef, ChatHistoryArtifact, ChatHistoryMessage, ChatHistoryStep, MessageBranchInfo } from '@/domain/entities'
import { formatTextWithCitations as formatCitationMarkers } from '@/domain/sse/citations'
import { segmentsForMessage } from '@/domain/sse/reducer'
import type { TurnSegment, TurnState, WebSourceCard } from '@/domain/sse/types'
import { webSearchSourceRows } from '@/domain/sse/webToolParse'
import type { MessageRating } from '@/lib/message-feedback'

/** An artifact streamed during the current turn (not yet a stored file). */
export type LiveArtifactMessage = {
  id: string
  title: string
  artType: string
  buffer: string
  savedPath?: string
  execution?: string
}

/** Artifact of a message: stored (history) or live (streaming). */
export type ChatMessageArtifact = ChatHistoryArtifact | LiveArtifactMessage

/** One message of the transcript as the UI renders it. */
export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'internal'
  content: string
  /** Files attached to a user message (chips under the bubble). */
  attachments?: AttachmentRef[]
  reasoning?: string
  steps?: ChatHistoryStep[]
  artifacts?: ChatMessageArtifact[]
  /** Thinking was on but the model sent no reasoning (shown as a small note). */
  reasoningUnavailable?: boolean
  webSources?: WebSourceCard[]
  /** Interleaved text/reasoning/tool segments (preferred over the flat fields for display). */
  segments?: TurnSegment[]
  rating?: MessageRating | null
  feedbackComment?: string | null
  /** Archived by compaction: still visible, excluded from the model context. */
  archived?: boolean
  createdAt?: string
  completedAt?: string
  durationMs?: number
  generatedFiles?: { rp: string; label: string }[]
  /** For the documents applied in this turn, by `AppliedDocument.id`: the chat file that shows their content. */
  documentPreviews?: Record<string, DocumentPreview>
  branches?: MessageBranchInfo
}

/** A chat file with the content of an applied document (see `turn-output-files.ts`). */
export interface DocumentPreview {
  /** Chat-relative path (`workspace/...`). */
  rp: string
  /** It is the document itself, not the generated file it was copied from: it follows later changes. */
  isDocument: boolean
}

/** Narrow check: live artifacts carry their `buffer`, stored ones a `storage_key`. */
export function isLiveArtifact(value: ChatMessageArtifact): value is LiveArtifactMessage {
  return 'buffer' in value
}

/** Stored role → UI role (anything that is not user/internal renders as an assistant message). */
function historyMessageRole(role: string): ChatMessage['role'] {
  return role === 'user' ? 'user' : role === 'internal' ? 'internal' : 'assistant'
}

/**
 * Collect the web-source cards of a stored message from its `web_search` tool steps, de-duplicated
 * by URL, so the "sources" bar also shows after a reload.
 */
function webSourcesFromSteps(steps: ChatHistoryStep[] | undefined): WebSourceCard[] | undefined {
  if (!steps) return undefined
  let cards: WebSourceCard[] | undefined
  for (const step of steps) {
    if (step.name !== 'web_search' || !step.output) continue
    const rows = webSearchSourceRows(step.output)
    if (rows.length === 0) continue
    cards = cards || []
    const seen = new Set(cards.map((c) => c.url))
    let index = cards.length
    for (const row of rows) {
      const url = row.url.trim()
      if (!url || seen.has(url)) continue
      seen.add(url)
      index += 1
      cards.push({ index, title: row.title.slice(0, 500), url, provider: row.provider })
    }
  }
  return cards
}

/**
 * Map a stored message to the UI model.
 *
 * @param m stored message as returned by `conversations.history`
 * @param ratings local thumbs up/down (ratings are kept in localStorage on the desktop)
 */
export function historyMessageFromApi(
  m: ChatHistoryMessage,
  ratings: Record<string, MessageRating> = {},
): ChatMessage {
  return {
    id: m.id,
    role: historyMessageRole(m.role),
    content: m.content,
    reasoning: m.reasoning,
    steps: m.steps,
    artifacts: m.artifacts,
    webSources: webSourcesFromSteps(m.steps),
    segments: m.timeline && m.timeline.length > 0 ? m.timeline : undefined,
    rating: m.rating === 1 || m.rating === -1 ? m.rating : (ratings[m.id] ?? null),
    feedbackComment: m.feedback_comment,
    archived: Boolean(m.archived),
    createdAt: m.created_at,
    // A stored assistant message is written when its turn settles, so its time is the end time.
    completedAt: m.role === 'assistant' ? m.created_at : undefined,
    branches: m.branches,
    attachments: m.attachments,
  }
}

/** Tool steps of a live turn in the legacy `ChatHistoryStep` shape (used by copy/regenerate paths). */
export function turnSteps(state: TurnState): ChatHistoryStep[] {
  return state.toolOrder
    .map((id) => state.toolSteps[id])
    .filter(Boolean)
    .map((s) => ({
      id: s.id,
      name: s.name,
      type: 'tool',
      input: typeof s.input === 'string' ? s.input : JSON.stringify(s.input ?? {}),
      output: s.output,
      is_error: Boolean(s.isError),
      created_at: new Date().toISOString(),
    }))
}

/** Artifacts of a live turn in the message shape. */
export function turnArtifacts(state: TurnState): LiveArtifactMessage[] {
  return state.artifactOrder
    .map((id) => state.artifacts[id])
    .filter(Boolean)
    .map((a) => ({
      id: a.id,
      title: a.title || a.id,
      artType: a.artType,
      buffer: a.buffer,
      savedPath: a.savedPath,
      execution: a.execution,
    }))
}

/** Citation markers `[1]` → anchors that link to the sources bar (scoped by message id). */
export function formatTextWithCitations(text: string, messageId?: string): string {
  return formatCitationMarkers(text, messageId)
}

/**
 * Segments the timeline renders for a stored message: the saved interleaved timeline when there is
 * one, otherwise rebuilt from the flat fields (older messages without a timeline).
 */
export function displaySegments(m: ChatMessage): TurnSegment[] {
  return segmentsForMessage({
    segments: m.segments,
    reasoning: m.reasoning,
    content: m.content,
    steps: m.steps,
    artifacts: m.artifacts?.map((a) =>
      isLiveArtifact(a)
        ? { id: a.id, title: a.title, artType: a.artType, buffer: a.buffer, storage_key: a.savedPath }
        : {
            id: a.id,
            title: a.original_name || a.id,
            artType: a.mime || 'text',
            buffer: `[File: ${a.original_name || a.id}]`,
            storage_key: a.storage_key,
          },
    ),
  })
}
