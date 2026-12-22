/**
 * Tests of `skill-outline.ts`: the section list shown beside a skill's text and the anchors of its headings.
 */
import { describe, expect, it } from 'vitest'

import { headingAnchor, plainHeading, skillOutline } from './skill-outline'

describe('skillOutline', () => {
  // `##` headings are listed in order; `#`, `###` and headings inside code fences are not.
  it('lists second-level headings outside code', () => {
    const body = '# Title\n\nIntro\n\n## First step\n\ntext\n\n```bash\n## not a heading\n```\n\n### Detail\n\n## Second **step**\n'
    expect(skillOutline(body, 's').map((i) => i.text)).toEqual(['First step', 'Second step'])
  })

  // The same anchor is produced for the outline and for the rendered heading, and repeated headings are listed once.
  it('uses the shared anchors and skips duplicates', () => {
    const items = skillOutline('## Webhooks\n\n## Webhooks\n', 'doc')
    expect(items).toEqual([{ text: 'Webhooks', id: headingAnchor('doc', 'Webhooks') }])
  })
})

describe('headingAnchor', () => {
  // Accents and symbols become dashes, the prefix keeps two documents apart, and an empty heading still has an id.
  it('makes stable ids', () => {
    expect(headingAnchor('a', 'Choose the `integration`!')).toBe('a-choose-the-integration')
    expect(headingAnchor('a', 'Perché è così')).toBe('a-perche-e-cosi')
    expect(headingAnchor('a', '***')).toBe('a-section')
  })

  // Inline Markdown is removed from the visible text.
  it('strips inline markdown', () => {
    expect(plainHeading('[Docs](https://x) and `code`')).toBe('Docs and code')
  })
})
