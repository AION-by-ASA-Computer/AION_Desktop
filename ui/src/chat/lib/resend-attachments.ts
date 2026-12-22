/**
 * Rebuilds what a turn needs from the attachments stored on a user message, to send it again.
 *
 * Role: resending ("reload") or regenerating must repeat the message as it was: chips AND the image
 * bytes pi takes inline. Only the references are stored, so image bytes are read back from the chat
 * folder through the `files` port. Pure apart from that port, so it is unit-tested without React.
 * Used by: `ChatView`.
 */
import type { FilesPort } from '@/data/files'
import type { AttachmentRef } from '@/domain/entities'

/** Bytes converted per `String.fromCharCode` call: a whole image at once overflows the call stack. */
const BASE64_CHUNK_BYTES = 0x8000

/** Base64 (no data-URL prefix) of raw bytes, the shape pi's `images` takes. */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK_BYTES))
  }
  return btoa(binary)
}

/**
 * The `attachments` / `images` of a repeated turn.
 *
 * @param conversationId chat whose folder holds the uploads
 * @param refs attachments of the stored user message (may be missing)
 * @param files the `files` port the image bytes are read from
 * @returns images first, so `images[i]` pairs with `attachments[i]` (contract of `toTurnAttachments`)
 * @throws when an image can no longer be read: sending without it would silently change the message
 */
export async function resendAttachments(
  conversationId: string,
  refs: AttachmentRef[] | undefined,
  files: Pick<FilesPort, 'readBytes'>,
): Promise<{ attachments: AttachmentRef[]; images: { data: string; mimeType: string }[] }> {
  const isImage = (ref: AttachmentRef) => /^image\//i.test(ref.mime ?? '')
  const all = refs ?? []
  const pictures = all.filter(isImage)
  const images = await Promise.all(
    pictures.map(async (ref) => {
      const bytes = await files.readBytes(conversationId, ref.relative_path)
      if (!bytes) throw new Error(`attachment not available: ${ref.relative_path}`)
      return { data: bytesToBase64(bytes), mimeType: ref.mime as string }
    }),
  )
  // The other files are only cited by path in the prompt, so their reference is enough.
  return { attachments: [...pictures, ...all.filter((ref) => !isImage(ref))], images }
}
