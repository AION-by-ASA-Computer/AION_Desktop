// @vitest-environment happy-dom
/**
 * Tests of the chat file card (`GeneratedFileCard`): "Apri" hands the file to the OS, the rest of
 * the card previews it in the dock, and without a native open (browser preview) a download link stays.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GeneratedFileCard } from './GeneratedFileCard'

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

/** The preview overlay is the only labelled button; "Apri" is the other one. */
const preview = () => host.querySelector<HTMLButtonElement>('button[aria-label]')!
const openButton = () => host.querySelector<HTMLButtonElement>('button:not([aria-label])')!

describe('GeneratedFileCard', () => {
  it('opens the file with "Apri" and previews it from the rest of the card', async () => {
    const onOpen = vi.fn()
    const onOpenExternal = vi.fn(async () => {})
    await act(async () => root.render(<GeneratedFileCard filename="workspace/a.docx" onOpen={onOpen} onOpenExternal={onOpenExternal} />))

    await act(async () => openButton().click())
    expect(onOpenExternal).toHaveBeenCalledOnce()
    expect(onOpen).not.toHaveBeenCalled()

    await act(async () => preview().click())
    expect(onOpen).toHaveBeenCalledOnce()
    expect(host.querySelector('a[download]')).toBeNull()
  })

  it('says so when the file can be neither opened nor shown', async () => {
    const onOpenExternal = vi.fn(async () => Promise.reject(new Error('gone')))
    await act(async () => root.render(<GeneratedFileCard filename="a.docx" onOpenExternal={onOpenExternal} />))

    await act(async () => openButton().click())
    expect(host.querySelector('[role=alert]')).not.toBeNull()
  })

  it('keeps a download link without a native open', async () => {
    await act(async () => root.render(<GeneratedFileCard filename="a.docx" downloadUrl="blob:a" />))
    expect(host.querySelector('a[download]')?.getAttribute('href')).toBe('blob:a')
  })
})
