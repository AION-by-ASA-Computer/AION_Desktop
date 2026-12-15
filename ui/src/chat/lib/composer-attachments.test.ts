/**
 * Tests of the pure attachment helpers of the composer.
 */
import { describe, expect, it } from 'vitest'

import {
  base64FromDataUrl,
  partitionAttachable,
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
      { type: 'image/png', size: 1 },
      { type: 'text/plain', size: 1 },
    ])
    expect(r.accepted).toHaveLength(1)
    expect(r.rejected).toBe(1)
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
})
