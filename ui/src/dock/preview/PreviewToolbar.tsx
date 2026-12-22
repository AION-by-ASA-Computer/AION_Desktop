/**
 * Controls of the dock file preview: the floating view bar, the search button and the search row.
 *
 * Role: `PreviewViewBar` floats over the bottom of the document and holds what changes how it is
 * seen (the renderer's own control, then zoom), so the header keeps its width for the file name and
 * the actions on the file; `PreviewSearchButton` is one of those header actions and
 * `PreviewSearchBar` the row that appears below the header while searching.
 * All of them only drive the state of `usePreviewControls`; the renderers do the actual work.
 * Used by: `dock/FilePreview.tsx`.
 */
import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Search, X, ZoomIn, ZoomOut } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { PREVIEW_ICON_BUTTON as btn } from './preview-ui'
import { MAX_MATCHES } from './text-search'
import { ZOOM_MIN, type PreviewControls } from './usePreviewControls'

/**
 * The pill over the bottom of the document. Renderers leave room for it below their content.
 * It also hosts `headerSlot`, where a renderer portals its own control (PDF page number, Markdown
 * source toggle).
 */
export function PreviewViewBar({ controls }: { controls: PreviewControls }) {
  const t = useT()
  const { zoom, maxZoom, zoomIn, zoomOut, zoomReset, setHeaderSlot } = controls
  return (
    // The full-width row only centres the pill: it must not swallow clicks meant for the document.
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3">
      <div className="pointer-events-auto flex items-center rounded-xl bg-popover p-1 [box-shadow:var(--preview-float-shadow)]">
        {/* Hidden, divider included, for the kinds that portal nothing here. */}
        <div ref={setHeaderSlot} className="mr-1 flex items-center border-r border-border pr-1 empty:hidden" />
        <button type="button" onClick={zoomOut} disabled={zoom <= ZOOM_MIN} className={btn} aria-label={t('dock.file.zoom_out')} title={t('dock.file.zoom_out')}>
          <ZoomOut size={16} />
        </button>
        {/* The percentage doubles as the reset button. */}
        <button
          type="button"
          onClick={zoomReset}
          className="h-8 w-12 rounded-lg text-center text-xs font-medium tabular-nums text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          aria-label={t('dock.file.zoom_reset')}
          title={t('dock.file.zoom_reset')}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" onClick={zoomIn} disabled={zoom >= maxZoom} className={btn} aria-label={t('dock.file.zoom_in')} title={t('dock.file.zoom_in')}>
          <ZoomIn size={16} />
        </button>
      </div>
    </div>
  )
}

/** Header button that opens and closes the search row. */
export function PreviewSearchButton({ controls }: { controls: PreviewControls }) {
  const t = useT()
  const { searchOpen, openSearch, closeSearch } = controls
  return (
    <button
      type="button"
      onClick={searchOpen ? closeSearch : openSearch}
      className={cn(btn, searchOpen && 'bg-primary/10 text-primary')}
      aria-expanded={searchOpen}
      aria-label={t('dock.file.search')}
      title={t('dock.file.search')}
    >
      <Search size={16} />
    </button>
  )
}

/** Search row: field, "3/12" counter, previous/next and close. Enter, Shift+Enter and Esc work too. */
export function PreviewSearchBar({ controls }: { controls: PreviewControls }) {
  const t = useT()
  const { input, setInput, query, target, result, searchRequests, nextMatch, prevMatch, closeSearch } = controls
  const inputRef = useRef<HTMLInputElement>(null)

  // Opening the search, or pressing Ctrl/Cmd+F again, selects the text so typing replaces it.
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [searchRequests])

  /** Counter text; empty until there is a query, "…" while a long PDF is still being read. */
  function status(): string {
    if (!query) return ''
    if (result.total > 0) {
      const total = result.total >= MAX_MATCHES ? `${MAX_MATCHES}+` : String(result.total)
      return `${Math.min(target.index, result.total - 1) + 1}/${total}`
    }
    if (result.pending) return '…'
    return t(result.noText ? 'dock.file.search_no_text' : 'dock.file.search_no_results')
  }

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border/60 bg-card px-3 py-2" role="search">
      <input
        ref={inputRef}
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (e.shiftKey) prevMatch()
            else nextMatch()
          } else if (e.key === 'Escape') {
            // Esc closes the search only, not whatever else listens for it in the app.
            e.stopPropagation()
            closeSearch()
          }
        }}
        placeholder={t('dock.file.search_placeholder')}
        aria-label={t('dock.file.search_placeholder')}
        autoComplete="off"
        spellCheck={false}
        className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
      />
      <span className="shrink-0 px-1 text-[11px] tabular-nums text-muted-foreground" aria-live="polite" data-testid="search-status">
        {status()}
      </span>
      <button type="button" onClick={prevMatch} disabled={result.total === 0} className={btn} aria-label={t('dock.file.search_prev')} title={t('dock.file.search_prev')}>
        <ChevronUp size={16} />
      </button>
      <button type="button" onClick={nextMatch} disabled={result.total === 0} className={btn} aria-label={t('dock.file.search_next')} title={t('dock.file.search_next')}>
        <ChevronDown size={16} />
      </button>
      <button type="button" onClick={closeSearch} className={btn} aria-label={t('dock.file.search_close')} title={t('dock.file.search_close')}>
        <X size={16} />
      </button>
    </div>
  )
}
