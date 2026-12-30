/**
 * Markdown of a message → content of the PDF library (pdfmake).
 *
 * Role: keeps in the PDF the structure of an answer: headings, lists, tables, code, quotes, links. It reads
 * Markdown with the parser of the chat (`remark-parse` + `remark-gfm`), so the two agree on what is a list or
 * a table. HTML in the text is never interpreted: tags are removed and their text is kept. Pictures are
 * replaced by their description, so exporting a chat never downloads anything.
 * Used by: `render.ts`.
 */
import type { Definition, List, PhrasingContent, RootContent, Table } from 'mdast'
import type { Content, ContentText, TableLayout } from 'pdfmake/interfaces'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import {
  ACCENT, CODE_INK, CODE_SURFACE, CONTENT_W, FAINT, INK, INLINE_CODE_SURFACE, MONO, MONO_ADVANCE, MUTED, RULE, SURFACE, type,
} from './theme'

/** Text of each font reduced to the characters it can draw. */
export interface Cleaners {
  sans: (text: string) => string
  mono: (text: string) => string
}

/** What a block needs to know about where it is. */
interface Context extends Cleaners {
  /** Width available, in points: code is wrapped by hand to fit it. */
  width: number
  /** Targets of `[text][id]` links. */
  definitions: Map<string, string>
}

const parser = unified().use(remarkParse).use(remarkGfm)

const LIST_INDENT = 14
const QUOTE_INDENT = 10

/** Lines (estimated) above which a table row may be split between two pages. */
const MAX_WHOLE_CELL = 25

const HEADINGS = [
  { ...type(14, 18), margin: [0, 8, 0, 4] },
  { ...type(12.5, 16), margin: [0, 7, 0, 3] },
  { ...type(11, 14.5), margin: [0, 6, 0, 3] },
  { ...type(10, 13.5), margin: [0, 5, 0, 2] },
] as const

/** Look shared by the tables of the answers and by the closing list of files. */
export const TABLE_LAYOUT: TableLayout = {
  hLineWidth: (i, node) => (i === 0 ? 0 : i === (node.table.headerRows ?? 0) ? 0.8 : 0.4),
  hLineColor: (i, node) => (i === (node.table.headerRows ?? 0) ? FAINT : RULE),
  vLineWidth: () => 0,
  fillColor: (row, node) => (row < (node.table.headerRows ?? 0) ? SURFACE : null),
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 4,
  paddingBottom: () => 4,
}
/** Horizontal padding of a cell, which the library adds to the column widths. */
export const CELL_PADDING = 10

/**
 * A block on a tinted background, optionally with a coloured bar on its left. It is a one-cell table because
 * that is the only box the library can continue on the next page.
 */
export function box(
  content: Content,
  look: { fill?: string; bar?: { color: string; width: number }; padding: [number, number, number, number]; margin: [number, number, number, number] },
): Content {
  const [left, top, right, bottom] = look.padding
  return {
    table: { widths: ['*'], body: [[content]] },
    margin: look.margin,
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i) => (i === 0 && look.bar ? look.bar.width : 0),
      vLineColor: () => look.bar?.color ?? RULE,
      fillColor: () => look.fill ?? null,
      paddingLeft: () => left,
      paddingTop: () => top,
      paddingRight: () => right,
      paddingBottom: () => bottom,
    },
  }
}

/** Splits the lines longer than `max` characters: code has no spaces where the library could break it. */
function hardWrap(text: string, max: number): string {
  return text
    .split('\n')
    .flatMap((line) => {
      const chars = [...line]
      if (chars.length <= max) return [line]
      const parts: string[] = []
      for (let i = 0; i < chars.length; i += max) parts.push(chars.slice(i, i + max).join(''))
      return parts
    })
    .join('\n')
}

/** Monospace block (code of an answer, input and output of a tool). `width` is the space it can take. */
export function codeBlock(code: string, clean: (text: string) => string, width: number, look: 'answer' | 'tool' = 'answer'): Content {
  const size = look === 'answer' ? type(7.6, 10.2) : type(7, 9.4)
  const text = clean(code.replace(/\r\n?/g, '\n').replace(/\n+$/, '').replace(/\t/g, '    ')) || ' '
  return box(
    {
      text: hardWrap(text, Math.max(20, Math.floor((width - 14) / (size.fontSize * MONO_ADVANCE)))),
      font: MONO,
      ...size,
      italics: false,
      color: look === 'answer' ? INK : CODE_INK,
      preserveLeadingSpaces: true,
    },
    { fill: CODE_SURFACE, padding: [6, 5, 6, 5], margin: look === 'answer' ? [0, 4, 0, 8] : [0, 2, 0, 5] },
  )
}

/** Text of an HTML fragment, without tags, scripts and styles; a line break stays a line break. */
function htmlText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?(<\/\1>|$)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
}

/** Links that make sense on paper and are safe to click; others (files, scripts) stay plain text. */
const isSafeLink = (url: string) => /^(https?:\/\/|mailto:)/i.test(url)

function linked(children: ContentText[], url: string | undefined): ContentText[] {
  if (!url || !isSafeLink(url)) return children
  return children.map((c) => ({ ...c, link: url, color: ACCENT }))
}

/** Inline content as styled runs of text. */
function inline(nodes: readonly PhrasingContent[], ctx: Context): ContentText[] {
  return nodes.flatMap((n): ContentText[] => {
    switch (n.type) {
      case 'text':
        // A newline in the source is only a space in Markdown.
        return [{ text: ctx.sans(n.value.replace(/\s+/g, ' ')) }]
      case 'strong':
        return inline(n.children, ctx).map((c) => ({ ...c, bold: true }))
      case 'emphasis':
        return inline(n.children, ctx).map((c) => ({ ...c, italics: true }))
      case 'delete':
        return inline(n.children, ctx).map((c) => ({ ...c, decoration: 'lineThrough' }))
      case 'inlineCode':
        return [{ text: ctx.mono(n.value), font: MONO, fontSize: 8, color: CODE_INK, background: INLINE_CODE_SURFACE }]
      case 'break':
        return [{ text: '\n' }]
      case 'link':
        return linked(inline(n.children, ctx), n.url)
      case 'linkReference':
        return linked(inline(n.children, ctx), ctx.definitions.get(n.identifier))
      case 'image':
      case 'imageReference':
        return n.alt ? [{ text: ctx.sans(`[${n.alt}]`), italics: true }] : []
      case 'footnoteReference':
        return [{ text: `[${ctx.sans(n.label ?? n.identifier)}]`, fontSize: 7, color: MUTED }]
      case 'html':
        return [{ text: ctx.sans(htmlText(n.value)) }]
      default:
        return []
    }
  })
}

/** Plain text of inline content, to estimate its length. */
function toText(nodes: readonly PhrasingContent[]): string {
  return nodes.map((n) => ('value' in n ? n.value : 'children' in n ? toText(n.children) : '')).join('')
}

/** The runs of a paragraph, or null when nothing is left to print. */
function paragraphText(nodes: readonly PhrasingContent[], ctx: Context): ContentText[] | null {
  const runs = inline(nodes, ctx).filter((r) => r.text !== '')
  return runs.some((r) => String(r.text).trim()) ? runs : null
}

function list(node: List, ctx: Context): Content {
  const inner = { ...ctx, width: ctx.width - LIST_INDENT }
  const items = node.children.map((item): Content => {
    const content = blocks(item.children, inner)
    // Task lists: the state is part of the text.
    if (typeof item.checked === 'boolean') content.unshift({ text: ctx.sans(item.checked ? '☑' : '☐'), color: MUTED })
    if (content.length === 0) return { text: ' ' }
    return typeof item.checked === 'boolean'
      ? { columns: [{ width: LIST_INDENT, stack: [content[0]] }, { width: '*', stack: content.slice(1) }], listType: 'none' } as Content
      : { stack: content }
  })
  const look = { margin: [0, 1, 0, 4] as [number, number, number, number], markerColor: MUTED }
  return node.ordered ? { ol: items, start: node.start ?? 1, ...look } : { ul: items, ...look }
}

function table(node: Table, ctx: Context): Content | null {
  const columns = Math.max(0, ...node.children.map((r) => r.children.length))
  if (columns === 0) return null
  // Fixed widths: with automatic ones a long word would push the table out of the page.
  const width = ctx.width / columns - CELL_PADDING
  const tallest = Math.max(...node.children.flatMap((row) => row.children.map((c) => (toText(c.children).length * 5) / width)))
  const body = node.children.map((row, i) =>
    Array.from({ length: columns }, (_, c): Content => ({
      text: row.children[c] ? inline(row.children[c].children, ctx) : '',
      alignment: node.align?.[c] ?? 'left',
      bold: i === 0,
      ...type(8, 10.5),
    })),
  )
  return {
    // A row moves whole to the next page, unless it is so tall that it could not fit there.
    // The header never stays alone at the bottom of a page.
    table: { headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: tallest <= MAX_WHOLE_CELL, widths: Array.from({ length: columns }, () => width), body },
    layout: TABLE_LAYOUT,
    margin: [0, 4, 0, 8],
  }
}

/** Block content, in order. */
function blocks(nodes: readonly RootContent[], ctx: Context): Content[] {
  return nodes.flatMap((n): Content[] => {
    switch (n.type) {
      case 'paragraph': {
        const text = paragraphText(n.children, ctx)
        return text ? [{ text, margin: [0, 0, 0, 5] }] : []
      }
      case 'heading': {
        const text = paragraphText(n.children, ctx)
        const look = HEADINGS[Math.min(n.depth, HEADINGS.length) - 1]
        return text ? [{ text, bold: true, color: INK, ...look, margin: [...look.margin] }] : []
      }
      case 'list':
        return [list(n, ctx)]
      case 'code':
        return [codeBlock(n.value, ctx.mono, ctx.width)]
      case 'blockquote':
        return [{ stack: blocks(n.children, { ...ctx, width: ctx.width - QUOTE_INDENT }), color: MUTED, margin: [QUOTE_INDENT, 0, 0, 0] }]
      case 'table': {
        const content = table(n, ctx)
        return content ? [content] : []
      }
      case 'thematicBreak':
        return [rule(ctx.width, 0.5, RULE, [0, 6, 0, 6])]
      case 'html': {
        const text = ctx.sans(htmlText(n.value)).trim()
        return text ? [{ text, margin: [0, 0, 0, 5] }] : []
      }
      case 'footnoteDefinition':
        return [
          {
            columns: [{ width: 20, text: `[${ctx.sans(n.label ?? n.identifier)}]` }, { width: '*', stack: blocks(n.children, { ...ctx, width: ctx.width - 20 }) }],
            ...type(8, 11),
            color: MUTED,
          },
        ]
      default:
        return []
    }
  })
}

/** Horizontal line. */
export function rule(width: number, thickness: number, color: string, margin: [number, number, number, number]): Content {
  return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth: thickness, lineColor: color }], margin }
}

/** Lays out a Markdown text. Size and colour of the plain text come from the element that contains the result. */
export function markdownContent(text: string, clean: Cleaners, width = CONTENT_W): Content[] {
  const root = parser.parse(text)
  const definitions = new Map(root.children.filter((n): n is Definition => n.type === 'definition').map((d) => [d.identifier, d.url]))
  return blocks(root.children, { ...clean, width, definitions })
}
