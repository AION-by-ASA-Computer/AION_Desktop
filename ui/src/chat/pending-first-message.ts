/**
 * Hand-off of a chat's first message from another screen to the chat view.
 *
 * Role: the project page has its own "start a chat" box. On send it creates the project chat
 * (`projects.createConversation`), parks the text here under the new chat id and navigates to
 * `/c/<id>`; `ChatView` then takes the text once the empty chat is ready and sends it as a normal
 * turn, so the turn runs with the chat's composer settings, model and agent. Same idea as the vendor
 * `lib/chat/pending-first-message.ts`, reduced to text (the desktop launcher has no attachments).
 *
 * Kept in `sessionStorage`, not in memory: it survives the dev-mode double mount and a reload of the
 * window between the two screens, and it never outlives the window. Taking the message removes it,
 * so it is sent at most once.
 */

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
