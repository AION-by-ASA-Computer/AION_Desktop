/**
 * Test of the Word margin rule (`docx-margins.ts`). Trimming a real page needs a layout engine, so
 * only the calculation is covered here.
 */
import { describe, expect, it } from 'vitest'

import { KEPT_MARGIN, trimmable } from './docx-margins'

describe('trimmable', () => {
  /** A normal 2.5cm margin is cut down to the kept one. */
  it('cuts a wide margin', () => {
    expect(trimmable(96, 0)).toBe(96 - KEPT_MARGIN)
  })

  /** A picture reaching 60px into the margin stays visible. */
  it('stops at overhanging content', () => {
    expect(trimmable(96, 60)).toBe(36)
  })

  /** Narrow margins, and content beyond the page edge, never make the page larger. */
  it('never goes below zero', () => {
    expect(trimmable(10, 0)).toBe(0)
    expect(trimmable(96, 120)).toBe(0)
  })
})
