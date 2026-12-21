/**
 * Unit tests for `normalizeChart` (pi/extensions/aion-charts-utils.ts): the validation of the
 * `render_chart` tool arguments. Each test states the scenario it covers.
 */
import { describe, expect, it } from 'vitest'
import { MAX_CHART_ROWS, normalizeChart } from '../../../pi/extensions/aion-charts-utils'

const rows = [
  { month: 'Jan', sales: 10, costs: 7 },
  { month: 'Feb', sales: 12, costs: 8 },
]

describe('normalizeChart', () => {
  it('accepts a bar chart and fills defaults', () => {
    const r = normalizeChart({ title: ' Sales ', chart_kind: 'bar', data: rows })
    expect(r).toMatchObject({ ok: true, chart: { query: 'Sales', chart_kind: 'bar', x_key: 'month', stacked: false, legend_off: false } })
  })

  it('falls back to line for an unknown kind', () => {
    const r = normalizeChart({ chart_kind: 'radar', data: rows })
    expect(r.ok && r.chart.chart_kind).toBe('line')
  })

  it('falls back to the first column when x_key is not in the rows, and filters series_keys', () => {
    const r = normalizeChart({ x_key: 'nope', series_keys: ['sales', 'ghost'], data: rows })
    expect(r.ok && r.chart).toMatchObject({ x_key: 'month', series_keys: ['sales'] })
  })

  it('rejects empty data with a message for the model', () => {
    const r = normalizeChart({ data: [] })
    expect(r.ok).toBe(false)
  })

  it('rejects pie/scatter without numeric values', () => {
    expect(normalizeChart({ chart_kind: 'pie', data: [{ a: 'x', b: 'y' }] }).ok).toBe(false)
    expect(normalizeChart({ chart_kind: 'scatter', data: [{ x: 1, y: 2 }] }).ok).toBe(true)
  })

  it('caps the number of rows', () => {
    const big = Array.from({ length: MAX_CHART_ROWS + 50 }, (_, i) => ({ x: i, y: i }))
    const r = normalizeChart({ data: big })
    expect(r.ok && r.chart.data.length).toBe(MAX_CHART_ROWS)
  })
})
