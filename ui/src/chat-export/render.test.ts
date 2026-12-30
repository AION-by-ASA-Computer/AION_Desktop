/**
 * Test of the PDF itself: a chat that uses every kind of block is rendered, then read back with the PDF
 * viewer of the app (pdf.js). Set `CHAT_EXPORT_SAMPLE=<file>` to also keep the result and look at it.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ChatHistoryMessage } from '@/domain/entities'
import { buildChatExport, type ExportOptions } from './document'
import { renderChatPdf, type ExportFonts } from './render'

const require = createRequire(import.meta.url)
const font = (name: string) => new Uint8Array(readFileSync(require.resolve(`dejavu-fonts-ttf/ttf/${name}.ttf`)))
const fonts: ExportFonts = {
  regular: font('DejaVuSans'),
  bold: font('DejaVuSans-Bold'),
  italic: font('DejaVuSans-Oblique'),
  boldItalic: font('DejaVuSans-BoldOblique'),
  mono: font('DejaVuSansMono'),
  monoBold: font('DejaVuSansMono-Bold'),
}

/** 1×1 red PNG. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

const ANSWER = `## Vendite del trimestre 🚀

Ecco il **riepilogo** con *note*, ~~errori~~, \`codice_inline\` e un [link](https://example.com/report). ✅ Fatto → ok.

1. Primo punto
   - annidato uno
   - annidato due con testo abbastanza lungo da andare a capo più di una volta dentro la pagina del documento esportato
2. Secondo punto

- [x] completato
- [ ] da fare

| Mese | Vendite | Note |
|:-----|--------:|------|
| Gen | 120 | parola_lunghissima_senza_spazi_che_non_deve_uscire_dalla_colonna_della_tabella |
| Feb | 98 | <br>a capo |

\`\`\`python
def somma(a, b):
    return a + b  # ${'commento lungo '.repeat(12)}
\`\`\`

> Una citazione.

---

<script>alert(1)</script>Testo <b>finale</b>.`

const months = ['Gen', 'Feb', 'Mar', 'Apr']
const chart = (chart_kind: 'line' | 'bar' | 'pie' | 'scatter', stacked = false) => ({
  kind: 'chart' as const,
  id: `${chart_kind}${stacked}`,
  chart: {
    chart_kind,
    stacked,
    x_key: 'mese',
    y_label: 'Vendite',
    data: months.map((mese, i) => ({ mese: chart_kind === 'scatter' ? i * 3 : mese, nord: 120 - i * 20, sud: 40 + i * 25 })),
  },
})

const at = (minute: number) => `2026-12-11T10:${String(minute).padStart(2, '0')}:00Z`
const messages: ChatHistoryMessage[] = [
  {
    id: 'u1', role: 'user', seq: 1, created_at: at(0),
    content: 'Fammi il report delle vendite.\n\nCon un grafico, per favore.',
    attachments: [{ relative_path: 'uploads/u/dati.xlsx', original_name: 'dati.xlsx', mime: 'application/vnd.ms-excel' }],
  },
  {
    id: 'a1', role: 'assistant', seq: 2, created_at: at(5), content: ANSWER,
    timeline: [
      { kind: 'reasoning', id: 'r', content: 'Penso ai totali.\n\nPoi al grafico.' },
      { kind: 'tool', id: 't', name: 'bash', input: { command: 'python report.py' }, output: '{"ok":true}', status: 'done' },
      { kind: 'tool', id: 't2', name: 'read', input: { path: 'x' }, error: 'file mancante', isError: true, status: 'error' },
      { kind: 'text', id: 'x', content: ANSWER },
      chart('line'), chart('bar'), chart('bar', true), chart('pie'), chart('scatter'),
    ],
  },
  { id: 'u2', role: 'user', seq: 3, created_at: at(6), content: 'Grazie!' },
  { id: 'a2', role: 'assistant', seq: 4, created_at: at(7), content: 'Prego. 日本' },
]

/** Renders the sample chat and returns the text of each page. */
async function pages(options: ExportOptions): Promise<string[]> {
  const doc = buildChatExport({
    title: 'Report vendite', agentName: 'AION', createdAt: at(0), exportedAt: '2026-12-30T15:18:00Z', messages, inProject: false, options,
    files: [
      { relative_path: 'uploads/u/dati.xlsx', name: 'dati.xlsx', size_bytes: 2048 },
      { relative_path: 'workspace/report.pdf', name: 'report.pdf', mime: 'application/pdf', size_bytes: 1536, modified_ms: Date.parse(at(3)) },
      { relative_path: 'workspace/logo.png', name: 'logo.png', mime: 'image/png', size_bytes: 70, modified_ms: Date.parse(at(3)) },
      { relative_path: 'workspace/report.py', name: 'report.py', size_bytes: 10, modified_ms: Date.parse(at(2)) },
    ],
  })
  const bytes = await renderChatPdf({
    doc, fonts, lang: 'it', timeZone: 'Europe/Rome', previews: { 'workspace/logo.png': { dataUrl: PIXEL, width: 1, height: 1 } },
  })
  const sample = process.env.CHAT_EXPORT_SAMPLE
  if (sample && options.includeTools) writeFileSync(sample, bytes)
  const pdf = await getDocument({ data: bytes, verbosity: 0 }).promise
  return Promise.all(
    Array.from({ length: pdf.numPages }, async (_, i) => {
      const { items } = await (await pdf.getPage(i + 1)).getTextContent()
      return items.map((item) => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ')
    }),
  )
}

describe('exported PDF', () => {
  let plain: string[]
  let full: string[]
  beforeAll(async () => {
    plain = await pages({ includeReasoning: false, includeTools: false })
    full = await pages({ includeReasoning: true, includeTools: true })
  })

  /** Scenario: default options. The conversation and its files are there, the internals are not. */
  it('prints questions, answers and files', () => {
    const text = plain.join(' ')
    for (const part of ['Report vendite', 'Fammi il report delle vendite.', 'Vendite del trimestre', 'somma(a, b)', 'annidato uno', 'File della chat', 'dati.xlsx', 'report.pdf', 'report.py', 'Grafico']) {
      expect(text).toContain(part)
    }
    expect(text).not.toContain('Penso ai totali')
    expect(text).not.toContain('python report.py')
  })

  /** Scenario: times are printed in the reader's zone and every page is numbered over the total. */
  it('prints local times and page numbers', () => {
    expect(plain[0]).toContain('11/12/2026 11:00')
    plain.forEach((page, i) => expect(page).toContain(`Pagina ${i + 1} di ${plain.length}`))
  })

  /** Scenario: both options on. Reasoning and tool calls, with the failed one marked, join the answer. */
  it('adds reasoning and tool calls on request', () => {
    const text = full.join(' ')
    for (const part of ['Penso ai totali', 'python report.py', 'file mancante', 'errore', 'Include: ragionamento, chiamate agli strumenti']) {
      expect(text).toContain(part)
    }
  })

  /** Scenario: characters the font cannot draw, and HTML in an answer, never reach the page as they are. */
  it('drops emoji it cannot draw and never runs HTML', () => {
    const text = plain.join(' ')
    expect(text).not.toContain('🚀')
    expect(text).toContain('Prego. ??')
    expect(text).not.toContain('alert(1)')
    expect(text).toContain('finale')
  })
})
