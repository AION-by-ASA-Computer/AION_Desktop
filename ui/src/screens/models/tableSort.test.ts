/**
 * Tests of the table's sorting rules (pure functions; the component itself is checked in the browser).
 */
import { describe, expect, it } from 'vitest'
import { compareValues, sortRows, type Column } from './tableSort'

interface Row { name: string; size: number | null }
const columns: Column<Row>[] = [
  { id: 'name', header: 'Name', sort: (r) => r.name, render: (r) => r.name },
  { id: 'size', header: 'Size', sort: (r) => r.size, render: (r) => String(r.size), align: 'right' },
  { id: 'actions', header: '', render: () => null },
]
const rows: Row[] = [{ name: 'b', size: 5 }, { name: 'a', size: null }, { name: 'c', size: 20 }, { name: 'a10', size: 1 }, { name: 'a9', size: 2 }]

describe('table sorting', () => {
  // Scenario: numbers compare as numbers, not as text ("20" must not come before "5").
  it('sorts numbers numerically in both directions', () => {
    expect(sortRows(rows, columns, { column: 'size', dir: 'asc' }).map((r) => r.size)).toEqual([1, 2, 5, 20, null])
    expect(sortRows(rows, columns, { column: 'size', dir: 'desc' }).map((r) => r.size)).toEqual([20, 5, 2, 1, null])
  })

  // Scenario: a row without a value stays at the bottom whichever way the column is sorted.
  it('keeps empty values last', () => {
    expect(compareValues(null, 3, 'asc')).toBeGreaterThan(0)
    expect(compareValues(null, 3, 'desc')).toBeGreaterThan(0)
    expect(compareValues(undefined, null, 'asc')).toBe(0)
  })

  // Scenario: names with digits sort naturally (a9 before a10).
  it('sorts text naturally', () => {
    expect(sortRows(rows, columns, { column: 'name', dir: 'asc' }).map((r) => r.name)).toEqual(['a', 'a9', 'a10', 'b', 'c'])
  })

  // Scenario: no sort, or a column that cannot be sorted, leaves the incoming order untouched.
  it('leaves the order alone without a sortable column', () => {
    expect(sortRows(rows, columns, null)).toBe(rows)
    expect(sortRows(rows, columns, { column: 'actions', dir: 'asc' })).toBe(rows)
  })
})
