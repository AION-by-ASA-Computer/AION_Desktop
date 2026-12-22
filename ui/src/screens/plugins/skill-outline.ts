/**
 * Outline of a skill's instructions: the `##` headings of its Markdown body, with stable anchors.
 *
 * Role: long skills (the Stripe or AWS ones run to several screens) are easier to read with a list of their
 * sections beside the text. The reader (`SkillDocument.tsx`) lists them and `SkillMarkdown.tsx` gives each
 * `##` heading the same anchor, both through `headingAnchor`, so a click always lands on its heading.
 * Pure, unit-tested.
 */

/** One section of the outline. */
export interface OutlineItem {
  /** Heading text without Markdown emphasis or code marks. */
  text: string
  /** Element id of the heading (unique within the page, see `headingAnchor`). */
  id: string
}

/** Heading text without inline Markdown (`**bold**`, `` `code` ``, `[link](url)`). */
export function plainHeading(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim()
}

/** Element id of a heading: a prefix (one per document) plus a slug of its text. */
export function headingAnchor(prefix: string, text: string): string {
  const slug = plainHeading(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return `${prefix}-${slug || 'section'}`
}

/**
 * The `##` headings of `body`, in order, skipping those inside fenced code blocks (a `## comment` in a bash
 * sample is not a section). Duplicate texts get the same anchor, so only the first is listed.
 */
export function skillOutline(body: string, prefix: string): OutlineItem[] {
  const items: OutlineItem[] = []
  const seen = new Set<string>()
  let fence: string | null = null
  for (const line of body.split('\n')) {
    const open = /^\s{0,3}(```|~~~)/.exec(line)
    if (open) {
      fence = fence === null ? open[1] : fence === open[1] ? null : fence
      continue
    }
    if (fence !== null) continue
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line)
    if (!heading) continue
    const text = plainHeading(heading[1])
    const id = headingAnchor(prefix, heading[1])
    if (text && !seen.has(id)) {
      seen.add(id)
      items.push({ text, id })
    }
  }
  return items
}
