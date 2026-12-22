/**
 * Rehype plugin that marks the places of a message where a full file system path starts, so
 * `LocalPathText` can turn the path into a "show in folder" link.
 *
 * Only the start is found here: names may contain spaces, so where the path ends is decided by the
 * shell, which checks the disk. Each `local-path` element therefore holds the text from one start to
 * the end of its line (or to the next start).
 * Used by: the user bubble (`ChatMarkdown`) and the assistant text (`TurnTimeline`).
 */

/** Tag name of the marker element; the renderers map it to `LocalPathText`. */
export const LOCAL_PATH_TAG = 'local-path'

/**
 * A path start: `/name`, `~/name` or `C:\name`, at the beginning or after a space, bracket, quote or
 * `=`. Requiring that boundary leaves out `and/or`, relative paths and the `//` of URLs.
 */
const PATH_START = /(?<=^|[\s([{"'«“=`])(?:~[\\/]|\/|[A-Za-z]:[\\/])(?=[^\s\\/])/g

/** The few fields of a hast node this plugin reads (avoids depending on the hast typings). */
type HastNode = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const text = (value: string): HastNode => ({ type: 'text', value })

/** Split one text node at its path starts; returns the node unchanged when it has none. */
function splitText(node: HastNode): HastNode[] {
  const value = node.value ?? ''
  const starts = Array.from(value.matchAll(PATH_START), (m) => m.index)
  if (starts.length === 0) return [node]
  const out: HastNode[] = starts[0] > 0 ? [text(value.slice(0, starts[0]))] : []
  starts.forEach((start, i) => {
    const segment = value.slice(start, starts[i + 1] ?? value.length)
    const newline = segment.indexOf('\n')
    const line = newline < 0 ? segment : segment.slice(0, newline)
    out.push({ type: 'element', tagName: LOCAL_PATH_TAG, properties: {}, children: [text(line)] })
    if (newline >= 0) out.push(text(segment.slice(newline)))
  })
  return out
}

/** Code blocks and links keep their text as it is; math source must reach KaTeX untouched. */
function isSkipped(node: HastNode): boolean {
  if (node.tagName === 'pre' || node.tagName === 'a') return true
  const classes = node.properties?.className
  return Array.isArray(classes) && classes.includes('language-math')
}

/** Walk the tree and replace the text nodes (mutates the tree). */
function markPaths(node: HastNode): void {
  if (!node.children || isSkipped(node)) return
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') return splitText(child)
    markPaths(child)
    return [child]
  })
}

/** The plugin, in the shape `rehypePlugins` expects. */
export function rehypeLocalPaths() {
  return (tree: HastNode) => markPaths(tree)
}
