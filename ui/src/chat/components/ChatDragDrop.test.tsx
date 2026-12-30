// @vitest-environment happy-dom
/**
 * Tests of files dropped on the window: inside the chat they are attached (`ChatDragDrop`), elsewhere they are
 * refused (`file-drop-guard`), or the WebView would open them in place of the app.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { t } from '@/i18n/i18n-store'
import { installFileDropGuard } from '@/lib/file-drop-guard'
import { ChatDragDrop } from './ChatDragDrop'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let removeGuard: () => void
const onFiles = vi.fn()
const photo = new File(['x'], 'foto.png', { type: 'image/png' })

beforeEach(async () => {
  onFiles.mockClear()
  removeGuard = installFileDropGuard()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(<ChatDragDrop onFilesDropped={onFiles}><textarea /></ChatDragDrop>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  removeGuard()
})

/** Sends a drag event with this content; returns it, with what the handlers did to it. */
async function drag(type: string, el: Element, types: string[], files: File[] = []) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const dataTransfer = { types, files, dropEffect: 'copy' }
  Object.assign(event, { dataTransfer })
  await act(async () => void el.dispatchEvent(event))
  return { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect }
}

describe('files dropped on the window', () => {
  /** Scenario: files over the chat show the overlay; dropping them attaches them and hides it. */
  it('attaches the files dropped on the chat', async () => {
    const box = host.querySelector('textarea')!
    await drag('dragenter', box, ['Files'])
    expect(host.textContent).toContain(t('chat.tools.drag_drop_title'))
    expect(await drag('dragover', box, ['Files'])).toEqual({ prevented: true, effect: 'copy' })
    await drag('drop', box, ['Files'], [photo])
    expect(onFiles).toHaveBeenCalledWith([photo])
    expect(host.textContent).not.toContain(t('chat.tools.drag_drop_title'))
  })

  /** Scenario: a file dropped outside the chat does nothing. */
  it('refuses files dropped elsewhere', async () => {
    expect(await drag('dragover', document.body, ['Files'])).toEqual({ prevented: true, effect: 'none' })
    expect((await drag('drop', document.body, ['Files'], [photo])).prevented).toBe(true)
    expect(onFiles).not.toHaveBeenCalled()
  })

  /** Scenario: selected text dragged into the message box keeps the normal behaviour. */
  it('leaves drags of text alone', async () => {
    const box = host.querySelector('textarea')!
    await drag('dragenter', box, ['text/plain'])
    expect(host.textContent).toBe('')
    expect((await drag('drop', box, ['text/plain'])).prevented).toBe(false)
  })
})
