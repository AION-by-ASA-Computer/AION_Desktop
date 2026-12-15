/**
 * Pure state helpers for the files attached in the composer.
 *
 * Role: pi's RPC accepts only images inline (`prompt.images`, base64) — there is no generic file
 * upload and no workspace files adapter yet — so the composer attaches images only: each picked
 * file is read into base64 in the browser (progress ring while reading), then travels with the
 * turn as `RunTurnInput.images` and is remembered as a chip (`attachments`) on the user message.
 * These functions hold the rules (what may be attached, when sending is blocked, what a turn gets)
 * so they can be unit-tested without React or FileReader. Used by: `useComposerAttachments`.
 */
import type { AttachmentRef } from '@/domain/entities'
import { isAttachableImage } from '@/chat/lib/composer-settings'

/** A file picked in the composer, from "reading" to "ready" (or failed). */
export type PendingAttachment = {
  id: string
  file: { name: string; type: string; size: number }
  /** `reading` while the browser loads the bytes; `done` once `data` is available. */
  status: 'reading' | 'done' | 'error'
  /** 0-100 read progress for the ring. */
  progress: number
  /** Base64 payload without the data-URL prefix (set when `done`). */
  data?: string
}

/** Split picked files into the ones that can be attached and the number that cannot. */
export function partitionAttachable<T extends { type: string; size: number }>(
  files: T[],
): { accepted: T[]; rejected: number } {
  const accepted = files.filter((f) => isAttachableImage(f))
  return { accepted, rejected: files.length - accepted.length }
}

/** Sending waits for files still being read (a half-read image would be silently dropped). */
export function sendBlockedByAttachments(items: PendingAttachment[]): boolean {
  return items.some((i) => i.status === 'reading')
}

/**
 * What the turn receives from the ready attachments: the chips stored on the user message and the
 * image bytes for pi. Failed/unfinished items are skipped.
 */
export function toTurnAttachments(items: PendingAttachment[]): {
  attachments: AttachmentRef[]
  images: { data: string; mimeType: string }[]
} {
  const ready = items.filter((i) => i.status === 'done' && i.data)
  return {
    // `uploads/<id>/<name>` is the dock-facing key: the files port lists `uploads/` rows by that
    // path (docs/piano-fase-5-dock.md T2). The bytes are not stored on disk yet — the memory files
    // adapter keeps them for the session, Phase 6 moves them to the Tauri files folder.
    attachments: ready.map((i) => ({
      relative_path: `uploads/${i.id}/${i.file.name}`,
      original_name: i.file.name,
      mime: i.file.type,
    })),
    // Index-aligned with `attachments`: the chat adapter uses this to mirror bytes into the files
    // port by the same index (see `createPiChat`).
    images: ready.map((i) => ({ data: i.data as string, mimeType: i.file.type })),
  }
}

/** Strip the `data:<mime>;base64,` prefix of a FileReader result. */
export function base64FromDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',')
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
}
