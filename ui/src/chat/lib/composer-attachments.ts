/**
 * Pure state helpers for the files attached in the composer.
 *
 * Role: two kinds of attachment travel with a turn.
 * - Images: pi's RPC takes them inline (`prompt.images`, base64), so the browser reads them to
 *   base64 (progress ring while reading). In the Tauri shell they are ALSO uploaded to the chat
 *   folder so the thumbnail/preview survives a restart.
 * - Text and code files: pi cannot take them inline, so they are UPLOADED to the chat folder
 *   (`files.upload`, progress ring = upload progress) and the chat adapter tells the agent their
 *   relative paths so it reads them with its `read` tool (pi's cwd is that folder).
 * - PDF, Word, Excel and PowerPoint: uploaded like text files; the shell converts them to a Markdown sidecar on upload and the
 *   reference carries its path (`text_path`), which is what the agent is told to read.
 * Old Office formats (`.doc`, `.xls`, `.ppt`) are refused with their own message: nothing converts them.
 * These functions hold the rules (what may be attached, how a file is processed, when sending is
 * blocked, what a turn gets) so they can be unit-tested without React, FileReader or IPC.
 * Used by: `useComposerAttachments`.
 */
import type { AttachmentRef } from '@/domain/entities'
import { isAttachableImage, isAttachableOffice, isAttachablePdf, isAttachableText, isUnreadableDocument } from '@/chat/lib/composer-settings'

/** A file picked in the composer, from "reading" to "ready" (or failed). */
export type PendingAttachment = {
  id: string
  file: { name: string; type: string; size: number }
  /** `reading` while the bytes are read or uploaded; `done` once the file is ready for the turn. */
  status: 'reading' | 'done' | 'error'
  /** 0-100 read/upload progress for the ring. */
  progress: number
  /** Base64 payload without the data-URL prefix (images only, set when `done`). */
  data?: string
  /** Where the file was stored in the chat folder (set when uploaded); its path is what the agent reads. */
  ref?: AttachmentRef
  /** Which step failed, to pick the message (`upload` = the chat folder could not store it). */
  error?: 'read' | 'upload'
}

/** Whether a picked file is sent to the model inline (image) instead of through the chat folder. */
export function isImageFile(file: { type: string }): boolean {
  return /^image\//i.test(file.type)
}

/** How many picked files were refused, by reason (each reason has its own message). */
export type RejectedCounts = {
  /** Unknown type or over the size cap. */
  unsupported: number
  /** Old Office formats, which cannot be converted to text. */
  notReadable: number
}

/** Split picked files into the ones that can be attached and the refused ones, counted by reason. */
export function partitionAttachable<T extends { name: string; type: string; size: number }>(
  files: T[],
): { accepted: T[]; rejected: RejectedCounts } {
  const accepted: T[] = []
  const rejected: RejectedCounts = { unsupported: 0, notReadable: 0 }
  for (const f of files) {
    if (isAttachableImage(f) || isAttachableText(f) || isAttachablePdf(f) || isAttachableOffice(f)) accepted.push(f)
    else if (isUnreadableDocument(f)) rejected.notReadable += 1
    else rejected.unsupported += 1
  }
  return { accepted, rejected }
}

/** Collaborators of {@link processAttachment}; the hook wires them to FileReader and the files port. */
export interface AttachmentIO {
  /** Read the file as base64 (no data-URL prefix), reporting 0-100 progress. */
  readBase64(file: File, onProgress: (percent: number) => void): Promise<string>
  /** Store the file in the chat folder, reporting the 0..1 fraction sent. */
  upload(file: File, onProgress: (fraction: number) => void): Promise<AttachmentRef>
  /**
   * Also upload images (shell: yes, so the preview survives a restart). Without the shell the
   * in-memory store gets the image bytes from the chat adapter's `recordUpload` mirror instead.
   */
  persistImages: boolean
}

/**
 * Run one file through its pipeline and return the final state to patch onto the item.
 * Images: read to base64, then (shell) upload. Text: upload only. Never throws: a failure becomes
 * `status: 'error'` with the failing step, so the chip shows the retry button.
 */
export async function processAttachment(
  file: File,
  io: AttachmentIO,
  onProgress: (percent: number) => void,
): Promise<Partial<PendingAttachment>> {
  let step: 'read' | 'upload' = 'read'
  try {
    if (isImageFile(file)) {
      const data = await io.readBase64(file, onProgress)
      if (!io.persistImages) return { status: 'done', progress: 100, data }
      step = 'upload'
      const ref = await io.upload(file, () => {})
      return { status: 'done', progress: 100, data, ref }
    }
    step = 'upload'
    const ref = await io.upload(file, (fraction) => onProgress(Math.round(fraction * 100)))
    return { status: 'done', progress: 100, ref }
  } catch {
    return { status: 'error', error: step }
  }
}

/** Sending waits for files still being read (a half-read image would be silently dropped). */
export function sendBlockedByAttachments(items: PendingAttachment[]): boolean {
  return items.some((i) => i.status === 'reading')
}

/**
 * What the turn receives from the ready attachments: the chips stored on the user message and the
 * image bytes for pi. Failed/unfinished items are skipped.
 *
 * Ordering contract: images come FIRST so `images[i]` pairs with `attachments[i]` (the chat
 * adapter mirrors those bytes into the in-memory files store by index); files without inline bytes
 * (text) follow and are only cited in the prompt.
 */
export function toTurnAttachments(items: PendingAttachment[]): {
  attachments: AttachmentRef[]
  images: { data: string; mimeType: string }[]
} {
  const ready = items.filter((i) => i.status === 'done')
  const inline = ready.filter((i) => i.data)
  const stored = ready.filter((i) => !i.data && i.ref)
  const toRef = (i: PendingAttachment): AttachmentRef =>
    // The path the files adapter returned is the truth (`uploads/<uuid>/<name>` in the shell). The
    // fallback is the in-memory image case, where nothing was uploaded and the item id stands in
    // for the upload id (docs/piano-fase-5-dock.md T2).
    i.ref ?? { relative_path: `uploads/${i.id}/${i.file.name}`, original_name: i.file.name, mime: i.file.type }
  return {
    attachments: [...inline, ...stored].map(toRef),
    images: inline.map((i) => ({ data: i.data as string, mimeType: i.file.type })),
  }
}

/** Strip the `data:<mime>;base64,` prefix of a FileReader result. */
export function base64FromDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',')
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
}
