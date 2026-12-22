/**
 * Text search engine of the dock file preview (no React, no styling).
 *
 * Role: finds a query in plain strings (spreadsheet cells, PDF page text, slide text) and in a
 * rendered DOM tree (Word, Markdown, plain text), returning offsets or DOM `Range`s.
 * Matching ignores case and accents ("citta" finds "città") and treats any run of whitespace as one
 * space, because the text of a rendered document rarely has the exact spacing the user types.
 * Used by: `useDomSearch.ts` and the PDF, PowerPoint and spreadsheet renderers.
 */

/** Matches are counted up to this number: beyond it, painting and stepping stop being useful. */
export const MAX_MATCHES = 2000

/** Text prepared for matching, with the way back to the original offsets. */
export type FoldedText = {
  /** Lower-case, accent-free text with collapsed whitespace. */
  folded: string
  /** `map[i]` = offset in the original text of the character that produced `folded[i]`. */
  map: number[]
}

/** One match, as offsets in the ORIGINAL text (end exclusive). */
export type TextMatch = { start: number; end: number }

/** Combining accents, soft hyphens and zero-width characters: invisible to someone searching. */
const IGNORED = /[\u0300-\u036f\u00ad\u200b-\u200d\u2060\ufeff]/

/** Separator between DOM blocks: not whitespace, so a match can never span two paragraphs. */
const BLOCK_BREAK = '\u0000'

/** Prepare a text for {@link findMatches}. */
export function foldText(source: string): FoldedText {
  let folded = ''
  const map: number[] = []
  for (let i = 0; i < source.length; i++) {
    const char = source[i] as string
    // NFKD also splits the ligatures PDFs are full of ("ﬁ" → "fi"); ASCII needs no normalization.
    const parts = char.charCodeAt(0) < 128 ? char : char.normalize('NFKD')
    for (const part of parts) {
      if (IGNORED.test(part)) continue
      if (/\s/.test(part)) {
        if (folded.endsWith(' ')) continue
        folded += ' '
        map.push(i)
        continue
      }
      // Some characters lower-case to more than one unit ("İ"): each keeps the same origin.
      const lower = part.toLowerCase()
      for (let k = 0; k < lower.length; k++) {
        if (IGNORED.test(lower[k] as string)) continue
        folded += lower[k]
        map.push(i)
      }
    }
  }
  return { folded, map }
}

/**
 * All non-overlapping matches of `query` in a prepared text, in order.
 *
 * @param limit stop after this many matches (callers share one budget across pages/sheets)
 */
export function findMatches(text: FoldedText, query: string, limit = MAX_MATCHES): TextMatch[] {
  const needle = foldText(query).folded.trim()
  const matches: TextMatch[] = []
  if (!needle) return matches
  let from = 0
  while (matches.length < limit) {
    const at = text.folded.indexOf(needle, from)
    if (at < 0) break
    from = at + needle.length
    matches.push({ start: text.map[at] as number, end: (text.map[from - 1] as number) + 1 })
  }
  return matches
}

/** Text of a DOM tree and where each of its text nodes starts in it. */
export type DomTextIndex = { text: FoldedText; nodes: { node: Text; start: number }[] }

/** Subtrees with text that is not on screen, is duplicated (KaTeX's MathML) or is just controls. */
const SKIPPED = 'style, script, noscript, template, title, button, .katex-mathml'

/** Elements that start a new block: their text is never joined with what precedes or follows. */
const BLOCK_TAGS = new Set(
  ('address article aside blockquote caption dd div dl dt figcaption figure footer foreignobject h1 h2 h3 h4 h5 h6 ' +
    'header hr li main nav ol p pre section table tbody td text tfoot th thead tr ul').split(' '),
)

/** Collect the visible text of `root` for searching. The DOM is only read. */
export function buildDomIndex(root: Element): DomTextIndex {
  const chunks: string[] = []
  const nodes: DomTextIndex['nodes'] = []
  let length = 0
  const push = (chunk: string) => {
    chunks.push(chunk)
    length += chunk.length
  }
  const visit = (parent: Element) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3 /* TEXT_NODE; `Node` differs between the app and the Word frame */) {
        nodes.push({ node: child as Text, start: length })
        push((child as Text).data)
      } else if (child.nodeType === 1 /* ELEMENT_NODE */) {
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        if (tag === 'br') {
          push(' ')
          continue
        }
        if (el.matches(SKIPPED)) continue
        const block = BLOCK_TAGS.has(tag)
        if (block) push(BLOCK_BREAK)
        visit(el)
        if (block) push(BLOCK_BREAK)
      }
    }
  }
  visit(root)
  return { text: foldText(chunks.join('')), nodes }
}

/** The DOM range of a match found in `index.text`; null if its nodes are gone or empty. */
export function matchRange(index: DomTextIndex, match: TextMatch): Range | null {
  const first = nodeAt(index, match.start)
  const last = nodeAt(index, match.end - 1)
  if (!first || !last) return null
  const range = first.node.ownerDocument.createRange()
  try {
    range.setStart(first.node, match.start - first.start)
    range.setEnd(last.node, match.end - last.start)
  } catch {
    // The node was shortened after indexing: the caller re-indexes on the mutation anyway.
    return null
  }
  return range
}

/** Every match of `query` under `root`, as DOM ranges. */
export function findRanges(root: Element, query: string, limit = MAX_MATCHES): Range[] {
  const index = buildDomIndex(root)
  return findMatches(index.text, query, limit)
    .map((m) => matchRange(index, m))
    .filter((r) => r !== null)
}

/** Binary search of the text node that contains an offset. */
function nodeAt(index: DomTextIndex, offset: number) {
  let low = 0
  let high = index.nodes.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if ((index.nodes[mid] as { start: number }).start <= offset) low = mid
    else high = mid - 1
  }
  return index.nodes[low]
}
