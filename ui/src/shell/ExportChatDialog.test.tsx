// @vitest-environment happy-dom
/** Test of how the export dialog saves its document: with the native dialog of the shell when there is one. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { ExportChatDialog } from './ExportChatDialog'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
const onClose = vi.fn()
const savePdf = vi.fn<(name: string, bytes: Uint8Array) => Promise<string | null>>()

beforeEach(async () => {
  const data = createAppData()
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <DataProvider value={{ ...data, files: { ...data.files, savePdf } }}>
        <ExportChatDialog conversationId="c1" title="Bilancio: 2026/Q4" exporter={async () => new Blob(['%PDF-'])} onClose={onClose} />
      </DataProvider>,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.clearAllMocks()
})

/** Presses "Scarica PDF" (the last button) and waits for the export to end. */
const download = () =>
  act(async () => {
    ;[...document.querySelectorAll('button')].at(-1)!.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

describe('export dialog', () => {
  /** Scenario: the document is saved under a valid file name and the dialog closes. */
  it('saves the document with the native dialog', async () => {
    savePdf.mockResolvedValue('C:/Users/me/Downloads/x.pdf')
    await download()
    const [name, bytes] = savePdf.mock.calls[0]
    expect(name).toMatch(/^Bilancio 2026Q4-\d{4}-\d{2}-\d{2}\.pdf$/)
    expect(new TextDecoder().decode(bytes)).toBe('%PDF-')
    expect(onClose).toHaveBeenCalled()
  })

  /** Scenario: the user closes the save dialog without choosing: no error, and the options are still there. */
  it('stays open when saving is cancelled', async () => {
    savePdf.mockResolvedValue(null)
    await download()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })
})
