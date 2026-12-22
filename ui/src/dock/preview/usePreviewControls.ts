/**
 * Zoom and text-search state of the dock file preview.
 *
 * Role: one state shared by the toolbar (`PreviewToolbar.tsx`) and the renderer of the current file.
 * The toolbar changes zoom and query; the renderer applies them its own way (canvas, iframe, table,
 * slides) and reports how many matches it found. It also owns the keyboard shortcuts:
 * Ctrl/Cmd +/−/0 for zoom and Ctrl/Cmd+F for search.
 * Created by `dock/FilePreview.tsx`, which remounts per file, so zoom and search start fresh.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 3
export const ZOOM_STEP = 0.25
/** Pause after the last keystroke before searching: indexing a long document takes a moment. */
const SEARCH_DEBOUNCE_MS = 150

/**
 * The match to show. A new object is created on every move, even to the same index, so renderers
 * can tell "go there (again)" from an unrelated re-render.
 */
export type SearchTarget = { index: number }

/** What a renderer found; `pending` = still reading, `noText` = nothing to search (scanned PDF). */
export type SearchResult = { total: number; pending?: boolean; noText?: boolean }

const NO_RESULT: SearchResult = { total: 0 }

export type PreviewControls = {
  /** Zoom factor; 1 = fitted to the dock width. */
  zoom: number
  maxZoom: number
  setZoom: (zoom: number) => void
  zoomIn: () => void
  zoomOut: () => void
  zoomReset: () => void
  searchOpen: boolean
  /** Increases each time search is requested, so the field takes the focus even if already open. */
  searchRequests: number
  /** Text in the search field. */
  input: string
  setInput: (text: string) => void
  /** Text to search for now: debounced, and empty while search is closed. */
  query: string
  target: SearchTarget
  result: SearchResult
  openSearch: () => void
  closeSearch: () => void
  nextMatch: () => void
  prevMatch: () => void
  /** Called by the renderer whenever its matches for `query` change. */
  reportResult: (result: SearchResult) => void
  /** Called by the renderer when the file cannot be shown: hides zoom and search. */
  reportFailure: () => void
  failed: boolean
  /** Header element where a renderer portals its own controls (PDF page number, Markdown source). */
  headerSlot: HTMLElement | null
  setHeaderSlot: (el: HTMLElement | null) => void
}

type Options = {
  /** The file can be zoomed / searched: also gates the shortcuts. */
  canZoom: boolean
  canSearch: boolean
  /** Upper zoom limit; images need more than the default to reach their real size. */
  maxZoom?: number
}

/** On macOS Ctrl+F moves the text cursor, so only Cmd+F may open the search there. */
const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent)

export function usePreviewControls({ canZoom, canSearch, maxZoom = ZOOM_MAX }: Options): PreviewControls {
  const [zoom, setZoomState] = useState(1)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchRequests, setSearchRequests] = useState(0)
  const [input, setInputState] = useState('')
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<SearchTarget>({ index: 0 })
  const [result, setResult] = useState<SearchResult>(NO_RESULT)
  const [failed, setFailed] = useState(false)
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null)
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined)

  const setZoom = useCallback((z: number) => setZoomState(Math.min(maxZoom, Math.max(ZOOM_MIN, z))), [maxZoom])
  // Buttons move to the next multiple of the step: the image "actual size" can leave odd values.
  const zoomIn = useCallback(
    () => setZoomState((z) => Math.min(maxZoom, (Math.floor(z / ZOOM_STEP + 0.001) + 1) * ZOOM_STEP)),
    [maxZoom],
  )
  const zoomOut = useCallback(
    () => setZoomState((z) => Math.max(ZOOM_MIN, (Math.ceil(z / ZOOM_STEP - 0.001) - 1) * ZOOM_STEP)),
    [],
  )
  const zoomReset = useCallback(() => setZoomState(1), [])

  /** Start a search from its first match. */
  const search = useCallback((text: string) => {
    clearTimeout(debounce.current)
    setQuery(text.trim())
    setTarget({ index: 0 })
  }, [])
  const setInput = useCallback(
    (text: string) => {
      setInputState(text)
      clearTimeout(debounce.current)
      debounce.current = setTimeout(() => search(text), SEARCH_DEBOUNCE_MS)
    },
    [search],
  )
  useEffect(() => () => clearTimeout(debounce.current), [])

  const openSearch = useCallback(() => {
    setSearchRequests((n) => n + 1)
    if (searchOpen) return
    setSearchOpen(true)
    // The previous text is still in the field: show its matches again.
    search(input)
  }, [search, searchOpen, input])
  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    search('')
  }, [search])

  const { total } = result
  const step = useCallback(
    (delta: number) => {
      if (total > 0) setTarget((cur) => ({ index: (Math.min(cur.index, total - 1) + delta + total) % total }))
    },
    [total],
  )
  const nextMatch = useCallback(() => step(1), [step])
  const prevMatch = useCallback(() => step(-1), [step])

  const reportResult = useCallback((r: SearchResult) => setResult(r), [])
  const reportFailure = useCallback(() => setFailed(true), [])

  const zoomEnabled = canZoom && !failed
  const searchEnabled = canSearch && !failed
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey) return
      let action: (() => void) | null = null
      if (zoomEnabled && (e.key === '=' || e.key === '+')) action = zoomIn
      else if (zoomEnabled && e.key === '-') action = zoomOut
      else if (zoomEnabled && e.key === '0') action = zoomReset
      else if (searchEnabled && !e.shiftKey && e.key.toLowerCase() === 'f' && (isMac ? e.metaKey : e.ctrlKey)) action = openSearch
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [zoomEnabled, searchEnabled, zoomIn, zoomOut, zoomReset, openSearch])

  return useMemo(
    () => ({
      zoom, maxZoom, setZoom, zoomIn, zoomOut, zoomReset,
      searchOpen, searchRequests, input, setInput, query, target, result,
      openSearch, closeSearch, nextMatch, prevMatch,
      reportResult, reportFailure, failed, headerSlot, setHeaderSlot,
    }),
    [
      zoom, maxZoom, setZoom, zoomIn, zoomOut, zoomReset,
      searchOpen, searchRequests, input, setInput, query, target, result,
      openSearch, closeSearch, nextMatch, prevMatch,
      reportResult, reportFailure, failed, headerSlot,
    ],
  )
}
