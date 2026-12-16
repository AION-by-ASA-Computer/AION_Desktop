/**
 * Tests of the stick-to-bottom hysteresis (`nextStick`): leave when the user scrolls well away,
 * come back only when close to the bottom, keep the state in between; and of `isLayoutJump`, which
 * tells a scroll caused by a DOM swap from one made by the user.
 */
import { describe, expect, it } from 'vitest'

import { isLayoutJump, nextStick } from './use-stick-to-bottom'

describe('nextStick', () => {
  /** Scenario: scrolling far up releases the pin. */
  it('releases when far from the bottom', () => expect(nextStick(true, 500)).toBe(false))
  /** Scenario: being near the bottom pins again. */
  it('re-pins close to the bottom', () => expect(nextStick(false, 10)).toBe(true))
  /** Scenario: in the dead zone the previous state is kept (no flip-flop while streaming). */
  it('keeps the previous state in between', () => {
    expect(nextStick(true, 100)).toBe(true)
    expect(nextStick(false, 100)).toBe(false)
  })
})

describe('isLayoutJump', () => {
  /** Scenario: the live answer is swapped for the stored one and WebKit clamps the scroll position. */
  it('blames the layout right after a DOM change with no gesture', () =>
    expect(isLayoutJump(true, Infinity)).toBe(true))
  /** Scenario: the user scrolls up while tokens are streaming (the DOM changes on every frame). */
  it('trusts a gesture even while the content is changing', () => expect(isLayoutJump(true, 50)).toBe(false))
  /** Scenario: assistive technology scrolls an idle chat without any input event. */
  it('trusts a scroll of an idle transcript', () => expect(isLayoutJump(false, Infinity)).toBe(false))
})
