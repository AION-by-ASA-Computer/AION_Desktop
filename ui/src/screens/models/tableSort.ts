/**
 * Sorting rules shared by the model tables: column definition, order comparison, stable sort.
 *
 * Role: pure functions kept apart from the `DataTable` component (which only renders) so they can
 * be unit-tested and so the component file exports only a component.
 * Used by: DataTable, and the tabs that declare columns (ReadyTab, DiscoverTab, HfBrowser).
 */
import type { ReactNode } from 'react'

/** A value a column can be sorted by; `null`/`undefined` means "no value" and sorts last. */
export type SortValue = number | string | null | undefined

export interface Column<T> {
  id: string
  /** Header text (already translated). */
  header: string
  /** What the column sorts by; omit for a column that cannot be sorted (actions). */
  sort?: (row: T) => SortValue
  /** The cell content. */
  render: (row: T) => ReactNode
  /** Right-align numbers. */
  align?: 'right'
  /** Extra classes for header and cells (width, sticky position). */
  className?: string
  /**
   * How soon the column gives way when the table is narrow (measured on the table's own width, not
   * the window's): `low` columns hide below 900 px, `mid` below 700 px; unmarked columns stay.
   * This keeps the table readable without horizontal scrolling at ordinary window sizes.
   */
  priority?: 'mid' | 'low'
}

export interface Sort {
  column: string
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

/** Sorts a copy of `rows` by the column; a stable sort keeps the incoming order for ties. */
export function sortRows<T>(rows: T[], columns: Column<T>[], sort: Sort | null): T[] {
  const col = sort ? columns.find((c) => c.id === sort.column) : undefined
  if (!sort || !col?.sort) return rows
  const by = col.sort
  return [...rows].sort((x, y) => compareValues(by(x), by(y), sort.dir))
}

