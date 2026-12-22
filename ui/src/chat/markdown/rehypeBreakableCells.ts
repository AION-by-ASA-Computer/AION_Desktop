/**
 * Rehype plugin that marks markdown table cells holding a very long unbroken string (a file path,
 * a URL, a hash), so the stylesheet can wrap that string instead of letting it widen the table.
 *
 * Why only those cells: everywhere else `overflow-wrap: break-word` on the chat column is enough,
 * but a table sizes its columns from their longest word, which `break-word` does not shorten.
 * Allowing breaks in every cell would fix that and crush the short columns to a few letters per
 * line, so the permission is limited to the cells that need it (`.aion-long-cell` in globals.css).
 * Used by: the user bubble (`ChatMarkdown`) and the assistant text (`TurnTimeline`).
 */

/** Class the stylesheet targets. */
export const LONG_CELL_CLASS = 'aion-long-cell'

/** A run this long without a space is not a word: ordinary words stay well below it. */
const LONG_TOKEN = /\S{25,}/

/** The few fields of a hast node this plugin reads (avoids depending on the hast typings). */
type HastNode = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/** Visible text of a node and its descendants, so a path inside `code` or a link counts too. */
function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(textOf).join('')
}

/** Add the class to every `td`/`th` of the tree that contains a long token (mutates the tree). */
function markLongCells(node: HastNode): void {
  if ((node.tagName === 'td' || node.tagName === 'th') && LONG_TOKEN.test(textOf(node))) {
    const current = node.properties?.className
    node.properties = {
      ...node.properties,
      className: [...(Array.isArray(current) ? current : []), LONG_CELL_CLASS],
    }
    return
  }
  node.children?.forEach(markLongCells)
}

/** The plugin, in the shape `rehypePlugins` expects. */
export function rehypeBreakableCells() {
  return (tree: HastNode) => markLongCells(tree)
}
