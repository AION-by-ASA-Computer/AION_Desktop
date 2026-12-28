/**
 * Sorting rules of the model lists: the orders a list offers, value comparison, stable sort.
 *
 * Role: pure functions, unit-tested apart from the components. Used by: ReadyTab and DiscoverTab.
 */

/** A value a list can be sorted by; `null`/`undefined` means "no value" and sorts last. */
export type SortValue = number | string | null | undefined

/** One order the user can choose; its label is `desktop.models.sort.<id>`. */
export interface SortOrder<T> {
  id: string
  by: (row: T) => SortValue
  dir: 'asc' | 'desc'
}

/** Compares two sort values: numbers numerically, text with the locale; empty values always last. */
export function compareValues(a: SortValue, b: SortValue, dir: 'asc' | 'desc'): number {
  const emptyA = a === null || a === undefined || a === ''
  const emptyB = b === null || b === undefined || b === ''
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
  return dir === 'asc' ? order : -order
}

/** Sorts a copy of `rows` by the order called `id`; ties, and all rows for an unknown id, keep the incoming order. */
export function sortRows<T>(rows: T[], orders: readonly SortOrder<T>[], id: string): T[] {
  const order = orders.find((o) => o.id === id)
  return order ? [...rows].sort((x, y) => compareValues(order.by(x), order.by(y), order.dir)) : rows
}
