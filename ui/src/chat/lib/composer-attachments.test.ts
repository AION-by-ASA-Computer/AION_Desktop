/**
 * Tests of the pure attachment helpers of the composer.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  base64FromDataUrl,
  partitionAttachable,
  processAttachment,
  sendBlockedByAttachments,
  toTurnAttachments,
  type PendingAttachment,
} from './composer-attachments'

const item = (over: Partial<PendingAttachment>): PendingAttachment => ({
  id: 'i1',
  file: { name: 'a.png', type: 'image/png', size: 5 },
  status: 'done',
  progress: 100,
  data: 'QUJD',
  ...over,
})

describe('composer attachments', () => {
  /** Scenario: a mixed drop keeps the images and counts the rest as rejected. */
  it('partitions images from other files', () => {
    const r = partitionAttachable([
      { name: 'a.png', type: 'image/png', size: 1 },
      { name: 'a.txt', type: 'text/plain', size: 1 },
      { name: 'a.zip', type: 'application/zip', size: 1 },
      { name: 'a.pdf', type: 'application/pdf', size: 1 },
      { name: 'a.xlsx', type: '', size: 1 },
      { name: 'a.xls', type: 'application/vnd.ms-excel', size: 1 },
    ])
    // PDF and Office files are accepted (converted to text on upload); old Office formats are counted apart.
    expect(r.accepted.map((f) => f.name)).toEqual(['a.png', 'a.txt', 'a.pdf', 'a.xlsx'])
    expect(r.rejected).toEqual({ unsupported: 1, notReadable: 1 })
  })

  /** Scenario: sending waits for a file that is still being read. */
  it('blocks sending while a file is reading', () => {
    expect(sendBlockedByAttachments([item({ status: 'reading' })])).toBe(true)
    expect(sendBlockedByAttachments([item({})])).toBe(false)
  })

  /** Scenario: only finished items reach the turn, as a chip + an image payload. */
  it('builds turn attachments from ready items only', () => {
    const r = toTurnAttachments([item({}), item({ id: 'i2', status: 'error', data: undefined })])
    expect(r.attachments).toEqual([expect.objectContaining({ relative_path: 'uploads/i1/a.png' })])
    expect(r.images).toEqual([{ data: 'QUJD', mimeType: 'image/png' }])
  })

  /** Scenario: the data-URL prefix must be stripped (pi wants bare base64). */
  it('strips the data-URL prefix', () => {
    expect(base64FromDataUrl('data:image/png;base64,QUJD')).toBe('QUJD')
    expect(base64FromDataUrl('QUJD')).toBe('QUJD')
  })

  /** Scenario: a text file is only uploaded (no base64), and the stored path comes from the upload. */
  it('uploads text files and keeps the returned ref', async () => {
    const ref = { relative_path: 'uploads/u9/a.md', original_name: 'a.md', mime: 'text/markdown' }
    const io = { readBase64: vi.fn(), upload: vi.fn(async (_f: File, p: (n: number) => void) => (p(0.5), ref)), persistImages: true }
    const progress: number[] = []
    const file = { name: 'a.md', type: 'text/markdown', size: 3 } as File
    const r = await processAttachment(file, io, (n) => progress.push(n))
    expect(io.readBase64).not.toHaveBeenCalled()
    expect(r).toEqual({ status: 'done', progress: 100, ref })
    expect(progress).toEqual([50])
    const turn = toTurnAttachments([item({ id: 'x', file, data: undefined, ...r })])
    expect(turn.attachments).toEqual([ref])
    expect(turn.images).toEqual([])
  })

  /** Scenario: in the shell an image is read inline AND saved to disk; in memory it is only read. */
  it('reads images inline and uploads them only when persisting', async () => {
    const ref = { relative_path: 'uploads/u1/a.png', original_name: 'a.png', mime: 'image/png' }
    const make = (persistImages: boolean) => ({
      readBase64: vi.fn(async () => 'QUJD'),
      upload: vi.fn(async () => ref),
      persistImages,
    })
    const file = { name: 'a.png', type: 'image/png', size: 3 } as File
    const shell = make(true)
    expect(await processAttachment(file, shell, () => {})).toEqual({ status: 'done', progress: 100, data: 'QUJD', ref })
    const memory = make(false)
    expect(await processAttachment(file, memory, () => {})).toEqual({ status: 'done', progress: 100, data: 'QUJD' })
    expect(memory.upload).not.toHaveBeenCalled()
  })

  /** Scenario: failures never throw; they report which step failed so the right message shows. */
  it('reports read and upload failures', async () => {
    const image = { name: 'a.png', type: 'image/png', size: 3 } as File
    const text = { name: 'a.md', type: 'text/markdown', size: 3 } as File
    const bad = { readBase64: async () => Promise.reject(new Error('x')), upload: async () => Promise.reject(new Error('y')), persistImages: true }
    expect(await processAttachment(image, bad, () => {})).toEqual({ status: 'error', error: 'read' })
    expect(await processAttachment(text, bad, () => {})).toEqual({ status: 'error', error: 'upload' })
  })

  /** Scenario: images come first so images[i] pairs with attachments[i]; text files follow. */
  it('orders image attachments before stored text files', () => {
    const md = item({ id: 't', file: { name: 'a.md', type: 'text/markdown', size: 1 }, data: undefined, ref: { relative_path: 'uploads/t/a.md', original_name: 'a.md', mime: 'text/markdown' } })
    const r = toTurnAttachments([md, item({})])
    expect(r.attachments.map((a) => a.original_name)).toEqual(['a.png', 'a.md'])
    expect(r.images).toHaveLength(1)
  })
})
