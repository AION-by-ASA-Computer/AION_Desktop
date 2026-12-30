/**
 * Charts of an answer, drawn as SVG for the PDF.
 *
 * Role: the chat draws charts with recharts, which needs a page; here the same data becomes a vector drawing
 * with the look of the AION_Agents PDF (lines and bars on a light grid, brand colour first). `pie` and
 * `scatter` exist only on the desktop (`render_chart` tool) and follow the rules of `SessionCharts.tsx`.
 * Used by: `render.ts`.
 */
import type { ChartPayload } from '@/domain/sse/types'
import { dateParts } from './labels'
import { CHART_COLORS, CONTENT_W, MM, MUTED, RULE, SANS } from './theme'

/** A long series is thinned to this many points: paper shows no more. */
const MAX_POINTS = 160
/** Labels along the horizontal axis. */
const MAX_LABELS = 6
const MAX_SERIES = 8
/** Slices of a pie, each needing its own row in the legend. */
const MAX_SLICES = 12
const LEGEND_COLUMNS = 4
const GRID = '#EDEDF0'
const FONT_SIZE = 6.5

interface Series {
  name: string
  values: number[]
}

/** A number, also when written as text; null for anything else. */
function toNumber(value: unknown): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Horizontal values and numeric series of a chart. Without `series_keys` every numeric column is a series. A
 * missing value repeats the previous one: the lines have no gaps.
 */
export function chartSeries(chart: ChartPayload): { xs: unknown[]; series: Series[] } {
  let rows = (chart.data ?? []).filter((r) => r && typeof r === 'object')
  if (rows.length === 0) return { xs: [], series: [] }
  const xKey = chart.x_key || 'index'
  const keys = chart.series_keys?.length
    ? chart.series_keys
    : Object.keys(rows[0]).filter((k) => k !== xKey && toNumber(rows[0][k]) !== null)
  const step = Math.ceil(rows.length / MAX_POINTS)
  rows = rows.filter((_, i) => i % step === 0)
  const series = keys.slice(0, MAX_SERIES).flatMap((name): Series[] => {
    if (rows.every((r) => toNumber(r[name]) === null)) return []
    let last = 0
    return [{ name, values: rows.map((r) => (last = toNumber(r[name]) ?? last)) }]
  })
  return { xs: rows.map((r, i) => r[xKey] ?? i), series }
}

/** Axis value without a long tail: `12.5k`, `3.2M`. */
export function compactNumber(value: number): string {
  const size = Math.abs(value)
  for (const [limit, suffix] of [[1e9, 'G'], [1e6, 'M'], [1e3, 'k']] as const) {
    if (size >= limit) return `${Number((value / limit).toFixed(1))}${suffix}`
  }
  return String(Number(value.toFixed(size < 10 ? 2 : 0)))
}

/** Horizontal label: a Unix time becomes an hour or a date in the reader's zone, a long text is cut. */
function xLabel(value: unknown, spanSeconds: number, timeZone: string): string {
  const n = toNumber(value)
  if (n !== null && n > 1e9) {
    // Above 1e12 the value is in milliseconds.
    const d = dateParts(new Date(n > 1e12 ? n : n * 1000), timeZone)
    return spanSeconds <= 86_400 ? d.time : `${d.day}/${d.month} ${d.time}`
  }
  const text = String(value)
  return text.length > 16 ? text.slice(0, 16).replace('T', ' ') : text
}

/** Round axis steps (1, 2, 2.5, 5 × 10ⁿ) that cover the values. */
export function axisTicks(low: number, high: number): number[] {
  const span = high - low || Math.abs(high) || 1
  const raw = span / 4
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power
  const first = Math.floor(low / step)
  const last = Math.max(first + 1, Math.ceil(high / step))
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step)
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const n2 = (value: number) => String(Math.round(value * 100) / 100)
const color = (i: number) => CHART_COLORS[i % CHART_COLORS.length]

function label(x: number, y: number, text: string, anchor: 'start' | 'middle' | 'end' = 'start'): string {
  return `<text x="${n2(x)}" y="${n2(y)}" font-family="${SANS}" font-size="${FONT_SIZE}" fill="${MUTED}" text-anchor="${anchor}">${escapeXml(text)}</text>`
}

/** Pie: the rows are the slices, named by the horizontal key, with the values of the first series. */
function pie(xs: unknown[], values: number[], clean: (text: string) => string): { svg: string; height: number } | null {
  // Zero and negative values have no slice; what does not fit in the legend is added up in the last one.
  let slices = values.map((value, i) => ({ name: clean(String(xs[i])), value })).filter((s) => s.value > 0)
  if (slices.length === 0) return null
  if (slices.length > MAX_SLICES) {
    const rest = slices.slice(MAX_SLICES - 1)
    slices = [...slices.slice(0, MAX_SLICES - 1), { name: '…', value: rest.reduce((sum, s) => sum + s.value, 0) }]
  }
  const height = 62 * MM
  const r = height / 2 - 6
  const cx = CONTENT_W * 0.3
  const cy = height / 2
  const total = slices.reduce((sum, s) => sum + s.value, 0)
  const point = (share: number) => {
    const angle = share * 2 * Math.PI - Math.PI / 2
    return `${n2(cx + r * Math.cos(angle))} ${n2(cy + r * Math.sin(angle))}`
  }
  let done = 0
  const shapes = slices.map((s, i) => {
    const share = s.value / total
    const from = done
    done += share
    // An arc cannot describe a full circle.
    if (share > 0.9999) return `<circle cx="${n2(cx)}" cy="${n2(cy)}" r="${n2(r)}" fill="${color(i)}"/>`
    return `<path d="M ${n2(cx)} ${n2(cy)} L ${point(from)} A ${n2(r)} ${n2(r)} 0 ${share > 0.5 ? 1 : 0} 1 ${point(done)} Z" fill="${color(i)}" stroke="#FFFFFF" stroke-width="0.8"/>`
  })
  const legendX = CONTENT_W * 0.58
  const top = cy - (slices.length * 12) / 2
  const legend = slices.map((s, i) => {
    const y = top + i * 12
    return (
      `<rect x="${n2(legendX)}" y="${n2(y)}" width="6" height="6" fill="${color(i)}"/>` +
      label(legendX + 10, y + 5.5, `${s.name.slice(0, 28)} · ${compactNumber(s.value)} (${Math.round((s.value / total) * 100)}%)`)
    )
  })
  return { svg: shapes.join('') + legend.join(''), height }
}

/**
 * Drawing of a chart as wide as the page text, or null when it has no numbers to show.
 *
 * @param clean reduces a text to the characters of the font
 */
export function chartSvg(chart: ChartPayload, timeZone: string, clean: (text: string) => string): string | null {
  const { xs, series } = chartSeries(chart)
  if (series.length === 0) return null
  const wrap = (body: string, h: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n2(CONTENT_W)}" height="${n2(h)}" viewBox="0 0 ${n2(CONTENT_W)} ${n2(h)}">${body}</svg>`
  const kind = chart.chart_kind ?? 'line'
  if (kind === 'pie') {
    const drawn = pie(xs, series[0].values, clean)
    return drawn && wrap(drawn.svg, drawn.height)
  }

  const legend = series.length > 1 && !chart.legend_off
  const left = 34
  const top = 10
  const width = CONTENT_W - 44
  const height = 62 * MM - 30
  const bottom = top + height
  const legendRows = legend ? Math.ceil(series.length / LEGEND_COLUMNS) : 0
  // Room under the plot for the labels of the axis, then for the legend.
  const total = bottom + 20 + legendRows * 11

  // Vertical axis: it starts from zero unless there are negative values. Stacked bars add up.
  const stacked = kind === 'bar' && Boolean(chart.stacked)
  const all = stacked
    ? xs.flatMap((_, i) => {
        const at = series.map((s) => s.values[i])
        return [at.filter((v) => v > 0).reduce((a, b) => a + b, 0), at.filter((v) => v < 0).reduce((a, b) => a + b, 0)]
      })
    : series.flatMap((s) => s.values)
  const ticks = axisTicks(Math.min(0, ...all), Math.max(0, ...all))
  const [min, max] = [ticks[0], ticks[ticks.length - 1]]
  const yOf = (v: number) => bottom - ((v - min) / (max - min)) * height
  const parts = ticks.map(
    (v) =>
      `<line x1="${left}" y1="${n2(yOf(v))}" x2="${n2(left + width)}" y2="${n2(yOf(v))}" stroke="${v === 0 ? RULE : GRID}" stroke-width="${v === 0 ? 0.8 : 0.4}"/>` +
      label(left - 5, yOf(v) + 2.3, compactNumber(v), 'end'),
  )

  // Horizontal position: scatter follows the numbers, the others give every row the same space.
  const numbers = xs.map(toNumber)
  const numeric = numbers.every((v): v is number => v !== null)
  const [lowX, highX] = numeric ? [Math.min(...numbers), Math.max(...numbers)] : [0, 0]
  const proportional = kind === 'scatter' && numeric && highX > lowX
  const slot = width / xs.length
  const xOf = (i: number) => (proportional ? left + (((numbers[i] as number) - lowX) / (highX - lowX)) * width : left + slot * (i + 0.5))
  // Milliseconds or seconds: decides between hours and dates in the labels.
  const span = numeric ? (highX - lowX) / (highX > 1e12 ? 1000 : 1) : 0
  if (proportional) {
    for (let i = 0; i < MAX_LABELS; i++) {
      const v = lowX + ((highX - lowX) * i) / (MAX_LABELS - 1)
      const text = v > 1e9 ? xLabel(v, span, timeZone) : compactNumber(v)
      parts.push(label(left + (width * i) / (MAX_LABELS - 1), bottom + 11, text, 'middle'))
    }
  } else {
    const every = Math.ceil(xs.length / MAX_LABELS)
    // Few rows: all the labels, as long as they fit side by side.
    const room = Math.max(4, Math.floor((slot * every) / (FONT_SIZE * 0.62)))
    xs.forEach((x, i) => {
      if (i % every === 0) parts.push(label(xOf(i), bottom + 11, clean(xLabel(x, span, timeZone)).slice(0, room), 'middle'))
    })
  }

  if (kind === 'bar') {
    const gap = Math.min(5, slot * 0.2)
    const barWidth = (slot - gap) / (stacked ? 1 : series.length)
    xs.forEach((_, i) => {
      let up = 0
      let down = 0
      series.forEach((s, k) => {
        const v = s.values[i]
        const from = stacked ? (v >= 0 ? up : down) : 0
        if (v >= 0) up += v
        else down += v
        const y = Math.min(yOf(from), yOf(from + v))
        const x = left + slot * i + gap / 2 + (stacked ? 0 : barWidth * k)
        parts.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(barWidth)}" height="${n2(Math.abs(yOf(from + v) - yOf(from)))}" fill="${color(k)}"/>`)
      })
    })
  } else if (kind === 'scatter') {
    series.forEach((s, k) =>
      s.values.forEach((v, i) => parts.push(`<circle cx="${n2(xOf(i))}" cy="${n2(yOf(v))}" r="1.8" fill="${color(k)}" fill-opacity="0.75"/>`)),
    )
  } else {
    series.forEach((s, k) => {
      const points = s.values.map((v, i) => `${n2(xOf(i))} ${n2(yOf(v))}`)
      // One point makes no line.
      if (points.length === 1) parts.push(`<circle cx="${n2(xOf(0))}" cy="${n2(yOf(s.values[0]))}" r="1.8" fill="${color(k)}"/>`)
      else parts.push(`<path d="M ${points.join(' L ')}" fill="none" stroke="${color(k)}" stroke-width="1.2" stroke-linejoin="round"/>`)
    })
  }

  if (legend) {
    const step = width / Math.min(series.length, LEGEND_COLUMNS)
    series.forEach((s, k) => {
      const x = left + step * (k % LEGEND_COLUMNS)
      const y = bottom + 19 + 11 * Math.floor(k / LEGEND_COLUMNS)
      parts.push(`<rect x="${n2(x)}" y="${n2(y)}" width="6" height="6" fill="${color(k)}"/>`, label(x + 9, y + 5.5, clean(s.name).slice(0, 28)))
    })
  }
  return wrap(parts.join(''), total)
}
