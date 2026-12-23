// @vitest-environment happy-dom
/**
 * Tests of the preview search engine (`text-search.ts`): what counts as a match in plain strings,
 * and how matches map back to the DOM.
 */
import { describe, expect, it } from 'vitest'

import { findMatches, findRanges, foldText } from './text-search'

/** The original substrings matched by `query`. */
const found = (source: string, query: string, limit?: number) =>
  findMatches(foldText(source), query, limit).map((m) => source.slice(m.start, m.end))

/** The texts of the DOM ranges matched by `query` in `html`. */
function foundIn(html: string, query: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  return findRanges(root, query).map((r) => r.toString())
}

describe('findMatches', () => {
  /** Case and accents are ignored both ways, and offsets point at the original text. */
  it('ignores case and accents', () => {
    expect(found('La Città e la CITTA', 'citta')).toEqual(['Città', 'CITTA'])
    expect(found('perche', 'perché')).toEqual(['perche'])
    // Decomposed accent (e + U+0301): the match starts at the letter.
    expect(found('caffe\u0301 nero', 'nero')).toEqual(['nero'])
  })

  /** Line breaks, tabs and non-breaking spaces all match one typed space. */
  it('treats any whitespace run as one space', () => {
    expect(found('conto\n  corrente', 'conto corrente')).toEqual(['conto\n  corrente'])
    expect(found('10\u00a0euro', '10  euro')).toEqual(['10\u00a0euro'])
  })

  /** PDFs store "fi" as one glyph; soft hyphens are invisible. */
  it('matches through ligatures and soft hyphens', () => {
    expect(found('veri\ufb01ca', 'verifica')).toEqual(['veri\ufb01ca'])
    expect(found('docu\u00admento', 'documento')).toEqual(['docu\u00admento'])
  })

  /** Matches do not overlap, stop at the limit, and an empty query finds nothing. */
  it('bounds the matches', () => {
    expect(found('aaaa', 'aa')).toHaveLength(2)
    expect(found('aaaa', 'a', 3)).toHaveLength(3)
    expect(found('testo', '  ')).toEqual([])
  })
})

describe('findRanges', () => {
  /** A word split by formatting is still one match. */
  it('matches across inline elements', () => {
    expect(foundIn('<p>fat<b>tu</b>ra</p>', 'fattura')).toEqual(['fattura'])
  })

  /** Two paragraphs are never joined, while a line break is a space. */
  it('stops at block boundaries', () => {
    expect(foundIn('<p>conto</p><p>corrente</p>', 'conto corrente')).toEqual([])
    expect(foundIn('<p>conto</p><p>corrente</p>', 'contocorrente')).toEqual([])
    expect(foundIn('conto<br>corrente', 'conto corrente')).toHaveLength(1)
  })

  /** Stylesheets and KaTeX's hidden MathML copy are not visible text. */
  it('skips text that is not on screen', () => {
    expect(foundIn('<style>.x{}</style><span class="katex-mathml">x</span><span>x</span>', 'x')).toEqual(['x'])
  })
})
