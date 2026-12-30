/** Tests of what goes into the exported PDF (`document.ts`) and of its value formats (`labels.ts`, `charts.ts`). */
import { describe, expect, it } from 'vitest'
import type { ChatHistoryMessage, SessionFileRow } from '@/domain/entities'
import { axisTicks, chartSeries, chartSvg, compactNumber } from './charts'
import { buildChatExport, type ChatExportSource } from './document'
import { fileCategory, formatDateTime, formatSize } from './labels'

const at = (minute: number) => `2026-12-11T10:${String(minute).padStart(2, '0')}:00Z`
const row = (relative_path: string, minute = 0): SessionFileRow => ({
  relative_path, name: relative_path.split('/').pop(), size_bytes: 10, modified_ms: Date.parse(at(minute)),
})
const user = (content: string, minute: number, extra: Partial<ChatHistoryMessage> = {}): ChatHistoryMessage => ({
  id: `u${minute}`, role: 'user', content, seq: minute, created_at: at(minute), ...extra,
})
const answer = (minute: number, timeline: ChatHistoryMessage['timeline'], content = ''): ChatHistoryMessage => ({
  id: `a${minute}`, role: 'assistant', content, seq: minute, created_at: at(minute), timeline,
})
const build = (source: Partial<ChatExportSource>) =>
  buildChatExport({
    agentName: 'AION', exportedAt: at(59), messages: [], files: [], inProject: false,
    options: { includeReasoning: false, includeTools: false }, ...source,
  })

const TURN = [
  user('Fammi il report <system-reminder>interno</system-reminder>', 0),
  answer(5, [
    { kind: 'reasoning', id: 'r', content: 'Penso.' },
    { kind: 'tool', id: 't', name: 'bash', input: { code: '1+1' }, output: '2', status: 'done' },
    { kind: 'text', id: 'x', content: 'Ecco.' },
  ]),
  // An answer made only of a tool call.
  answer(7, [{ kind: 'tool', id: 't2', name: 'noop', input: {}, status: 'done' }]),
]

describe('buildChatExport', () => {
  /** Scenario: default options keep questions and answers only; what is left empty disappears. */
  it('keeps questions and answers', () => {
    const doc = build({ messages: TURN })
    expect(doc.title).toBe('Chat')
    expect(doc.turns.map((t) => t.blocks)).toEqual([[{ kind: 'text', text: 'Fammi il report' }], [{ kind: 'text', text: 'Ecco.' }]])
  })

  /** Scenario: with both options reasoning and tool calls appear where they happened. */
  it('adds reasoning and tool calls in order', () => {
    const doc = build({ messages: TURN, options: { includeReasoning: true, includeTools: true } })
    expect(doc.turns.map((t) => t.blocks.map((b) => b.kind))).toEqual([['text'], ['reasoning', 'tool', 'text'], ['tool']])
    expect(doc.turns[1].blocks[1]).toMatchObject({ name: 'bash', input: '{\n  "code": "1+1"\n}', output: '2', isError: false })
  })

  /** Scenario: a huge tool output is cut, saying how much is missing. */
  it('cuts long tool outputs', () => {
    const messages = [answer(1, [{ kind: 'tool', id: 't', name: 'read', input: 'x', output: 'a'.repeat(3500), status: 'done' }])]
    const [block] = build({ messages, options: { includeReasoning: false, includeTools: true } }).turns[0].blocks
    expect(block).toMatchObject({ output: `${'a'.repeat(3000)}\n… (+500 chars)` })
  })

  /**
   * Scenario: a file goes to the answer that produced it, once; scripts and leftovers only to the closing
   * list; internal files (tooling folders, the text extracted from a PDF) nowhere.
   */
  it('lists the files of the chat', () => {
    const messages = [
      user('Leggi', 0, { attachments: [{ relative_path: 'uploads/1/a.pdf', original_name: 'a.pdf', text_path: 'uploads/1/a.pdf.md' }] }),
      answer(5, [
        { kind: 'artifact', id: 'f', title: 'nota', artType: 'text', buffer: '', savedPath: 'C:\\chat\\workspace\\nota.md' },
        { kind: 'text', id: 'x', content: 'Fatto.' },
      ]),
    ]
    const files = [
      row('uploads/1/a.pdf'), row('uploads/1/a.pdf.md'), row('workspace/nota.md', 2), row('workspace/out/report.docx', 3),
      row('workspace/make.py', 3), row('workspace/node_modules/x/index.js', 3),
    ]
    const doc = build({ messages, files })
    expect(doc.uploadedFiles.map((f) => f.path)).toEqual(['uploads/1/a.pdf'])
    expect(doc.generatedFiles.map((f) => [f.path, f.turnNumber])).toEqual([
      ['workspace/nota.md', 2], ['workspace/out/report.docx', 2], ['workspace/make.py', 0],
    ])
    // In the order of the answer: the note was written before the text, the report was found afterwards.
    expect(doc.turns[1].blocks.map((b) => b.kind)).toEqual(['file', 'text', 'file'])
  })

  /** Scenario: in a project the folder holds the user's own documents, which are not results of the chat. */
  it('leaves the other files of a project out', () => {
    const files = [row('workspace/contratto.docx', 0), row('workspace/report.docx', 3)]
    const doc = build({ messages: [user('Vai', 1), answer(5, null, 'Fatto.')], files, inProject: true })
    expect(doc.generatedFiles.map((f) => f.path)).toEqual(['workspace/report.docx'])
  })

  /** Scenario: a file deleted after the answer is still named, as no longer available. */
  it('keeps the name of a deleted file', () => {
    const messages = [answer(5, [{ kind: 'artifact', id: 'f', title: 'x', artType: 'text', buffer: '', savedPath: 'old.md' }])]
    expect(build({ messages }).generatedFiles).toMatchObject([{ name: 'old.md', available: false, sizeBytes: null }])
  })
})

describe('formats of the PDF', () => {
  /** Scenario: UTC times, also when stored without a zone, in the reader's zone and language. */
  it('prints dates', () => {
    expect(formatDateTime('2026-12-11T23:30:00Z', 'it', 'Europe/Rome')).toBe('12/12/2026 00:30')
    expect(formatDateTime('2026-12-11 23:30:00', 'en', 'UTC')).toBe('11 Dec 2026, 23:30')
    expect(formatDateTime(undefined, 'it', 'UTC')).toBe('—')
    expect(formatDateTime(at(0), 'it', 'Not/AZone')).toBe('11/12/2026 10:00')
  })

  it('prints sizes and groups files', () => {
    expect([null, 10, 1536, 5 * 1024 ** 2, 3 * 1024 ** 3].map(formatSize)).toEqual(['—', '10 B', '1.5 KB', '5.0 MB', '3.0 GB'])
    const group = (name: string) => fileCategory({ name, mime: '', path: name, sizeBytes: 1, available: true, turnNumber: 1 })
    expect(['a.docx', 'a.PNG', 'a.py', 'a'].map(group)).toEqual(['documents', 'images', 'scripts', 'documents'])
  })
})

describe('charts of the PDF', () => {
  /** Scenario: series are guessed from the numeric columns and a hole repeats the previous value. */
  it('reads the series', () => {
    const { xs, series } = chartSeries({ x_key: 'm', data: [{ m: 'Gen', a: 1, nota: 'x' }, { m: 'Feb', a: null }, { m: 'Mar', a: '3' }] })
    expect(xs).toEqual(['Gen', 'Feb', 'Mar'])
    expect(series).toEqual([{ name: 'a', values: [1, 1, 3] }])
  })

  it('chooses round axis steps, also below zero', () => {
    expect(axisTicks(0, 143)).toEqual([0, 50, 100, 150])
    expect(axisTicks(-20, 30)).toEqual([-20, 0, 20, 40])
    expect(axisTicks(0, 0).length).toBeGreaterThan(1)
    expect([12_500, 3_200_000, 0.25, 40].map(compactNumber)).toEqual(['12.5k', '3.2M', '0.25', '40'])
  })

  /** Scenario: names written by the model cannot add elements to the drawing; no numbers, no drawing. */
  it('escapes texts and skips charts without numbers', () => {
    const svg = chartSvg({ x_key: 'm', data: [{ m: '<image href="x"/>', a: 1 }] }, 'UTC', (t) => t)
    expect(svg).not.toContain('<image')
    expect(chartSvg({ x_key: 'm', data: [{ m: 'Gen', a: 'n/d' }] }, 'UTC', (t) => t)).toBeNull()
  })
})
