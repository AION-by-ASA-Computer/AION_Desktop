/**
 * Worker that lays out an exported chat: `render.ts` can take seconds on a long chat, and in the page it would
 * freeze the window. One message in ({@link RenderInput}), one out ({@link PdfWorkerReply}); the caller then
 * stops the worker.
 * Used by: `exporter.ts`.
 */
import { renderChatPdf, type RenderInput } from './render'

/** The bytes of the PDF, or why there are none. */
export type PdfWorkerReply = { bytes: Uint8Array<ArrayBuffer> } | { error: string }

/** The worker's own side of the channel. The project compiles with the types of a page, where `self` is a window. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RenderInput>) => void) | null
  postMessage(reply: PdfWorkerReply, transfer?: Transferable[]): void
}

scope.onmessage = async (event) => {
  try {
    const bytes = await renderChatPdf(event.data)
    scope.postMessage({ bytes }, [bytes.buffer])
  } catch (e) {
    scope.postMessage({ error: e instanceof Error ? e.message : String(e) })
  }
}
