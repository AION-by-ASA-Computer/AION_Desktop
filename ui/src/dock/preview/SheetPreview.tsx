/**
 * Spreadsheet renderer of the dock file preview (xlsx/xlsm/xlsb/xls/ods/csv/tsv), built on
 * SheetJS Community Edition (Apache-2.0, installed from the official cdn.sheetjs.com tarball:
 * the `xlsx` package on the npm registry is stale and has known advisories).
 *
 * Role: one tab per sheet, a grid with Excel-like column letters/row numbers and a sticky header,
 * showing each cell's *formatted* text (as Excel displays it). Read-only.
 * Limits: parsing stops at {@link MAX_ROWS} rows and the grid shows at most {@link MAX_COLS}
 * columns — a DOM table with more cells would freeze the WebView; a notice says when it happens.
 * Loaded lazily by `dock/FilePreview.tsx` (SheetJS stays out of the main bundle).
 */
import { useMemo, useState } from 'react'
import { read, utils, type WorkBook } from 'xlsx'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { PREVIEW_NOTICE } from './preview-ui'

/** Rows parsed per sheet (one extra row tells us the sheet was cut). */
const MAX_ROWS = 5000
/** Columns rendered per sheet. */
const MAX_COLS = 200

type Props = {
  bytes: Uint8Array
  /** True for csv/tsv: decoded as UTF-8 text, so accents survive (binary parsing assumes a codepage). */
  delimited: boolean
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

export function SheetPreview({ bytes, delimited }: Props) {
  const t = useT()
  const wb = useMemo(() => parseWorkbook(bytes, delimited), [bytes, delimited])
  const [active, setActive] = useState(0)
  const sheetName = wb?.SheetNames[active] ?? ''
  const grid = useMemo(() => (wb ? toGrid(wb, sheetName) : null), [wb, sheetName])

  if (!wb || !grid) {
    return <p className="p-6 text-center text-sm font-semibold text-destructive">{t('khub_file.error')}</p>
  }

  const cell = 'border-b border-r border-border/60 px-2 py-0.5 whitespace-nowrap'
  const head = 'sticky top-0 z-10 bg-muted text-center font-medium text-muted-foreground'
  return (
    <>
      {/* Sheet tabs (hidden for single-sheet files such as CSV). */}
      {wb.SheetNames.length > 1 ? (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/60 px-2 py-1" role="tablist">
          {wb.SheetNames.map((n, i) => (
            <button
              key={n}
              type="button"
              role="tab"
              aria-selected={i === active}
              onClick={() => setActive(i)}
              className={cn(
                'shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                i === active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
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
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="border-separate border-spacing-0 font-mono text-[11px] text-foreground" data-testid="sheet-grid">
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
                    <td key={c} className={cn(cell, 'max-w-[24rem] overflow-hidden text-ellipsis')} title={v.length > 40 ? v : undefined}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
