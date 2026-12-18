/**
 * Hand-off of a chat's first message from another screen to the chat view.
 *
 * Role: the project page has its own "start a chat" box. On send it creates the project chat
 * (`projects.createConversation`), parks the text here under the new chat id and navigates to
 * `/c/<id>`; `ChatView` then takes the text once the empty chat is ready and sends it as a normal
 * turn, so the turn runs with the chat's composer settings, model and agent. Same idea as the vendor
 * `lib/chat/pending-first-message.ts`. The attachments the user added in the project composer travel
 * alongside the text under a second key (`setPendingFirstAttachments`).
 *
 * Kept in `sessionStorage`, not in memory: it survives the dev-mode double mount and a reload of the
 * window between the two screens, and it never outlives the window. Taking the message removes it,
 * so it is sent at most once.
 */
import type { AttachmentRef } from '@/domain/entities'

/** Storage key of the pending message of chat `id`. */
const keyOf = (id: string) => `aion-pending-first-message:${id}`

/** Parks `text` as the first message of chat `id` (overwrites a previous one). */
export function setPendingFirstMessage(id: string, text: string): void {
  try {
    sessionStorage.setItem(keyOf(id), text)
  } catch {
    // Storage unavailable (private mode quota): the chat simply opens empty, the text is lost.
  }
}

/** Removes and returns the pending first message of chat `id`, or null when there is none. */
export function takePendingFirstMessage(id: string): string | null {
  try {
    const text = sessionStorage.getItem(keyOf(id))
    if (text !== null) sessionStorage.removeItem(keyOf(id))
    return text
  } catch {
    return null
  }
}

/** Whether chat `id` has a first message waiting (read-only: the message stays parked). */
export function hasPendingFirstMessage(id: string): boolean {
  try {
    return sessionStorage.getItem(keyOf(id)) !== null
  } catch {
    return false
  }
}

/** Attachments (chips + inline image bytes) of the parked first message, as `toTurnAttachments` returns. */
export type PendingFirstAttachments = {
  attachments: AttachmentRef[]
  images: { data: string; mimeType: string }[]
}

/** Storage key of the parked attachments of chat `id`. */
const attachmentsKeyOf = (id: string) => `aion-pending-first-attachments:${id}`

/**
 * Parks the attachments of the first message of chat `id`. Nothing is stored when there are none. Big
 * images may exceed the storage quota: the message is then sent without them rather than not at all.
 */
export function setPendingFirstAttachments(id: string, value: PendingFirstAttachments): void {
  if (value.attachments.length === 0 && value.images.length === 0) return
  try {
    sessionStorage.setItem(attachmentsKeyOf(id), JSON.stringify(value))
  } catch {
    // Quota or storage unavailable: the first message goes out without its attachments.
  }
}

/** Removes and returns the parked attachments of chat `id`, or null when there are none. */
export function takePendingFirstAttachments(id: string): PendingFirstAttachments | null {
  try {
    const raw = sessionStorage.getItem(attachmentsKeyOf(id))
    if (raw === null) return null
    sessionStorage.removeItem(attachmentsKeyOf(id))
    return JSON.parse(raw) as PendingFirstAttachments
  } catch {
    return null
  }
}
