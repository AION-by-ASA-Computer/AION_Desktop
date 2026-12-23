// @vitest-environment happy-dom
/**
 * Tests of the dock file actions (`FileActionButtons`): "Scarica" goes through the native save of
 * the files port when it exists (the desktop WebView ignores `<a download>`), falls back to a
 * download link otherwise, and "Apri" is offered only for documents the shell can hand to the OS.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { FileActionButtons } from './FileActionButtons'

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** App data whose files port has (spied) native save and open, like the Tauri shell adapter. */
function shellLikeData() {
  const data = createAppData()
  const saveCopy = vi.fn(async () => '/Users/me/Downloads/report.pdf')
  const openExternal = vi.fn(async () => {})
  data.files = { ...data.files, saveCopy, openExternal }
  return { data, saveCopy, openExternal }
}

/** Render the buttons for `relativePath` with the given app data. */
async function renderButtons(data: ReturnType<typeof createAppData>, relativePath: string, fallbackUrl?: string) {
  await act(async () =>
    root.render(
      <DataProvider value={data}>
        <FileActionButtons
          conversationId="c1"
          relativePath={relativePath}
          name={relativePath.split('/').pop() ?? ''}
          fallbackUrl={fallbackUrl}
          buttonClassName="btn"
        />
      </DataProvider>,
    ),
  )
}

/** The button whose accessible label is `label`. */
function button(label: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

describe('FileActionButtons', () => {
  it('saves through the native dialog instead of a download link when the port supports it', async () => {
    const { data, saveCopy } = shellLikeData()
    await renderButtons(data, 'workspace/report.pdf', 'asset://report.pdf')
    expect(host.querySelector('a[download]')).toBeNull()
    await act(async () => button('Download document')!.click())
    expect(saveCopy).toHaveBeenCalledWith('c1', 'workspace/report.pdf')
  })

  it('opens documents with the system app', async () => {
    const { data, openExternal } = shellLikeData()
    await renderButtons(data, 'workspace/report.docx')
    await act(async () => button('Open with system app')!.click())
    expect(openExternal).toHaveBeenCalledWith('c1', 'workspace/report.docx')
  })

  it('offers no "open" for scripts the agent wrote', async () => {
    const { data } = shellLikeData()
    await renderButtons(data, 'workspace/run.sh')
    expect(button('Open with system app')).toBeNull()
  })

  it('falls back to a download link without native save (browser preview)', async () => {
    await renderButtons(createAppData(), 'workspace/report.pdf', 'blob:report')
    expect(host.querySelector('a[download]')?.getAttribute('href')).toBe('blob:report')
    expect(button('Open with system app')).toBeNull()
  })
})
