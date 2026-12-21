/**
 * Tests of the first-message hand-off between the project page and the chat view
 * (`pending-first-message.ts`). The test environment is Node, so `sessionStorage` is a small stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hasPendingFirstMessage,
  setPendingFirstAttachments,
  setPendingFirstMessage,
  takePendingFirstAttachments,
  takePendingFirstMessage,
} from './pending-first-message'

/** Minimal `Storage` over a Map: only the calls the module makes. */
function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

describe('pending first message', () => {
  beforeEach(() => vi.stubGlobal('sessionStorage', memoryStorage()))
  afterEach(() => vi.unstubAllGlobals())

  /** Scenario: the parked text is handed over once, so a remount of the chat cannot send it twice. */
  it('returns the parked text once', () => {
    setPendingFirstMessage('c1', 'Ciao')
    expect(hasPendingFirstMessage('c1')).toBe(true)
    expect(takePendingFirstMessage('c1')).toBe('Ciao')
    expect(takePendingFirstMessage('c1')).toBeNull()
    expect(hasPendingFirstMessage('c1')).toBe(false)
  })

  /** Scenario: messages are kept per chat id; another chat sees nothing. */
  it('keeps messages apart per chat', () => {
    setPendingFirstMessage('c1', 'uno')
    expect(takePendingFirstMessage('c2')).toBeNull()
    expect(takePendingFirstMessage('c1')).toBe('uno')
  })

  /** Scenario: without usable storage nothing throws; the chat simply opens empty. */
  it('degrades silently when storage throws', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => undefined,
    })
    expect(() => setPendingFirstMessage('c1', 'x')).not.toThrow()
    expect(takePendingFirstMessage('c1')).toBeNull()
    expect(hasPendingFirstMessage('c1')).toBe(false)
  })

  /** Scenario: attachments parked with the first message are handed over once; none parked = null. */
  it('hands over the parked attachments once', () => {
    expect(takePendingFirstAttachments('c1')).toBeNull()
    setPendingFirstAttachments('c1', { attachments: [], images: [] })
    expect(takePendingFirstAttachments('c1')).toBeNull()
    const value = {
      attachments: [{ relative_path: 'uploads/a/x.png', original_name: 'x.png', mime: 'image/png' }],
      images: [{ data: 'AAAA', mimeType: 'image/png' }],
    }
    setPendingFirstAttachments('c1', value)
    expect(takePendingFirstAttachments('c1')).toEqual(value)
    expect(takePendingFirstAttachments('c1')).toBeNull()
  })
})
