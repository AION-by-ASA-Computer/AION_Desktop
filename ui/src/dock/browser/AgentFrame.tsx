/**
 * Frame around the browser screen while the agent drives it: a red border with light running along it and sparks.
 *
 * Role: the page can stay still for many seconds while the model thinks, and a static border does not tell "working"
 * from "stuck". The border itself is plain CSS and always there; the moving part is a canvas over it, driven by
 * `sparks.ts`. It never takes the pointer (the user can click the page at any time) and stays near the edges, so it
 * does not cover what the page shows. The user chooses how much it moves (`frame-effect.ts`); switched off, or with
 * reduced motion, only the border is left. It runs only while mounted, and
 * the browser pauses it when the window is hidden. Rendered by `BrowserPanel.tsx`.
 */
import { useEffect, useRef } from 'react'

import { useFrameEffect } from './frame-effect'
import { borderPoint, sparkOpacity, stepSparks, type Spark } from './sparks'

/**
 * What each version draws. `light` costs less in every way: fewer drawings, on a canvas with no extra pixels for
 * dense screens, with one light, a quarter of the sparks and no glow. Its light is slower because with fewer
 * drawings a fast one would jump.
 *
 * `frameMs`: shortest time between two drawings (about 30 and 20 a second); `speed`: of the lights, px/s.
 */
const LOOK = {
  full: { frameMs: 30, maxScale: 2, lights: 2, speed: 260, density: 1, glow: true },
  light: { frameMs: 48, maxScale: 1, lights: 1, speed: 150, density: 0.25, glow: false },
}
/** Length of the bright trail behind a light, and of each piece it is drawn with. */
const TRAIL = 190
const PIECE = 10
/** Radius of the soft glow around a light. */
const GLOW = 46

/** Draws one light: its glow on the page (if any), then the bright trail on the border. */
function drawLight(ctx: CanvasRenderingContext2D, at: number, width: number, height: number, primary: string, withGlow: boolean) {
  if (withGlow) {
    const head = borderPoint(at, width, height)
    const glow = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, GLOW)
    glow.addColorStop(0, `hsl(${primary} / 0.4)`)
    glow.addColorStop(1, `hsl(${primary} / 0)`)
    ctx.globalAlpha = 1
    ctx.fillStyle = glow
    ctx.fillRect(head.x - GLOW, head.y - GLOW, GLOW * 2, GLOW * 2)
  }
  // Almost white: it lies on the red border, so it is seen on light and dark pages alike.
  ctx.strokeStyle = 'hsl(12 100% 90%)'
  ctx.lineWidth = 4 // Half of it falls outside the canvas: 2px, as wide as the border.
  for (let d = 0; d < TRAIL; d += PIECE) {
    const from = borderPoint(at - d, width, height)
    const to = borderPoint(at - d - PIECE, width, height)
    ctx.globalAlpha = (1 - d / TRAIL) ** 2
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
  }
}

export function AgentFrame() {
  const ref = useRef<HTMLCanvasElement>(null)
  const effect = useFrameEffect()

  useEffect(() => {
    // Off: there is no canvas at all.
    if (effect === 'off') return
    const look = LOOK[effect]
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Read once: the frame lives for one turn, and the red of the two themes is nearly the same.
    const primary = getComputedStyle(canvas).getPropertyValue('--primary').trim()
    let width = 0
    let height = 0
    let sparks: Spark[] = []
    let light = 0
    let last = performance.now()
    let request = 0

    const resize = () => {
      // Above 2 the difference is not visible, and the canvas gets heavy.
      const scale = Math.min(window.devicePixelRatio || 1, look.maxScale)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = Math.round(width * scale)
      canvas.height = Math.round(height * scale)
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      // The old ones may now be in the middle of the page.
      sparks = []
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    const draw = (now: number) => {
      request = requestAnimationFrame(draw)
      if (now - last < look.frameMs || width === 0 || height === 0) return
      // After a pause (hidden window) go on from where it was, without a jump.
      const dt = Math.min((now - last) / 1000, 0.1)
      last = now
      light = (light + look.speed * dt) % (2 * (width + height))
      // The second one runs on the opposite side.
      const lights = look.lights === 2 ? [light, light + width + height] : [light]
      sparks = stepSparks(sparks, dt, lights, width, height, look.density)

      ctx.clearRect(0, 0, width, height)
      for (const at of lights) drawLight(ctx, at, width, height, primary, look.glow)
      ctx.fillStyle = `hsl(${primary})`
      for (const s of sparks) {
        const opacity = sparkOpacity(s)
        // A faint halo and a solid core: cheaper than a blur, and it reads as a point of light.
        if (look.glow) {
          ctx.globalAlpha = opacity * 0.22
          ctx.beginPath()
          ctx.arc(s.x, s.y, s.radius * 2.8, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.globalAlpha = opacity
        ctx.beginPath()
        ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    request = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(request)
      observer.disconnect()
    }
  }, [effect])

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 animate-in duration-300 fade-in-0 motion-reduce:animate-none">
      <div className="absolute inset-0 border-2 border-primary shadow-[inset_0_0_14px_hsl(var(--primary)/0.35)]" />
      {effect === 'off' ? null : <canvas ref={ref} className="absolute inset-0 h-full w-full" />}
    </div>
  )
}
