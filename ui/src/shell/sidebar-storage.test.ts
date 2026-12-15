// @vitest-environment happy-dom
/**
 * Tests of the persisted sidebar state: open flag initialisation, collapsed sections, expanded
 * folders. They need `localStorage`/`matchMedia`, hence the happy-dom environment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SIDEBAR_OPEN_KEY, initialSidebarOpen } from './sidebar-open'
import {
  COLLAPSED_SECTIONS_KEY,
  parseCollapsedSections,
  readCollapsedSections,
  toggleCollapsedSection,
} from './use-collapsed-sections'
import { FOLDERS_EXPANDED_KEY, readExpandedFolders } from './use-chat-folders'

/** Make `matchMedia('(min-width: 1024px)')` report a wide or narrow window. */
function setWide(wide: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: wide, media: q }))
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('initialSidebarOpen', () => {
  /** Scenario: first run on a wide window opens the sidebar. */
  it('is open by default on wide windows', () => {
    setWide(true)
    expect(initialSidebarOpen()).toBe(true)
  })

  /** Scenario: the user closed the sidebar last time; the choice is restored on wide windows. */
  it('restores a stored "closed"', () => {
    setWide(true)
    localStorage.setItem(SIDEBAR_OPEN_KEY, '0')
    expect(initialSidebarOpen()).toBe(false)
  })

  /** Scenario: a narrow window shows a drawer, which must start closed whatever was stored. */
  it('always starts closed below lg', () => {
    setWide(false)
    localStorage.setItem(SIDEBAR_OPEN_KEY, '1')
    expect(initialSidebarOpen()).toBe(false)
  })
})

describe('collapsed sections', () => {
  /** Scenario: corrupt storage must never break the sidebar. */
  it('parses defensively', () => {
    expect(parseCollapsedSections('')).toEqual([])
    expect(parseCollapsedSections('not json')).toEqual([])
    expect(parseCollapsedSections('{"a":1}')).toEqual([])
    expect(parseCollapsedSections('["recent", 3]')).toEqual(['recent'])
  })

  /** Scenario: clicking a section header twice collapses then expands it, persisted. */
  it('toggles a section in storage', () => {
    expect(toggleCollapsedSection('recent')).toBe(true)
    expect(readCollapsedSections()).toEqual(['recent'])
    expect(localStorage.getItem(COLLAPSED_SECTIONS_KEY)).toBe('["recent"]')
    toggleCollapsedSection('recent')
    expect(readCollapsedSections()).toEqual([])
  })
})

describe('expanded folders', () => {
  /** Scenario: only string ids survive from storage; garbage means "all closed". */
  it('reads ids defensively', () => {
    expect(readExpandedFolders()).toEqual([])
    localStorage.setItem(FOLDERS_EXPANDED_KEY, '["f1", 2, null]')
    expect(readExpandedFolders()).toEqual(['f1'])
    localStorage.setItem(FOLDERS_EXPANDED_KEY, '{')
    expect(readExpandedFolders()).toEqual([])
  })
})
