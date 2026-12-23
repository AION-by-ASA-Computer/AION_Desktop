// @vitest-environment happy-dom
/** Tests of the passage anchors: which text may start a thread, and finding it again after a re-render. */
import { afterEach, describe, expect, it } from 'vitest'

import { anchorFromRange, closestAssistantMessage, findAnchorRange, isInsideProse, SIDE_THREAD_QUOTE_MAX } from './anchor'

/** Mount one transcript message; `html` is its rendered markdown. */
function message(html: string, role = 'assistant'): HTMLElement {
  document.body.innerHTML = `<div data-message-id="m1" data-message-role="${role}"><div class="prose-chat">${html}</div></div>`
  return document.querySelector<HTMLElement>('[data-message-id]')!
}

/** Range over `text`, which must sit inside a single text node. */
function select(root: HTMLElement, from: string, to = from): Range {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
  const start = nodes.find((n) => n.data.includes(from))!
  const end = nodes.find((n) => n.data.includes(to))!
  const range = document.createRange()
  range.setStart(start, start.data.indexOf(from))
  range.setEnd(end, end.data.indexOf(to) + to.length)
  return range
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('side thread anchors', () => {
  /** Scenario: the passage crosses bold text; the anchor finds the same words again in the page. */
  it('round-trips a passage that spans inline elements', () => {
    const el = message('<p>Sales <strong>fell by</strong> ten percent in May.</p>')
    const anchor = anchorFromRange(select(el, 'fell', 'ten percent'), el)!
    expect(anchor.anchor.quote).toBe('fell by ten percent')
    expect(anchor.truncated).toBe(false)
    expect(findAnchorRange(el, anchor.anchor)!.toString()).toBe('fell by ten percent')
  })

  /** Scenario: the same words occur twice: the text around them tells which one was selected. */
  it('uses the surrounding text to pick the right occurrence', () => {
    const el = message('<p>First: the total is high.</p><p>Second: the total is low.</p>')
    const second = el.querySelectorAll('p')[1]!
    const anchor = anchorFromRange(select(second as HTMLElement, 'the total'), el)!
    const found = findAnchorRange(el, anchor.anchor)!
    expect(found.startContainer.parentElement).toBe(second)
  })

  /** Scenario: the answer was regenerated with other words: no passage, so the panel shows the note. */
  it('finds nothing when the passage is gone', () => {
    const el = message('<p>Sales fell.</p>')
    const anchor = anchorFromRange(select(el, 'Sales fell'), el)!
    expect(findAnchorRange(message('<p>Costs rose.</p>'), anchor.anchor)).toBeNull()
  })

  /** Scenario: a very long selection is cut to the limit the store accepts, and says so. */
  it('truncates long passages', () => {
    const long = 'word '.repeat(600).trim()
    const el = message(`<p>${long}</p>`)
    const anchor = anchorFromRange(select(el, long), el)!
    expect(anchor.truncated).toBe(true)
    expect(anchor.anchor.quote.length).toBeLessThanOrEqual(SIDE_THREAD_QUOTE_MAX)
  })

  /** Scenario: user bubbles and code blocks cannot start a thread. */
  it('accepts only the prose of assistant messages', () => {
    const user = message('<p>hi</p>', 'user')
    expect(closestAssistantMessage(user.querySelector('p'))).toBeNull()
    const el = message('<p>text</p><pre><code>x = 1</code></pre>')
    expect(closestAssistantMessage(el.querySelector('p'))).toBe(el)
    expect(isInsideProse(el.querySelector('p'))).toBe(true)
    expect(isInsideProse(el.querySelector('code'))).toBe(false)
  })
})
