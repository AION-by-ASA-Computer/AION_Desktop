/**
 * Tests of the stick-to-bottom hysteresis (`nextStick`): leave when the user scrolls well away,
 * come back only when close to the bottom, keep the state in between.
 */
import { describe, expect, it } from 'vitest'

import { nextStick } from './use-stick-to-bottom'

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
