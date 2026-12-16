/**
 * Sortable table used by every model list (Ready, Recommended, Hugging Face).
 *
 * Role: one place that knows how to sort by a column (click the header again to reverse), keep
 * empty values last whatever the direction, announce the order to screen readers (`aria-sort`) and
 * show an expandable detail row under a row. Filtering is left to each screen, which passes the
 * already filtered rows: only the screen knows its filters (engine, fit, text...).
 * Used by: ReadyTab, DiscoverTab, HfBrowser.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/cn'
import { sortRows, type Column, type Sort } from './tableSort'

/** Classes that hide a column below a table width (see `Column.priority`). */
const PRIORITY: Record<string, string | undefined> = { mid: 'hidden @[700px]:table-cell', low: 'hidden @[900px]:table-cell' }

interface Props<T> {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  /** Order shown before the user clicks a header. */
  initialSort?: Sort
  /** Accessible name of the table. */
  label: string
  /** Rows whose detail is open (controlled by the screen, so it can open one by itself on an error). */
  expanded?: ReadonlySet<string>
  onToggle?: (key: string) => void
  renderExpanded?: (row: T) => ReactNode
  /** Label for the expand button of a row (e.g. the row's name). */
  rowLabel?: (row: T) => string
  rowClassName?: (row: T) => string | undefined
}

export function DataTable<T>({ rows, columns, rowKey, initialSort, label, expanded, onToggle, renderExpanded, rowLabel, rowClassName }: Props<T>) {
  const [sort, setSort] = useState<Sort | null>(initialSort ?? null)
  const sorted = useMemo(() => sortRows(rows, columns, sort), [rows, columns, sort])
  const hasDetail = Boolean(renderExpanded && onToggle)

  // First click sorts ascending, second reverses.
  const toggleSort = (id: string) => setSort((s) => (s?.column === id ? { column: id, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { column: id, dir: 'asc' }))

  return (
    // `@container` lets columns hide by the table's own width. The scrollbar is styled so it stays
    // visible (macOS hides the default one until you scroll) for the cases where it still overflows.
    <div className="@container overflow-x-auto rounded-2xl border border-border bg-card/60 [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-muted-foreground/40 [&::-webkit-scrollbar-track]:bg-muted/40">
      <table aria-label={label} className="w-full border-collapse text-sm">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            {hasDetail ? <th className="w-8 px-2 py-2" scope="col"><span className="sr-only">{label}</span></th> : null}
            {columns.map((c) => {
              const active = sort?.column === c.id
              const Icon = !active ? ChevronsUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown
              return (
                <th
                  key={c.id}
                  scope="col"
                  aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : c.sort ? 'none' : undefined}
                  className={cn('whitespace-nowrap px-2.5 py-2 font-medium', c.align === 'right' && 'text-right', PRIORITY[c.priority ?? ''], c.className)}
                >
                  {c.sort ? (
                    <button type="button" onClick={() => toggleSort(c.id)} className={cn('focus-ring -mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground', active && 'text-foreground')}>
                      {c.header}
                      <Icon className={cn('h-3 w-3', !active && 'opacity-50')} aria-hidden />
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const key = rowKey(row)
            const open = hasDetail && expanded?.has(key)
            return (
              <RowGroup key={key} className={rowClassName?.(row)} open={Boolean(open)} span={columns.length + (hasDetail ? 1 : 0)} detail={open ? renderExpanded?.(row) : null}>
                {hasDetail ? (
                  <td className="px-2 py-2.5 align-middle">
                    <button type="button" onClick={() => onToggle?.(key)} aria-expanded={open} aria-label={rowLabel?.(row) ?? key} className="focus-ring rounded-md p-1 text-muted-foreground hover:bg-muted">
                      <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} aria-hidden />
                    </button>
                  </td>
                ) : null}
                {columns.map((c) => (
                  <td key={c.id} className={cn('px-2.5 py-2 align-middle', c.align === 'right' && 'whitespace-nowrap text-right tabular-nums', PRIORITY[c.priority ?? ''], c.className)}>
                    {c.render(row)}
                  </td>
                ))}
              </RowGroup>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** A table row plus its optional detail row, kept together so React keys them as one unit. */
function RowGroup({ children, className, open, span, detail }: { children: ReactNode; className?: string; open: boolean; span: number; detail: ReactNode }) {
  return (
    <>
      <tr className={cn('border-t border-border/60 hover:bg-muted/30', open && 'bg-muted/20', className)}>{children}</tr>
      {open ? (
        <tr className="bg-muted/20">
          <td colSpan={span} className="px-4 pb-3 pt-0">{detail}</td>
        </tr>
      ) : null}
    </>
  )
}
