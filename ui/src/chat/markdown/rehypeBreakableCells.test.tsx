// @vitest-environment happy-dom
/**
 * Tests of `rehypeBreakableCells`, run through react-markdown as the chat uses it.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { describe, expect, it } from 'vitest'

import { LONG_CELL_CLASS, rehypeBreakableCells } from './rehypeBreakableCells'

const PATH = '/Users/someone/Documents/reports/report_giornata_11.docx'

/** Render to static HTML and parse it, so the result can be queried like the page. */
function renderMarkdown(source: string) {
  const html = renderToStaticMarkup(
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeBreakableCells]}>
      {source}
    </ReactMarkdown>,
  )
  return new DOMParser().parseFromString(html, 'text/html').body
}

describe('rehypeBreakableCells', () => {
  // A cell with a file path, plain or in inline code, may wrap it; its neighbours keep whole words.
  it('marks only the cells that hold a long unbroken string', () => {
    const container = renderMarkdown(`| File | Path |\n|---|---|\n| report | ${PATH} |\n| again | \`${PATH}\` |`)
    const marked = [...container.querySelectorAll(`.${LONG_CELL_CLASS}`)].map((cell) => cell.textContent)
    expect(marked).toEqual([PATH, PATH])
  })

  // Outside tables the stylesheet wraps long strings by itself, so nothing is marked.
  it('leaves text outside tables alone', () => {
    const container = renderMarkdown(`Saved in ${PATH}`)
    expect(container.querySelector(`.${LONG_CELL_CLASS}`)).toBeNull()
  })
})
