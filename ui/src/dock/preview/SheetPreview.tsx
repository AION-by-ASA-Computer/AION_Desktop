/**
 * Spreadsheet renderer of the dock file preview (xlsx/xlsm/xlsb/xls/ods/csv/tsv), built on
 * SheetJS Community Edition (Apache-2.0, installed from the official cdn.sheetjs.com tarball:
 * the `xlsx` package on the npm registry is stale and has known advisories).
 *
 * Role: one tab per sheet, a grid with Excel-like column letters/row numbers and a sticky header,
 * showing each cell's *formatted* text (as Excel displays it). Read-only. The toolbar search covers
 * every sheet, counts one match per cell and opens the sheet of the active one.
 * Limits: parsing stops at {@link MAX_ROWS} rows and the grid shows at most {@link MAX_COLS}
 * columns — a DOM table with more cells would freeze the WebView; a notice says when it happens.
 * Loaded lazily by `dock/FilePreview.tsx` (SheetJS stays out of the main bundle).
 */
import { memo, useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { read, utils, type WorkBook } from 'xlsx'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { clearHighlights, paintHighlights, scrollToTarget } from './highlight'
import { PREVIEW_NOTICE } from './preview-ui'
import { foldText, MAX_MATCHES } from './text-search'
import type { PreviewControls, SearchTarget } from './usePreviewControls'

/** Rows parsed per sheet (one extra row tells us the sheet was cut). */
const MAX_ROWS = 5000
/** Columns rendered per sheet. */
const MAX_COLS = 200
/** Grid font size at 100% zoom. */
const FONT_SIZE_PX = 11

type Props = {
  bytes: Uint8Array
  /** True for csv/tsv: decoded as UTF-8 text, so accents survive (binary parsing assumes a codepage). */
  delimited: boolean
  controls: PreviewControls
}

/** One sheet ready for the grid. */
type SheetGrid = { rows: string[][]; cols: number; truncated: boolean }

/** Parse the workbook once per file; null when SheetJS cannot read it. */
function parseWorkbook(bytes: Uint8Array, delimited: boolean): WorkBook | null {
  try {
    return delimited
      ? read(new TextDecoder().decode(bytes), { type: 'string', sheetRows: MAX_ROWS + 1, dense: true })
      : read(bytes, { type: 'array', sheetRows: MAX_ROWS + 1, dense: true, cellDates: true })
  } catch {
    return null
  }
}

/** Formatted cell text of one sheet, cut to the display limits. */
function toGrid(wb: WorkBook, sheetName: string): SheetGrid {
  const ws = wb.Sheets[sheetName]
  if (!ws) return { rows: [], cols: 0, truncated: false }
  const all = utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: true })
  const width = all.reduce((m, r) => Math.max(m, r.length), 0)
  const cols = Math.min(width, MAX_COLS)
  const rows = all.slice(0, MAX_ROWS).map((r) => Array.from({ length: cols }, (_, i) => String(r[i] ?? '')))
  return { rows, cols, truncated: all.length > MAX_ROWS || width > MAX_COLS }
}

/** A cell that contains the searched text. */
type CellMatch = { sheet: number; row: number; col: number }

export function SheetPreview({ bytes, delimited, controls }: Props) {
  const t = useT()
  const { zoom, query, target, reportResult, reportFailure } = controls
  const scrollRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const wb = useMemo(() => parseWorkbook(bytes, delimited), [bytes, delimited])
  const [active, setActive] = useState(0)
  const sheetName = wb?.SheetNames[active] ?? ''
  const grid = useMemo(() => (wb ? toGrid(wb, sheetName) : null), [wb, sheetName])
  useEffect(() => {
    if (!wb) reportFailure()
  }, [wb, reportFailure])

  // --- Search: on the data of every sheet, so column letters and row numbers never match. ---------

  const searching = query !== ''
  // Prepared at the first search and kept while searching: folding every cell is the slow part.
  const folded = useMemo(
    () => (wb && searching ? wb.SheetNames.map((n) => toGrid(wb, n).rows.map((row) => row.map((v) => foldText(v).folded))) : []),
    [wb, searching],
  )
  const matches = useMemo(() => {
    const all: CellMatch[] = []
    const needle = foldText(query).folded.trim()
    if (!needle) return all
    for (const [sheet, rows] of folded.entries()) {
      for (const [row, cells] of rows.entries()) {
        for (const [col, text] of cells.entries()) {
          if (!text.includes(needle)) continue
          all.push({ sheet, row, col })
          if (all.length >= MAX_MATCHES) return all
        }
      }
    }
    return all
  }, [folded, query])
  useEffect(() => reportResult({ total: matches.length }), [matches, reportResult])

  // Moving to a match opens its sheet; the user stays free to change tab until the next move.
  const current = matches[Math.min(target.index, matches.length - 1)]
  const [seenTarget, setSeenTarget] = useState(target)
  if (current && seenTarget !== target) {
    setSeenTarget(target)
    setActive(current.sheet)
  }

  // Colour the matching cells of the open sheet and bring the active one into view.
  const scrolledTo = useRef<SearchTarget>(null)
  useEffect(() => {
    const table = tableRef.current
    if (!table || matches.length === 0) return
    const rangeOf = (m: CellMatch) => {
      // +1: the header row and the row-number column are cells of the table too.
      const cell = table.rows[m.row + 1]?.cells[m.col + 1]
      if (!cell) return null
      const range = document.createRange()
      range.selectNodeContents(cell)
      return range
    }
    const onSheet = matches.filter((m) => m.sheet === active)
    const activeRange = current?.sheet === active ? rangeOf(current) : null
    paintHighlights(window, onSheet.map(rangeOf).filter((r) => r !== null), activeRange)
    if (activeRange && scrollRef.current && scrolledTo.current !== target) {
      scrolledTo.current = target
      scrollToTarget(activeRange, scrollRef.current)
    }
    return () => clearHighlights(window)
  }, [matches, current, target, active])

  if (!wb || !grid) {
    return <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
  }

  return (
    <>
      {/* Sheet tabs (hidden for single-sheet files such as CSV). */}
      {wb.SheetNames.length > 1 ? (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/60 px-3 py-1.5" role="tablist">
          {wb.SheetNames.map((n, i) => (
            <button
              key={n}
              type="button"
              role="tab"
              aria-selected={i === active}
              onClick={() => setActive(i)}
              className={cn(
                'shrink-0 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                // The open sheet is the raised one, joined by colour to the grid below.
                i === active ? 'preview-sheet bg-card text-foreground' : 'text-muted-foreground hover:bg-card/60 hover:text-foreground',
              )}
            >
              {n}
            </button>
          ))}
        </div>
      ) : null}
      {grid.truncated ? (
        <p className={PREVIEW_NOTICE}>{t('dock.file.sheet_truncated', { rows: MAX_ROWS, cols: MAX_COLS })}</p>
      ) : null}
      {grid.rows.length === 0 ? (
        <p className="p-6 text-center text-xs text-muted-foreground">{t('dock.file.sheet_empty')}</p>
      ) : (
        // A grid has no pages: it fills the view, with room below for the view bar.
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-card pb-16" style={{ fontSize: `${FONT_SIZE_PX * zoom}px` }}>
          <SheetTable ref={tableRef} grid={grid} />
        </div>
      )}
    </>
  )
}

/**
 * The grid of one sheet. Memoized: it can hold a million cells, and typing in the search field or
 * zooming must not render them again. Every size is in `em`, so the parent zooms it by font size.
 */
const SheetTable = memo(function SheetTable({ grid, ref }: { grid: SheetGrid; ref: Ref<HTMLTableElement> }) {
  const cell = 'border-b border-r border-border/60 px-[0.7em] py-[0.18em] whitespace-nowrap'
  const head = 'sticky top-0 z-10 bg-muted text-center font-medium text-muted-foreground'
  return (
    <table ref={ref} className="border-separate border-spacing-0 font-mono text-foreground" data-testid="sheet-grid">
      <thead>
        <tr>
          <th className={cn(cell, head, 'left-0 z-20')} />
          {Array.from({ length: grid.cols }, (_, c) => (
            <th key={c} className={cn(cell, head)}>
              {utils.encode_col(c)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {grid.rows.map((row, r) => (
          <tr key={r}>
            <th className={cn(cell, 'sticky left-0 bg-muted text-right font-medium text-muted-foreground')}>{r + 1}</th>
            {row.map((v, c) => (
              <td key={c} className={cn(cell, 'max-w-[35em] overflow-hidden text-ellipsis')} title={v.length > 40 ? v : undefined}>
                {v}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
})
