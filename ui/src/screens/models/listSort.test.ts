/** Tests of the sorting rules of the model lists (pure functions). */
import { describe, expect, it } from 'vitest'
import { compareValues, sortRows, type SortOrder } from './listSort'

interface Row { name: string; size: number | null }
const orders: SortOrder<Row>[] = [
  { id: 'name', by: (r) => r.name, dir: 'asc' },
  { id: 'smallest', by: (r) => r.size, dir: 'asc' },
  { id: 'largest', by: (r) => r.size, dir: 'desc' },
]
const rows: Row[] = [{ name: 'b', size: 5 }, { name: 'a', size: null }, { name: 'c', size: 20 }, { name: 'a10', size: 1 }, { name: 'a9', size: 2 }]

describe('list sorting', () => {
  // Scenario: numbers compare as numbers, not as text ("20" must not come before "5").
  it('sorts numbers numerically in both directions', () => {
    expect(sortRows(rows, orders, 'smallest').map((r) => r.size)).toEqual([1, 2, 5, 20, null])
    expect(sortRows(rows, orders, 'largest').map((r) => r.size)).toEqual([20, 5, 2, 1, null])
  })

  // Scenario: a row without a value stays at the bottom whatever the direction.
  it('keeps empty values last', () => {
    expect(compareValues(null, 3, 'asc')).toBeGreaterThan(0)
    expect(compareValues(null, 3, 'desc')).toBeGreaterThan(0)
    expect(compareValues(undefined, null, 'asc')).toBe(0)
  })

  // Scenario: names with digits sort naturally (a9 before a10).
  it('sorts text naturally', () => {
    expect(sortRows(rows, orders, 'name').map((r) => r.name)).toEqual(['a', 'a9', 'a10', 'b', 'c'])
  })

  // Scenario: an unknown order leaves the incoming one untouched.
  it('leaves the order alone when it does not know the one asked for', () => {
    expect(sortRows(rows, orders, 'other')).toBe(rows)
  })
})
