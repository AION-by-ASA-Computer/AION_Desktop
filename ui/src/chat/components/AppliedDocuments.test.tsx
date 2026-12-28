// @vitest-environment happy-dom
/**
 * Tests of the card of an applied document: one card reads it in the dock, opens it, saves a copy and
 * restores the original.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setSessionSaveCopyHandler } from '@/chat/api-shim'
import type { DocumentPreview } from '@/chat/lib/chat-message'
import { documentsOpen, documentsRestoreBackup } from '@/data/adapters/shell/ipc'
import type { TurnSegment } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'
import { AppliedDocuments } from './AppliedDocuments'

vi.mock('@/data/adapters/shell/ipc', async (original) => ({
  ...(await original<typeof import('@/data/adapters/shell/ipc')>()),
  documentsOpen: vi.fn(async () => {}),
  documentsRestoreBackup: vi.fn(async () => ({})),
}))

const id = 'a'.repeat(32)
const segments = [
  {
    kind: 'tool',
    id: 't1',
    name: 'apply_file',
    status: 'done',
    input: { source: 'Report.docx', destination: 'C:/Users/me/Report.docx', summary: 'Nuova sezione' },
    output: `Replaced C:/Users/me/Report.docx.\nDocument id: ${id}\nBackup id: ${id}`,
  },
] as unknown as TurnSegment[]

let root: Root
let host: HTMLElement
const onOpenFile = vi.fn()
const saveCopy = vi.fn(async () => null)

const show = (preview?: DocumentPreview) =>
  act(async () =>
    root.render(<AppliedDocuments segments={segments} conversationId="c" previews={preview && { t1: preview }} onOpenFile={onOpenFile} />),
  )
const button = (key: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === t(`desktop.documents.${key}`))
const overlay = () => host.querySelector<HTMLButtonElement>('button.absolute')!
const click = (b?: HTMLButtonElement) => act(async () => b!.click())

beforeEach(() => {
  vi.clearAllMocks()
  setSessionSaveCopyHandler(saveCopy)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  setSessionSaveCopyHandler(null)
})

describe('AppliedDocuments', () => {
  /** Scenario: every action of the document is on the same card, and each does only its own thing. */
  it('reads, opens and saves from one card', async () => {
    await show({ rp: 'workspace/Report.docx', isDocument: false })
    await click(overlay())
    expect(onOpenFile).toHaveBeenCalledWith('c', 'workspace/Report.docx')
    expect(documentsOpen).not.toHaveBeenCalled()
    await click(button('open'))
    expect(documentsOpen).toHaveBeenCalledWith('c', id)
    await click(button('download'))
    expect(saveCopy).toHaveBeenCalledWith('c', 'workspace/Report.docx')
    expect(onOpenFile).toHaveBeenCalledOnce()
  })

  /** Scenario: after a restore the generated file is no longer what the document holds; the document itself is. */
  it.each([
    [false, 0],
    [true, 1],
  ])('after a restore, reads only the document itself (isDocument %s)', async (isDocument, reads) => {
    await show({ rp: 'workspace/Report.docx', isDocument })
    await click(button('restore'))
    expect(documentsRestoreBackup).toHaveBeenCalledWith('c', id)
    expect(button('restored')!.disabled).toBe(true)
    await click(overlay())
    expect(onOpenFile).toHaveBeenCalledTimes(reads)
    expect(documentsOpen).toHaveBeenCalledTimes(1 - reads)
  })

  /** Scenario: nothing to read in the dock (live turn, deleted file): the click still opens the document. */
  it('opens the document when there is no preview', async () => {
    await show()
    expect(button('download')).toBeUndefined()
    await click(overlay())
    expect(documentsOpen).toHaveBeenCalledOnce()
  })
})
