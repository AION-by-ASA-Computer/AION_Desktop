/** Tests of the sparks around the browser screen: the path along the border, and birth, drift and end of a spark. */
import { describe, expect, it } from 'vitest'

import { borderPoint, MAX_SPARKS, sparkOpacity, stepSparks, type Spark } from './sparks'

const W = 400
const H = 300

describe('borderPoint', () => {
  /** Scenario: a lap goes clockwise over the four sides, and always points into the page. */
  it('follows the border clockwise', () => {
    expect(borderPoint(100, W, H)).toEqual({ x: 100, y: 0, nx: 0, ny: 1 })
    expect(borderPoint(W + 50, W, H)).toEqual({ x: W, y: 50, nx: -1, ny: 0 })
    expect(borderPoint(W + H + 100, W, H)).toEqual({ x: W - 100, y: H, nx: 0, ny: -1 })
    expect(borderPoint(2 * W + H + 50, W, H)).toEqual({ x: 0, y: H - 50, nx: 1, ny: 0 })
  })

  /** Scenario: the trail of a light that has just passed the first corner is still on the side before it. */
  it('wraps before the start and after a full lap', () => {
    expect(borderPoint(-10, W, H)).toMatchObject({ x: 0, y: 10 })
    expect(borderPoint(2 * (W + H) + 100, W, H)).toEqual(borderPoint(100, W, H))
  })
})

describe('stepSparks', () => {
  /** Scenario: a minute at 30 frames a second. Sparks are always some, never too many, and stay near the edges. */
  it('keeps a light, bounded swarm close to the border', () => {
    let sparks: Spark[] = []
    for (let i = 0; i < 1800; i++) {
      sparks = stepSparks(sparks, 1 / 30, [i * 8, i * 8 + W + H], W, H)
      if (i < 60) continue
      expect(sparks.length).toBeGreaterThan(5)
      expect(sparks.length).toBeLessThan(MAX_SPARKS)
      // Fastest (34 px/s) for the longest life (1.8 s): 62px.
      for (const s of sparks) expect(Math.min(s.x, s.y, W - s.x, H - s.y)).toBeLessThan(62)
    }
  })

  /** Scenario: the light version, a quarter of the sparks, really has far fewer of them. */
  it('makes fewer sparks at a lower density', () => {
    const alive = (density: number) => {
      let sparks: Spark[] = []
      let total = 0
      for (let i = 0; i < 1800; i++) total += (sparks = stepSparks(sparks, 1 / 30, [i * 8], W, H, density)).length
      return total / 1800
    }
    expect(alive(0.25)).toBeLessThan(alive(1) / 2)
  })

  /** Scenario: a spark lights up, fades and is dropped at the end of its life. */
  it('fades a spark and drops it', () => {
    const spark: Spark = { x: 10, y: 0, vx: 0, vy: 20, age: 0.5, life: 1, radius: 1, phase: 0 }
    const none = () => 0 // No new spark is born.
    const [moved] = stepSparks([spark], 0.1, [], W, H, 1, none)
    expect(moved).toMatchObject({ x: 10, y: 2 })
    expect(stepSparks([spark], 0.6, [], W, H, 1, none).some((s) => s.y > 10)).toBe(false)
    expect(sparkOpacity({ ...spark, age: 0 })).toBe(0)
    expect(sparkOpacity({ ...spark, age: 0.99 })).toBeLessThan(0.02)
  })
})
