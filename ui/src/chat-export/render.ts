/**
 * Lays out the exported chat as a PDF.
 *
 * Role: second half of "Esporta in PDF". The page is the one of AION_Agents (`src/chat_export/pdf.py`):
 * title and data of the chat; every question behind a thin line, on a tinted band with a bar in the brand
 * colour; the answer under the agent's name; reasoning and tool calls as side notes; a closing list of the
 * files with previews of the pictures; page numbers at the bottom. Drawn with pdfmake (MIT) and the DejaVu
 * fonts, because the server's engine is Python. Nothing is downloaded and nothing in the chat is executed.
 * CPU-bound: the app calls it inside `pdf.worker.ts`, so that a long chat does not freeze the window.
 */
import pdfMake from 'pdfmake/build/pdfmake'
import type { Content, Style, TDocumentDefinitions } from 'pdfmake/interfaces'
import { chartSvg } from './charts'
import type { ChatExportDocument, ExportBlock, ExportFile, ExportTurn } from './document'
import { glyphCleaner } from './glyphs'
import { fileCategory, fileKind, formatDateTime, formatSize, labelsFor, type ExportLabels } from './labels'
import { box, CELL_PADDING, codeBlock, markdownContent, rule, TABLE_LAYOUT, type Cleaners } from './markdown'
import {
  ACCENT, ACCENT_TINT, CONTENT_W, ERROR, FAINT, INK, MARGIN_X, MM, MONO, MUTED, PAGE_W, REASONING_INK, RULE, SANS, SURFACE, TEXT_X, type,
} from './theme'

/** Font files (TrueType) the PDF embeds. */
export interface ExportFonts {
  regular: Uint8Array
  bold: Uint8Array
  italic: Uint8Array
  boldItalic: Uint8Array
  mono: Uint8Array
  monoBold: Uint8Array
}

/** A picture of the chat, already converted to a format PDF accepts. */
export interface ImagePreview {
  /** `data:image/png` or `data:image/jpeg` URL. */
  dataUrl: string
  width: number
  height: number
}

/** Everything the layout needs; plain data, so that it can be sent to the worker. */
export interface RenderInput {
  doc: ChatExportDocument
  fonts: ExportFonts
  /** Pictures by file path. */
  previews: Record<string, ImagePreview>
  lang: string
  timeZone: string
}

const PREVIEW_MAX_W = 110 * MM
const PREVIEW_MAX_H = 80 * MM

/** The library also takes this form of the option, which its types do not list. */
const NO_LIGATURES = { liga: false } as unknown as Style['fontFeatures']

/** Above this many characters a first paragraph is allowed to break across pages, away from its label. */
const KEEP_TOGETHER_CHARS = 900
/** Same for a table of files and its title. */
const KEEP_TOGETHER_ROWS = 10

/** Builds the pages out of the document; one instance per export. */
class Builder {
  private readonly L: ExportLabels
  private readonly clean: Cleaners

  constructor(private readonly input: RenderInput) {
    this.L = labelsFor(input.lang)
    this.clean = { sans: glyphCleaner(input.fonts.regular), mono: glyphCleaner(input.fonts.mono) }
  }

  private date(iso: string | undefined): string {
    return formatDateTime(iso, this.input.lang, this.input.timeZone)
  }

  /** Title, agent, dates and number of questions, closed by a line in the brand colour. */
  private cover(): Content[] {
    const { L, clean } = this
    const { doc } = this.input
    const questions = doc.turns.filter((t) => t.role === 'user').length
    const extras = [doc.options.includeReasoning && L.reasoning.toLowerCase(), doc.options.includeTools && L.toolCalls].filter(Boolean)
    const small = { ...type(8.5, 12), color: MUTED }
    return [
      { text: clean.sans(doc.title), bold: true, ...type(19, 24), margin: [0, 0, 0, 4] },
      {
        text: [
          `${L.agent}: `,
          { text: clean.sans(doc.agentName), bold: true },
          `  ·  ${L.created} ${this.date(doc.createdAt)}  ·  ${L.exported} ${this.date(doc.exportedAt)}  ·  ${questions} ${questions === 1 ? L.question : L.questions}`,
        ],
        ...small,
      },
      ...(extras.length > 0 ? [{ text: `${L.includes}: ${extras.join(', ')}`, ...small }] : []),
      rule(CONTENT_W, 1.2, ACCENT, [0, 4 * MM, 0, 2]),
    ]
  }

  private turn(turn: ExportTurn): Content[] {
    const { L, clean } = this
    const isUser = turn.role === 'user'
    const label: Content = {
      text: [
        { text: isUser ? L.you : clean.sans(this.input.doc.agentName), bold: true, color: isUser ? ACCENT : INK },
        ...(turn.createdAt ? [{ text: `  ${this.date(turn.createdAt)}`, color: FAINT, fontSize: 7.5 }] : []),
      ],
      ...type(8.5, 11),
      margin: [0, isUser ? 0 : 2 * MM, 0, 3],
    }
    const body = turn.blocks.flatMap((b) => (isUser && b.kind === 'text' ? [this.question(b.text)] : this.block(b)))
    if (turn.uploads.length > 0) {
      body.push({
        text: [
          { text: `${L.attachments}: `, bold: true },
          ...turn.uploads.flatMap((f, i) => [
            `${i > 0 ? ', ' : ''}${clean.sans(f.name)} `,
            { text: `(${fileKind(f)}, ${formatSize(f.sizeBytes)})`, color: FAINT },
          ]),
        ],
        ...type(8, 11.5),
        color: MUTED,
        margin: [0, 2, 0, 0],
      })
    }
    // The name must not stay alone at the bottom of a page. A long first block is left free to break instead:
    // kept whole, it would leave a large hole behind it.
    const first = turn.blocks[0]
    const short = !first || first.kind === 'file' || first.kind === 'note' || (first.kind === 'text' && first.text.length <= KEEP_TOGETHER_CHARS)
    // Every question opens with a thin line, which must stay with it too.
    const opening: Content[] = isUser ? [rule(CONTENT_W, 0.5, RULE, [0, 3 * MM, 0, 7]), label] : [label]
    return short && body.length > 0 ? [{ stack: [...opening, body[0]], unbreakable: true }, ...body.slice(1)] : [...opening, ...body]
  }

  /** Text of a question, on the tinted band. */
  private question(text: string): Content {
    return box(
      { stack: markdownContent(text, this.clean, CONTENT_W - 20), ...type(10.5, 15) },
      { fill: ACCENT_TINT, bar: { color: ACCENT, width: 2.2 }, padding: [8, 4, 6, 0], margin: [0, 0, 0, 5] },
    )
  }

  private block(b: ExportBlock): Content[] {
    const { L, clean } = this
    const aside = { bold: true, ...type(7.5, 10), color: MUTED, margin: [0, 4, 0, 2] as [number, number, number, number] }
    switch (b.kind) {
      case 'text':
        return markdownContent(b.text, clean)
      case 'reasoning':
        return [
          { text: L.reasoning, ...aside },
          box(
            { stack: markdownContent(b.text, clean, CONTENT_W - 12), italics: true, ...type(8.5, 12.5), color: REASONING_INK },
            { bar: { color: RULE, width: 1.2 }, padding: [9, 0, 0, 0], margin: [0, 0, 0, 4] },
          ),
        ]
      case 'tool':
        return [
          {
            text: [`${L.tool} · `, { text: clean.mono(b.name), font: MONO }, ...(b.isError ? [{ text: `  · ${L.error}`, color: ERROR }] : [])],
            ...aside,
          },
          ...([[L.input, b.input], [L.output, b.output]] as const)
            .filter(([, text]) => text.trim())
            .flatMap(([name, text]) => [{ text: name, ...type(7, 9), color: FAINT }, codeBlock(text, clean.mono, CONTENT_W, 'tool')]),
        ]
      case 'note':
        return [{ text: `${L[b.label]}${b.text ? `: ${clean.sans(b.text)}` : ''}`, italics: true, ...type(8.5, 12), color: MUTED, margin: [0, 0, 0, 4] }]
      case 'file':
        return [
          box(
            {
              text: [
                { text: `${L.generatedFile}: `, bold: true },
                clean.sans(b.file.name),
                { text: ` · ${fileKind(b.file)} · ${formatSize(b.file.sizeBytes)}`, color: MUTED },
              ],
              ...type(8, 11),
            },
            { fill: SURFACE, padding: [6, 3, 6, 3], margin: [0, 2, 0, 6] },
          ),
        ]
      case 'chart': {
        const { chart } = b
        const query = String(chart.query ?? '').trim()
        const svg = chartSvg(chart, this.input.timeZone, clean.sans)
        if (!svg) return this.block({ kind: 'note', label: 'chart', text: query })
        return [
          {
            stack: [
              { svg, width: CONTENT_W, margin: [0, 2 * MM, 0, 1] },
              {
                text: [
                  { text: L.chart, bold: true },
                  ...(chart.y_label ? [` · ${clean.sans(chart.y_label)}`] : []),
                  ...(query ? [' · ', { text: clean.mono(query.length > 160 ? `${query.slice(0, 159)}…` : query), font: MONO, fontSize: 6.5 }] : []),
                ],
                ...type(7.5, 10),
                color: MUTED,
                margin: [0, 0, 0, 6],
              },
            ],
            unbreakable: true,
          },
        ]
      }
    }
  }

  /** Closing section: what the user brought first, then what the agent made, by kind. */
  private files(): Content[] {
    const { L } = this
    const { uploadedFiles, generatedFiles } = this.input.doc
    const groups = [
      { title: L.uploaded, files: uploadedFiles, previews: true },
      ...(['documents', 'images', 'scripts'] as const).map((key) => ({
        title: L[key],
        files: generatedFiles.filter((f) => fileCategory(f) === key),
        previews: key === 'images',
      })),
    ].filter((g) => g.files.length > 0)
    return groups.flatMap((group, i): Content[] => {
      const heading: Content[] =
        i === 0 ? [rule(CONTENT_W, 1.2, ACCENT, [0, 8 * MM, 0, 8]), { text: L.files, bold: true, ...type(14, 18), margin: [0, 0, 0, 2] }] : []
      const title: Content = { text: `${group.title} (${group.files.length})`, bold: true, ...type(10.5, 14), margin: [0, 8, 0, 5] }
      return [
        { stack: [...heading, title, this.fileTable(group.files)], unbreakable: group.files.length <= KEEP_TOGETHER_ROWS },
        ...(group.previews ? this.previews(group.files) : []),
      ]
    })
  }

  private fileTable(files: ExportFile[]): Content {
    const { L, clean } = this
    const cell = type(8, 10.5)
    return {
      table: {
        headerRows: 1,
        keepWithHeaderRows: 1,
        widths: [0.55, 0.15, 0.14, 0.16].map((share) => CONTENT_W * share - CELL_PADDING),
        body: [
          [L.name, L.type, L.size, L.turn].map((text) => ({ text, bold: true, ...cell })),
          ...files.map((f) => [
            {
              text: [
                `${clean.sans(f.name)}\n`,
                { text: clean.mono(f.path), font: MONO, fontSize: 6.5, color: FAINT },
                ...(f.available ? [] : [{ text: ` · ${L.missing}`, fontSize: 6.5, color: FAINT }]),
              ],
              ...cell,
            },
            { text: fileKind(f), ...cell },
            { text: formatSize(f.sizeBytes), ...cell },
            { text: f.turnNumber > 0 ? `#${f.turnNumber}` : '—', ...cell },
          ]),
        ],
      },
      layout: TABLE_LAYOUT,
    }
  }

  private previews(files: ExportFile[]): Content[] {
    return files.flatMap((f): Content[] => {
      const image = this.input.previews[f.path]
      if (!image) return []
      // Small pictures (icons, thumbnails) are enlarged at most twice.
      const scale = Math.min(PREVIEW_MAX_W / image.width, PREVIEW_MAX_H / image.height, image.width > 400 ? 1 : 2)
      return [
        {
          stack: [
            { image: image.dataUrl, width: image.width * scale, height: image.height * scale, margin: [0, 4 * MM, 0, 1.5 * MM] },
            { text: `${this.clean.sans(f.name)}${f.turnNumber > 0 ? ` · #${f.turnNumber}` : ''}`, ...type(7.5, 10), color: MUTED, margin: [0, 0, 0, 8] },
          ],
          unbreakable: true,
        },
      ]
    })
  }

  definition(): TDocumentDefinitions {
    const { L, clean } = this
    const { doc } = this.input
    const title = clean.sans(doc.title)
    const small = { ...type(7.5, 9), color: FAINT }
    const lineWidth = PAGE_W - 2 * MARGIN_X
    return {
      pageSize: 'A4',
      pageMargins: [TEXT_X, 22 * MM + 6, TEXT_X, 20 * MM + 6],
      info: { title: doc.title, author: doc.agentName, subject: 'AION chat export', creator: 'AION' },
      // Without ligatures: some readers lose the "fi" drawn as one glyph when text is copied or searched.
      defaultStyle: { font: SANS, color: INK, ...type(9.5, 14), fontFeatures: NO_LIGATURES },
      // From page 2 on, the title of the chat: a loose page stays identifiable.
      header: (page) =>
        page === 1
          ? null
          : {
              stack: [
                { text: title.length > 90 ? `${title.slice(0, 89)}…` : title, ...small, margin: [0, 0, 0, 2] },
                rule(lineWidth, 0.5, RULE, [0, 0, 0, 0]),
              ],
              margin: [MARGIN_X, 9.5 * MM, MARGIN_X, 0],
            },
      footer: (page, total) => ({
        stack: [
          rule(lineWidth, 0.5, RULE, [0, 0, 0, 4]),
          {
            columns: [
              { width: '*', text: `${clean.sans(doc.agentName)} · ${L.exported} ${this.date(doc.exportedAt)}`, ...small },
              { width: 'auto', text: L.page.replace('{n}', String(page)).replace('{total}', String(total)), ...small },
            ],
          },
        ],
        margin: [MARGIN_X, 7 * MM + 6, MARGIN_X, 0],
      }),
      content: [...this.cover(), ...doc.turns.flatMap((t) => this.turn(t)), ...this.files()],
    }
  }
}

/** Font files inside the PDF library, by the name each is stored under. */
const FONT_FILES: Record<keyof ExportFonts, string> = {
  regular: 'DejaVuSans.ttf',
  bold: 'DejaVuSans-Bold.ttf',
  italic: 'DejaVuSans-Oblique.ttf',
  boldItalic: 'DejaVuSans-BoldOblique.ttf',
  mono: 'DejaVuSansMono.ttf',
  monoBold: 'DejaVuSansMono-Bold.ttf',
}

/** Renders the chat and returns the bytes of the PDF. */
export async function renderChatPdf(input: RenderInput): Promise<Uint8Array<ArrayBuffer>> {
  // Pictures come in as data, so any request the library could make would be unwanted: refuse them all.
  pdfMake.setUrlAccessPolicy(() => false)
  const vfs: Record<string, { data: Uint8Array; encoding: 'binary' }> = {}
  for (const [key, name] of Object.entries(FONT_FILES)) {
    vfs[name] = { data: input.fonts[key as keyof ExportFonts], encoding: 'binary' }
  }
  pdfMake.addVirtualFileSystem(vfs as never)
  pdfMake.setFonts({
    [SANS]: { normal: FONT_FILES.regular, bold: FONT_FILES.bold, italics: FONT_FILES.italic, bolditalics: FONT_FILES.boldItalic },
    // Monospace text is never slanted.
    [MONO]: { normal: FONT_FILES.mono, bold: FONT_FILES.monoBold, italics: FONT_FILES.mono, bolditalics: FONT_FILES.monoBold },
  })
  return new Uint8Array(await pdfMake.createPdf(new Builder(input).definition()).getBuffer())
}
