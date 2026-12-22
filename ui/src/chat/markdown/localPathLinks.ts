/**
 * Markdown links that point to a file of this computer (`[report](/Users/me/report.docx)`,
 * `file://...`, `C:\...`): recognising them and keeping their address through react-markdown.
 * Used by: `ChatMarkdown` (link renderer, user bubble) and `TurnTimeline`.
 */
import { defaultUrlTransform } from 'react-markdown'

/** `file:` URL or Windows drive letter: react-markdown's default filter would blank both. */
const FILE_ADDRESS = /^(?:file:\/\/|[A-Za-z]:(?:[\\/]|%5C))/i

/** react-markdown `urlTransform`: keeps local file addresses, default filtering for the rest. */
export function markdownUrlTransform(url: string): string {
  return FILE_ADDRESS.test(url) ? url : defaultUrlTransform(url)
}

/**
 * The file system path a link points to, or null when it is not a local one. Markdown percent-encodes
 * addresses, so the result is decoded. A leading `//` is a web address without scheme, not a path.
 */
export function linkedLocalPath(href: string | undefined): string | null {
  if (!href || !/^(?:file:\/\/|\/(?!\/)|~\/|[A-Za-z]:(?:[\\/]|%5C))/i.test(href)) return null
  // `file:///C:/x` carries an extra slash before the drive letter.
  const path = href.replace(/^file:\/\/(?:localhost)?/i, '').replace(/^\/(?=[A-Za-z]:)/, '')
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
