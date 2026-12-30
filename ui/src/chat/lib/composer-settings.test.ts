/**
 * Tests of the composer settings: the thinking-level mapping, metadata/localStorage resolution
 * and the image validation rule. localStorage is replaced by an in-memory stub (node environment).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MAX_IMAGE_BYTES,
  STORAGE_KEYS,
  MAX_TEXT_BYTES,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
  isAttachableOffice,
  isAttachablePdf,
  isAttachableImage,
  isAttachableText,
  isUnreadableDocument,
  parseEffort,
  rememberComposerSettings,
  resolveComposerSettings,
  thinkingLevelFor,
} from './composer-settings'

beforeEach(() => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('thinkingLevelFor', () => {
  /** Scenario: the web vocabulary maps onto pi's reasoning levels (max is `high`). */
  it('maps enabled/effort to pi levels', () => {
    expect(thinkingLevelFor(false, 'max')).toBe('off')
    expect(thinkingLevelFor(true, 'min')).toBe('minimal')
    expect(thinkingLevelFor(true, 'medium')).toBe('medium')
    expect(thinkingLevelFor(true, 'max')).toBe('high')
  })
  /** Scenario: garbage in storage falls back to medium. */
  it('parses unknown efforts as medium', () => expect(parseEffort('bogus')).toBe('medium'))
})

describe('resolveComposerSettings', () => {
  /** Scenario: nothing stored anywhere → defaults (thinking on, medium, compact). */
  it('returns the defaults for a fresh install', () => {
    expect(resolveComposerSettings(undefined)).toEqual({ model: null, thinkingEnabled: true, effort: 'medium', toolsView: 'compact', agentMode: 'normal' })
  })
  /** Scenario: the chat's own metadata beats the last global choice. */
  it('prefers conversation metadata over the last choice', () => {
    rememberComposerSettings({ model: 'a/last', thinkingEnabled: true, effort: 'min' })
    const s = resolveComposerSettings({ llm_provider_name: 'b/chat', thinking_enabled: false, reasoning_effort: 'max' })
    expect(s).toMatchObject({ model: 'b/chat', thinkingEnabled: false, effort: 'max' })
  })
  /** Scenario: a new chat starts from the last choice. */
  it('falls back to the remembered last choice', () => {
    rememberComposerSettings({ model: 'a/last', thinkingEnabled: false })
    expect(resolveComposerSettings({})).toMatchObject({ model: 'a/last', thinkingEnabled: false })
    expect(localStorage.getItem(STORAGE_KEYS.model)).toBe('a/last')
  })
})

describe('isAttachableImage', () => {
  /** Scenario: only the image types pi accepts, up to the size cap. */
  it('accepts small images and rejects other files and oversized images', () => {
    expect(isAttachableImage({ type: 'image/png', size: 10 })).toBe(true)
    expect(isAttachableImage({ type: 'application/pdf', size: 10 })).toBe(false)
    expect(isAttachableImage({ type: 'image/png', size: MAX_IMAGE_BYTES + 1 })).toBe(false)
  })
})

describe('isAttachableText', () => {
  const f = (name: string, type: string, size = 10) => ({ name, type, size })

  /** Scenario: text mimes, json and code extensions (even with a wrong/empty mime) are accepted. */
  it('accepts text, json and code files', () => {
    expect(isAttachableText(f('a.txt', 'text/plain'))).toBe(true)
    expect(isAttachableText(f('a.json', 'application/json'))).toBe(true)
    expect(isAttachableText(f('README.md', ''))).toBe(true)
    // Browsers report `.ts` as MPEG transport stream.
    expect(isAttachableText(f('main.ts', 'video/mp2t'))).toBe(true)
    expect(isAttachableText(f('data.CSV', ''))).toBe(true)
  })

  /** Scenario: binaries, unknown types and oversized files are refused. */
  it('rejects binaries, unknown types and files over the cap', () => {
    expect(isAttachableText(f('a.zip', 'application/zip'))).toBe(false)
    expect(isAttachableText(f('noext', ''))).toBe(false)
    expect(isAttachableText(f('big.txt', 'text/plain', MAX_TEXT_BYTES + 1))).toBe(false)
  })

  /** Scenario: PDF and current Office files are attachable (converted on upload); old formats get their message. */
  it('accepts PDF and Office documents and flags the old formats', () => {
    expect(isUnreadableDocument(f('a.pdf', 'application/pdf'))).toBe(false)
    expect(isAttachablePdf(f('a.pdf', 'application/pdf'))).toBe(true)
    expect(isAttachablePdf(f('a.PDF', ''))).toBe(true)
    expect(isAttachablePdf(f('a.pdf', 'application/pdf', MAX_PDF_BYTES + 1))).toBe(false)
    for (const name of ['a.docx', 'b.XLSX', 'c.pptx', 'm.xlsm']) {
      expect(isAttachableOffice(f(name, ''))).toBe(true)
      // Not "old format" when too large either: the message with the size limits is the right one.
      expect(isAttachableOffice(f(name, '', MAX_OFFICE_BYTES + 1)) || isUnreadableDocument(f(name, ''))).toBe(false)
      expect(isAttachableText(f(name, 'text/plain'))).toBe(false)
    }
    expect(isAttachableOffice(f('a.doc', 'application/msword'))).toBe(false)
    expect(isUnreadableDocument(f('a.doc', ''))).toBe(true)
    expect(isUnreadableDocument(f('a', 'application/vnd.ms-excel'))).toBe(true)
    expect(isUnreadableDocument(f('a.md', 'text/markdown'))).toBe(false)
    expect(isAttachableText(f('a.pdf', 'text/plain'))).toBe(false)
  })
})
