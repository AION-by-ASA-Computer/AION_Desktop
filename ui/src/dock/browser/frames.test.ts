/**
 * Tests of the frame helpers of the agent screen (frames.ts, used by BrowserPanel.tsx): the frame header written
 * by the shell and the pointer mapping through the letterbox, which is what keeps a frame from
 * being stretched and clicks landing where the user sees the element.
 */
import { describe, expect, it } from 'vitest'

import { hasArea, mapPoint, pageRectToElement, parseFrame } from './frames'

describe('parseFrame', () => {
  /** Header = u64 sequence number, CSS width and height as u32, little endian; then the JPEG. */
  it('splits the header from the JPEG', () => {
    const bytes = new Uint8Array([7, 0, 0, 0, 0, 0, 0, 0, 0x58, 0x02, 0, 0, 0xbc, 0x02, 0, 0, 0xff, 0xd8, 0xff])
    const frame = parseFrame(bytes)
    expect(frame?.seq).toBe(7)
    expect(frame?.cssWidth).toBe(600)
    expect(frame?.cssHeight).toBe(700)
    expect(Array.from(frame?.jpeg ?? [])).toEqual([0xff, 0xd8, 0xff])
  })

  /** An empty answer (nothing painted) or a header without image bytes draws nothing. */
  it('rejects answers without a frame', () => {
    expect(parseFrame(new Uint8Array(0))).toBeNull()
    expect(parseFrame(new Uint8Array(16))).toBeNull()
  })
})

describe('mapPoint', () => {
  /** Same aspect ratio: the mapping is a plain scale from screen pixels to page pixels. */
  it('maps 1:1 when the frame fills the element', () => {
    const p = mapPoint({ x: 150, y: 60 }, { left: 100, top: 10, width: 600, height: 700 }, { width: 900, height: 1050 }, { width: 600, height: 700 })
    expect(p).toEqual({ x: 50, y: 50 })
  })

  /** An old, wider frame after the panel got narrower: letterboxed vertically, clicks offset. */
  it('accounts for the letterbox of a frame with another aspect ratio', () => {
    // 800x400 frame in a 400x400 element: drawn 400x200, centred with 100 px bars above and below.
    const p = mapPoint({ x: 200, y: 200 }, { left: 0, top: 0, width: 400, height: 400 }, { width: 800, height: 400 }, { width: 800, height: 400 })
    expect(p).toEqual({ x: 400, y: 200 })
    const top = mapPoint({ x: 0, y: 100 }, { left: 0, top: 0, width: 400, height: 400 }, { width: 800, height: 400 }, { width: 800, height: 400 })
    expect(top).toEqual({ x: 0, y: 0 })
  })
})

describe('hasArea', () => {
  // The hidden copy of the dock (display: none) must not start a stream; the visible one must.
  it('is false for a display:none box and true for a laid-out one', () => {
    expect(hasArea({ width: 0, height: 0 })).toBe(false)
    expect(hasArea({ width: 480, height: 0 })).toBe(false)
    expect(hasArea({ width: 480, height: 600 })).toBe(true)
  })
})

describe('pageRectToElement', () => {
  /** A page box lands where mapPoint would send a click back to it, letterbox included. */
  it('maps a page box onto the letterboxed canvas, inverse of mapPoint', () => {
    // 1000x500 frame of an 800x400 CSS page, drawn in a 500x500 element: scale 0.5, 125 px bars on top and bottom.
    const element = { width: 500, height: 500 }
    const bitmap = { width: 1000, height: 500 }
    const page = { width: 800, height: 400 }
    const box = pageRectToElement({ x: 80, y: 40, width: 160, height: 20 }, element, bitmap, page)
    expect(box).toEqual({ left: 50, top: 150, width: 100, height: 12.5 })
    const back = mapPoint({ x: box!.left, y: box!.top }, { left: 0, top: 0, ...element }, bitmap, page)
    expect(back).toEqual({ x: 80, y: 40 })
  })

  /** Before the first frame there is nothing to map onto. */
  it('returns null without a frame', () => {
    expect(pageRectToElement({ x: 0, y: 0, width: 1, height: 1 }, { width: 10, height: 10 }, { width: 0, height: 0 }, { width: 1, height: 1 })).toBeNull()
  })
})
