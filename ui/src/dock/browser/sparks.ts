/**
 * Sparks of the frame shown around the browser while the agent drives it: where they are born and how they move.
 *
 * Role: one or two lights run along the border and shed small sparks that drift into the page
 * and go out. This module holds only the geometry and the particles (no canvas, no React), so it is unit-tested;
 * `AgentFrame.tsx` draws it. Distances are CSS pixels, times are seconds.
 */

/** One spark. */
export interface Spark {
  x: number
  y: number
  /** Speed, px/s. */
  vx: number
  vy: number
  age: number
  /** Age at which it is gone. */
  life: number
  radius: number
  /** Start of its flicker, so sparks do not all pulse together. */
  phase: number
}

/** Sparks born per second near the lights, and anywhere on the border. */
const LIGHT_RATE = 26
const BORDER_RATE = 9
/** Upper limit, whatever the frame rate does. In practice about 40 are alive. */
export const MAX_SPARKS = 90

/** A point of the border, `distance` px clockwise from the top left corner, with the direction that goes inwards. */
export function borderPoint(distance: number, width: number, height: number): { x: number; y: number; nx: number; ny: number } {
  const perimeter = 2 * (width + height)
  // Also right for negative distances: the tail of a light starts before the corner where the count starts.
  let d = ((distance % perimeter) + perimeter) % perimeter
  if (d < width) return { x: d, y: 0, nx: 0, ny: 1 }
  d -= width
  if (d < height) return { x: width, y: d, nx: -1, ny: 0 }
  d -= height
  if (d < width) return { x: width - d, y: height, nx: 0, ny: -1 }
  d -= width
  return { x: 0, y: height - d, nx: 1, ny: 0 }
}

/** A spark born on the border at `distance`, which drifts inwards and a little sideways. */
function sparkAt(distance: number, width: number, height: number, random: () => number): Spark {
  const { x, y, nx, ny } = borderPoint(distance, width, height)
  const inwards = 8 + random() * 26
  const sideways = (random() - 0.5) * 22
  return {
    x,
    y,
    vx: nx * inwards + ny * sideways,
    vy: ny * inwards + nx * sideways,
    age: 0,
    life: 0.7 + random() * 1.1,
    radius: 0.7 + random() * 1.3,
    phase: random() * Math.PI * 2,
  }
}

/**
 * The sparks after `dt` seconds: the old ones moved (the ones that went out dropped), plus the new ones.
 *
 * @param lights distance along the border of each light
 * @param density share of the usual number of new sparks (1: all of them)
 * @param random source of randomness in [0, 1), replaced in tests
 */
export function stepSparks(sparks: readonly Spark[], dt: number, lights: readonly number[], width: number, height: number, density = 1, random: () => number = Math.random): Spark[] {
  const next: Spark[] = []
  for (const s of sparks) {
    const age = s.age + dt
    if (age < s.life) next.push({ ...s, age, x: s.x + s.vx * dt, y: s.y + s.vy * dt })
  }
  /** Whole sparks to add for a rate; the fraction left becomes a chance, so the rate holds at any frame rate. */
  const births = (rate: number) => Math.floor(rate * density * dt + random())
  for (const light of lights) {
    // Just behind the light, as if it lost them on the way.
    for (let n = births(LIGHT_RATE / lights.length); n > 0; n--) next.push(sparkAt(light - random() * 70, width, height, random))
  }
  for (let n = births(BORDER_RATE); n > 0; n--) next.push(sparkAt(random() * 2 * (width + height), width, height, random))
  return next.slice(0, MAX_SPARKS)
}

/** Opacity of a spark: lights up at once, flickers softly and fades to nothing. */
export function sparkOpacity(s: Spark): number {
  const left = 1 - s.age / s.life
  const rise = Math.min(1, s.age / 0.12)
  return rise * left * (0.75 + 0.25 * Math.sin(s.phase + s.age * 9))
}
