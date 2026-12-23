/** Tests of `resendAttachments`: what a repeated turn receives from the stored attachments. */
import { describe, expect, it } from 'vitest'

import { resendAttachments } from '@/chat/lib/resend-attachments'

const pdf = { relative_path: 'uploads/a/doc.pdf', mime: 'application/pdf', text_path: 'uploads/a/doc.md' }
const png = { relative_path: 'uploads/b/pic.png', mime: 'image/png' }

/** `files` port double serving the given bytes by path. */
const filesWith = (stored: Record<string, Uint8Array>) => ({
  readBytes: async (_id: string, path: string) => stored[path] ?? null,
})

describe('resendAttachments', () => {
  /** Images come first and carry their bytes; other files keep their reference (and PDF text). */
  it('puts images first and keeps the other references', async () => {
    const result = await resendAttachments('c', [pdf, png], filesWith({ [png.relative_path]: new Uint8Array([1, 2, 3]) }))
    expect(result.attachments).toEqual([png, pdf])
    expect(result.images).toEqual([{ data: 'AQID', mimeType: 'image/png' }])
  })

  /** A large image is converted in chunks without overflowing the stack or altering bytes. */
  it('converts a large image', async () => {
    const bytes = new Uint8Array(200_000).map((_, i) => i % 251)
    const result = await resendAttachments('c', [png], filesWith({ [png.relative_path]: bytes }))
    expect(result.images[0]!.data).toBe(Buffer.from(bytes).toString('base64'))
  })

  /** A message without attachments yields an empty turn payload. */
  it('handles a message without attachments', async () => {
    expect(await resendAttachments('c', undefined, filesWith({}))).toEqual({ attachments: [], images: [] })
  })

  /** A missing image fails the whole resend instead of sending a different message. */
  it('throws when an image is gone', async () => {
    await expect(resendAttachments('c', [png], filesWith({}))).rejects.toThrow(png.relative_path)
  })
})
