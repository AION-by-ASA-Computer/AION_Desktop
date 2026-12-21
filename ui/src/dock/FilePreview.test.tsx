// @vitest-environment happy-dom
/**
 * Test of the dock file preview (`FilePreview`, Phase 5 T4 port of the vendor KhubPdfViewer).
 *
 * `react-pdf`, `docx-preview` and the pptx renderer are mocked (they need a real browser), so these
 * tests cover the *desktop* logic: bytes fetched through the `files` port, the renderer chosen for
 * each file kind (text, markdown, image, PDF, Word, PowerPoint, spreadsheet via real SheetJS,
 * unsupported), the "missing" and "too large" states and the download affordance.
 */
import { act, useEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData } from '@/data'
import type { MemoryFilesAdapter } from '@/data/adapters/store/files'
import { DataProvider } from '@/data/DataProvider'
import { FilePreview, MAX_PREVIEW_BYTES } from './FilePreview'
import { DOCX_RENDER_OPTIONS } from './preview/docx-options'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// pdf.js cannot run headless: mock react-pdf with a Document that immediately reports 2 pages.
vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: ({ children, onLoadSuccess }: { children?: ReactNode; onLoadSuccess?: (d: { numPages: number }) => void }) => {
    // Async on purpose (next macrotask): a synchronous effect would fire *before* FilePreview's
    // own [pdfUrl] reset effect, which zeroes numPages — the real pdf.js resolves much later.
    useEffect(() => {
      const id = setTimeout(() => onLoadSuccess?.({ numPages: 2 }), 0)
      return () => clearTimeout(id)
    }, [onLoadSuccess])
    return <div data-testid="pdf-document">{children}</div>
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <div data-testid="pdf-page">{`page ${pageNumber}`}</div>,
}))
// Vite `?url` imports need an explicit stub in the test environment.
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'data:text/javascript,' }))
vi.mock('pdfjs-dist/build/pdf.min.mjs?url', () => ({ default: 'data:text/javascript,' }))

// docx-preview needs a real layout engine.
vi.mock('docx-preview', () => ({ renderAsync: async () => {} }))

// The pptx renderer needs a real browser: record the options and resolve a destroyable viewer.
const pptxOpen = vi.fn(async (_input: unknown, container: HTMLElement, _opts: Record<string, unknown>) => {
  container.textContent = 'slides'
  return { destroy: vi.fn() }
})
vi.mock('@aiden0z/pptx-renderer', () => ({
  RECOMMENDED_ZIP_LIMITS: {},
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

  /** Scenario: an upload PDF gets the react-pdf viewer with page/zoom toolbar. */
  it('renders the PDF toolbar with download once bytes exist', async () => {
    const data = createAppData()
    ;(data.files as MemoryFilesAdapter).recordUpload('c1', { relative_path: 'uploads/doc.pdf', original_name: 'doc.pdf', mime: 'application/pdf' }, new Uint8Array([1, 2, 3]))
    await renderWith(data, { conversationId: 'c1', relativePath: 'uploads/doc.pdf', name: 'doc.pdf' })
    expect(host.querySelector('[data-testid="pdf-document"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="pdf-page"]')?.textContent).toBe('page 1')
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
})
