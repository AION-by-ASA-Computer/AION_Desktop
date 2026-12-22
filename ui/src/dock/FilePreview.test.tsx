// @vitest-environment happy-dom
/**
 * Test of the dock file preview (`FilePreview`, Phase 5 T4 port of the vendor KhubPdfViewer).
 *
 * `react-pdf`, `docx-preview` and the pptx renderer are mocked (they need a real browser), so these
 * tests cover the *desktop* logic: bytes fetched through the `files` port, the renderer chosen for
 * each file kind (text, markdown, image, PDF, Word, PowerPoint, spreadsheet via real SheetJS,
 * unsupported), zoom and text search, the "missing" and "too large" states and the download
 * affordance. Match colours and scrolling need a layout engine and are not covered here.
 */
import { act, useEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { utils, write } from 'xlsx'
import { createAppData } from '@/data'
import type { MemoryFilesAdapter } from '@/data/adapters/store/files'
import { DataProvider } from '@/data/DataProvider'
import { FilePreview, MAX_PREVIEW_BYTES } from './FilePreview'
import { DOCX_RENDER_OPTIONS } from './preview/docx-options'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Text of the mocked PDF: "fattura" is on the first and on the last page only. */
const PDF_PAGES = ['Fattura 12', 'pagina due', 'pagina tre', 'pagina quattro', 'totale fattura']

// pdf.js cannot run headless: mock react-pdf with a Document that reports a 5-page A4 file, whose
// pages give their size and text like the real `PDFDocumentProxy`.
vi.mock('react-pdf', () => {
  const pdf = {
    numPages: PDF_PAGES.length,
    getPage: async (n: number) => ({
      getViewport: () => ({ width: 595, height: 842 }),
      getTextContent: async () => ({ items: [{ str: PDF_PAGES[n - 1], hasEOL: false }] }),
    }),
  }
  return {
    pdfjs: { GlobalWorkerOptions: {} },
    Document: ({ children, onLoadSuccess }: { children?: ReactNode; onLoadSuccess?: (d: typeof pdf) => void }) => {
      // Async on purpose (next macrotask): the real pdf.js resolves long after mount.
      useEffect(() => {
        const id = setTimeout(() => onLoadSuccess?.(pdf), 0)
        return () => clearTimeout(id)
      }, [onLoadSuccess])
      return <div data-testid="pdf-document">{children}</div>
    },
    Page: ({ pageIndex, width }: { pageIndex: number; width: number }) => (
      <div data-testid="pdf-page" data-width={width}>{`page ${pageIndex + 1}`}</div>
    ),
  }
})
// Vite `?url` imports need an explicit stub in the test environment.
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'data:text/javascript,' }))
vi.mock('pdfjs-dist/build/pdf.min.mjs?url', () => ({ default: 'data:text/javascript,' }))

// docx-preview needs a real layout engine. Like the real one, the mock empties the containers it gets.
vi.mock('docx-preview', () => ({
  renderAsync: async (_data: unknown, body: HTMLElement, head: HTMLElement) => {
    head.innerHTML = ''
    body.innerHTML = ''
  },
}))

// The pptx renderer needs a real browser: record the options and resolve a viewer whose deck text
// comes from the mocked `buildTextIndex`.
const pptxZoom = vi.fn(async (_percent: number) => {})
const pptxOpen = vi.fn(async (_input: unknown, container: HTMLElement, _opts: Record<string, unknown>) => {
  container.textContent = 'slides'
  const viewer = {
    presentationData: {},
    destroy: vi.fn(),
    setZoom: pptxZoom,
    on: () => viewer,
    off: () => viewer,
    highlightSearchResult: async () => null,
    clearSearchHighlights: vi.fn(),
  }
  return viewer
})
vi.mock('@aiden0z/pptx-renderer', () => ({
  RECOMMENDED_ZIP_LIMITS: {},
  buildTextIndex: () => [{ slideIndex: 0, text: 'Piano vendite' }, { slideIndex: 7, text: 'Vendite e altre vendite' }],
  PptxViewer: { open: (...a: [unknown, HTMLElement, Record<string, unknown>]) => pptxOpen(...a) },
}))

let root: Root
let host: HTMLElement

/** Render, then flush timers so mocked async effects (onLoadSuccess) settle inside act. */
async function flush() {
  const tick = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  // Wait out the loading line (byte loading, then the lazy renderer chunk): under the load of the
  // full suite the dynamic import can take many macrotasks. The Word frame never finishes loading in
  // happy-dom (iframes are disabled), so its presence ends the wait too. Capped so a test that
  // expects a loading state still terminates.
  for (let i = 0; i < 200 && host.querySelector('.animate-pulse') && !host.querySelector('[data-testid="docx-frame"]'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
  }
  // A few more rounds for the renderer's own effects (e.g. react-pdf's onLoadSuccess).
  for (let i = 0; i < 5; i++) await tick()
}

async function render(node: ReactNode) {
  await act(async () => root.render(<DataProvider value={createAppData()}>{node}</DataProvider>))
  await flush()
}

/** Render FilePreview against a data object whose files port was pre-filled by the caller. */
async function renderWith(data: ReturnType<typeof createAppData>, props: { conversationId: string; relativePath: string; name: string }) {
  await act(async () => root.render(<DataProvider value={data}><FilePreview {...props} /></DataProvider>))
  await flush()
}

beforeEach(() => {
  // happy-dom has no ResizeObserver; the PDF page only renders once the container width is known.
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    private cb: (entries: { contentRect: { width: number } }[]) => void
    constructor(cb: (entries: { contentRect: { width: number } }[]) => void) {
      this.cb = cb
    }
    observe() {
      this.cb([{ contentRect: { width: 600 } }])
    }
    unobserve() {}
    disconnect() {}
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('FilePreview', () => {
  /** Scenario: a recorded upload previewed as text renders the stored bytes verbatim. */
  it('renders text uploads through the files port', async () => {
    const data = createAppData()
    ;(data.files as MemoryFilesAdapter).recordUpload('c1', { relative_path: 'uploads/nota.txt', original_name: 'nota.txt', mime: 'text/plain' }, new TextEncoder().encode('riga 1\nriga 2'))
    await renderWith(data, { conversationId: 'c1', relativePath: 'uploads/nota.txt', name: 'nota.txt' })
    expect(host.querySelector('pre')?.textContent).toBe('riga 1\nriga 2')
    expect(host.textContent).toContain('nota.txt')
  })

  /** Scenario: a workspace PDF with no bytes yet shows the explicit unavailable state. */
  it('shows the unavailable state for a PDF without bytes', async () => {
    await render(<FilePreview conversationId="c1" relativePath="workspace/out.pdf" name="out.pdf" />)
    expect(host.querySelector('[data-testid="file-unavailable"]')).not.toBeNull()
    expect(host.querySelector('a[download]')).toBeNull()
  })

  /** Scenario: a PDF opens on page 1 and only the pages near the viewport are drawn. */
  it('renders the PDF toolbar with download once bytes exist', async () => {
    const data = createAppData()
    ;(data.files as MemoryFilesAdapter).recordUpload('c1', { relative_path: 'uploads/doc.pdf', original_name: 'doc.pdf', mime: 'application/pdf' }, new Uint8Array([1, 2, 3]))
    await renderWith(data, { conversationId: 'c1', relativePath: 'uploads/doc.pdf', name: 'doc.pdf' })
    expect(host.querySelector('[data-testid="pdf-document"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="pdf-page"]')?.textContent).toBe('page 1')
    expect(host.querySelectorAll('[data-testid="pdf-page"]').length).toBeLessThan(PDF_PAGES.length)
    expect(host.textContent).toContain(`/ ${PDF_PAGES.length}`) // page count in the header
    expect(host.textContent).toContain('100%') // zoom reset button
    expect(host.querySelector('a[download]')).not.toBeNull() // download enabled with bytes in hand
  })
  /** Record one upload in the memory adapter and render its preview. */
  async function preview(path: string, mime: string, bytes: Uint8Array) {
    const data = createAppData()
    const name = path.split('/').pop() as string
    ;(data.files as MemoryFilesAdapter).recordUpload('c1', { relative_path: path, original_name: name, mime }, bytes)
    await renderWith(data, { conversationId: 'c1', relativePath: path, name })
  }
  const utf8 = (s: string) => new TextEncoder().encode(s)

  /** Scenario: a markdown file is rendered (heading element), with a toggle back to the source. */
  it('renders markdown and can show its source', async () => {
    await preview('uploads/r.md', 'text/markdown', utf8('# Titolo\n\ntesto'))
    expect(host.querySelector('[data-testid="markdown-preview"] h1')?.textContent).toBe('Titolo')
    const sourceBtn = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-pressed') === 'false')
    await act(async () => sourceBtn?.click())
    expect(host.querySelector('pre')?.textContent).toBe('# Titolo\n\ntesto')
  })

  /** Scenario: an image is shown through an <img> pointing at the object URL (never inline SVG). */
  it('renders images through an img element', async () => {
    await preview('uploads/logo.svg', 'image/svg+xml', utf8('<svg xmlns="http://www.w3.org/2000/svg"/>'))
    const img = host.querySelector('img')
    expect(img?.getAttribute('alt')).toBe('logo.svg')
    expect(img?.getAttribute('src')).toMatch(/^blob:/)
    expect(host.querySelector('svg:not(.lucide)')).toBeNull() // only toolbar icons are inline SVG
  })

  /**
   * Scenario: a .docx gets a script-less sandboxed iframe, rendered with altChunks disabled.
   * happy-dom cannot load iframes, so the render options are asserted directly.
   */
  it('renders Word documents in a sandboxed frame', async () => {
    await preview('uploads/a.docx', 'application/octet-stream', new Uint8Array([1]))
    const frame = host.querySelector<HTMLIFrameElement>('[data-testid="docx-frame"]')
    expect(frame?.getAttribute('sandbox')).toBe('allow-same-origin')
    expect(DOCX_RENDER_OPTIONS).toMatchObject({ renderAltChunks: false })
  })

  /**
   * Scenario: our frame styles survive the rendering. docx-preview empties the head it is given, and
   * without our styles its gray padded backdrop shows around the pages.
   * happy-dom cannot load iframes, so the frame gets a stand-in document.
   */
  it('keeps the frame styles that remove the backdrop of Word documents', async () => {
    const frameDoc = document.implementation.createHTMLDocument()
    const contentDocument = vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(frameDoc)
    try {
      await preview('uploads/a.docx', 'application/octet-stream', new Uint8Array([1]))
      expect(frameDoc.head.textContent).toMatch(/\.docx-wrapper \{[^}]*padding: 0 !important/)
    } finally {
      contentDocument.mockRestore()
    }
  })

  /** Scenario: a .pptx goes to the slide renderer with external media blocked and ZIP limits on. */
  it('renders PowerPoint decks with external media blocked', async () => {
    pptxOpen.mockClear()
    await preview('uploads/deck.pptx', 'application/octet-stream', new Uint8Array([1]))
    expect(pptxOpen).toHaveBeenCalledTimes(1)
    expect(pptxOpen.mock.calls[0]?.[2]).toMatchObject({ externalMedia: 'block', zipLimits: {} })
    expect(host.querySelector('[data-testid="pptx-container"]')?.textContent).toBe('slides')
  })

  /** Scenario: a CSV is parsed by SheetJS into a grid with column letters and row numbers. */
  it('renders spreadsheets as a grid', async () => {
    await preview('uploads/data.csv', 'text/csv', utf8('nome,città\nLuca,Torino'))
    const grid = host.querySelector('[data-testid="sheet-grid"]')
    expect(grid?.querySelector('thead')?.textContent).toBe('AB')
    expect(grid?.querySelector('tbody')?.textContent).toContain('città') // UTF-8 preserved
    expect(grid?.querySelector('tbody')?.textContent).toContain('Torino')
  })

  /** Scenario: a binary we cannot render shows the unsupported notice but keeps download. */
  it('shows the unsupported notice for unknown binaries', async () => {
    await preview('uploads/a.zip', 'application/zip', new Uint8Array([1, 2]))
    expect(host.querySelector('[data-testid="file-unsupported"]')).not.toBeNull()
    expect(host.querySelector('a[download]')).not.toBeNull()
  })

  /** Scenario: files over the size cap are not rendered (download still offered). */
  it('does not render files over the size limit', async () => {
    await preview('uploads/big.txt', 'text/plain', new Uint8Array(MAX_PREVIEW_BYTES + 1))
    expect(host.querySelector('[data-testid="file-too-large"]')).not.toBeNull()
    expect(host.querySelector('pre')).toBeNull()
    expect(host.querySelector('a[download]')).not.toBeNull()
  })

  /** Scenario: the memory adapter cannot open files with an OS app, so the action is hidden. */
  it('hides "open with system app" when the port cannot open files', async () => {
    await preview('uploads/doc.pdf', 'application/pdf', new Uint8Array([1]))
    expect(host.querySelector('[aria-label="dock.file.open_external"], [title="Open with system app"]')).toBeNull()
  })

  /** Toolbar button by the start of its English label (the rest is the shortcut). */
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)
  const click = (label: string) => act(async () => button(label)?.click())
  const searchStatus = () => host.querySelector('[data-testid="search-status"]')?.textContent

  /** Open the search and type like a user, then wait for the debounce and the renderer's answer. */
  async function search(text: string) {
    if (!host.querySelector('[role="search"]')) await click('Search in document')
    const input = host.querySelector<HTMLInputElement>('[role="search"] input') as HTMLInputElement
    await act(async () => {
      // React tracks the value through the instance setter: bypass it so it sees a real change.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 200))
    })
    await flush()
  }

  describe('zoom', () => {
    /** Scenario: the buttons step by 25%, the text grows with them, the percentage resets. */
    it('zooms text and resets', async () => {
      await preview('uploads/a.txt', 'text/plain', utf8('ciao'))
      const size = () => parseFloat(host.querySelector('pre')?.style.fontSize ?? '')
      const base = size()
      await click('Zoom in')
      expect(host.textContent).toContain('125%')
      expect(size()).toBeCloseTo(base * 1.25)
      await click('Reset zoom')
      expect(size()).toBeCloseTo(base)
    })

    /** Scenario: PDF pages are redrawn wider (600 = mocked dock width). */
    it('zooms PDF pages', async () => {
      await preview('uploads/doc.pdf', 'application/pdf', new Uint8Array([1]))
      await click('Zoom in')
      expect(host.querySelector('[data-testid="pdf-page"]')?.getAttribute('data-width')).toBe('750')
    })

    /** Scenario: decks are zoomed by the slide library, which expects a percentage. */
    it('zooms PowerPoint through the library', async () => {
      await preview('uploads/deck.pptx', 'application/octet-stream', new Uint8Array([1]))
      await click('Zoom out')
      expect(pptxZoom).toHaveBeenLastCalledWith(75)
    })

    /** Scenario: Ctrl+plus works from anywhere, as it did for PDFs only. */
    it('responds to the keyboard', async () => {
      await preview('uploads/a.txt', 'text/plain', utf8('ciao'))
      await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', ctrlKey: true })))
      expect(host.textContent).toContain('125%')
    })

    /** Scenario: zoom belongs to one file; opening another in the same tab starts at 100%. */
    it('starts over for another file', async () => {
      const data = createAppData()
      for (const n of ['a.txt', 'b.txt']) {
        ;(data.files as MemoryFilesAdapter).recordUpload('c1', { relative_path: `uploads/${n}`, original_name: n, mime: 'text/plain' }, utf8(n))
      }
      await renderWith(data, { conversationId: 'c1', relativePath: 'uploads/a.txt', name: 'a.txt' })
      await click('Zoom in')
      await renderWith(data, { conversationId: 'c1', relativePath: 'uploads/b.txt', name: 'b.txt' })
      expect(host.textContent).toContain('100%')
    })
  })

  describe('search', () => {
    /** Scenario: matches ignore case and accents; next/previous wrap around; closing hides the row. */
    it('counts and steps through text matches', async () => {
      await preview('uploads/a.txt', 'text/plain', utf8('Città\ncitta\npaese'))
      await search('citta')
      expect(searchStatus()).toBe('1/2')
      await click('Next match')
      expect(searchStatus()).toBe('2/2')
      await click('Next match')
      expect(searchStatus()).toBe('1/2')
      await click('Previous match')
      expect(searchStatus()).toBe('2/2')
      await click('Close search')
      expect(host.querySelector('[role="search"]')).toBeNull()
    })

    /** Scenario: text that is not there gives a clear message and no navigation. */
    it('says when nothing matches', async () => {
      await preview('uploads/a.txt', 'text/plain', utf8('ciao'))
      await search('zzz')
      expect(searchStatus()).toBe('No results')
      expect(button('Next match')?.disabled).toBe(true)
    })

    /** Scenario: cells are searched, not the row numbers ("2") or column letters ("B"). */
    it('searches spreadsheet cells only', async () => {
      await preview('uploads/data.csv', 'text/csv', utf8('nome,luogo\nLuca,Torino\nAnna,Torino'))
      await search('torino')
      expect(searchStatus()).toBe('1/2')
      await search('2')
      expect(searchStatus()).toBe('No results')
    })

    /** Scenario: a match on another sheet opens that sheet by itself. */
    it('switches sheet to show a match', async () => {
      const wb = utils.book_new()
      utils.book_append_sheet(wb, utils.aoa_to_sheet([['primo']]), 'Uno')
      utils.book_append_sheet(wb, utils.aoa_to_sheet([['secondo']]), 'Due')
      await preview('uploads/b.xlsx', 'application/octet-stream', new Uint8Array(write(wb, { type: 'array', bookType: 'xlsx' })))
      await search('secondo')
      expect(searchStatus()).toBe('1/1')
      expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Due')
    })

    /** Scenario: PDF search covers pages that are not drawn (the second match is on the last one). */
    it('searches the whole PDF', async () => {
      await preview('uploads/doc.pdf', 'application/pdf', new Uint8Array([1]))
      await search('fattura')
      expect(searchStatus()).toBe('1/2')
      await click('Next match')
      expect(searchStatus()).toBe('2/2')
      // happy-dom moves scrollTop without firing the event a browser would send.
      const scroller = host.querySelector('[data-testid="pdf-document"]')?.parentElement
      await act(async () => scroller?.dispatchEvent(new Event('scroll')))
      expect(host.textContent).toContain('page 5') // jumped there
    })

    /** Scenario: PowerPoint search uses the deck's text, including slides not mounted. */
    it('searches PowerPoint slides', async () => {
      await preview('uploads/deck.pptx', 'application/octet-stream', new Uint8Array([1]))
      await search('vendite')
      expect(searchStatus()).toBe('1/3')
    })
  })

  /** Scenario: images can be zoomed but have no text; unsupported files have no toolbar at all. */
  it('shows only the controls that apply to the file', async () => {
    await preview('uploads/p.png', 'image/png', new Uint8Array([1]))
    expect(button('Zoom in')).not.toBeNull()
    expect(button('Search in document')).toBeNull()
    await preview('uploads/a.zip', 'application/zip', new Uint8Array([1]))
    expect(button('Zoom in')).toBeNull()
    expect(button('Search in document')).toBeNull()
  })
})
