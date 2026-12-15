// @vitest-environment happy-dom
/**
 * Test of the dock file preview (`FilePreview`, Phase 5 T4 port of the vendor KhubPdfViewer).
 *
 * `react-pdf` is mocked (pdf.js cannot run under happy-dom), so these tests cover the *desktop*
 * logic: bytes fetched through the `files` port, the text path, the Phase-6 "missing" state for
 * PDFs without bytes, the download affordance and the PDF toolbar once the document reports pages.
 */
import { act, useEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData } from '@/data'
import type { MemoryFilesAdapter } from '@/data/adapters/store/files'
import { DataProvider } from '@/data/DataProvider'
import { FilePreview } from './FilePreview'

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

let root: Root
let host: HTMLElement

/** Render, then flush timers so mocked async effects (onLoadSuccess) settle inside act. */
async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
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
})
