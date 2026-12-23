/**
 * File-kind detection for the dock file preview.
 *
 * Role: the single place that maps a chat file (path + optional MIME) to the renderer the dock's
 * file tab uses (`dock/FilePreview.tsx`). Extension first, because agent-written workspace files
 * carry no MIME; MIME only as a fallback for uploads with odd or missing extensions.
 * Used by: `dock/FilePreview.tsx` (renderer dispatch), `dock/ArtifactsPanel.tsx` (which rows open
 * the preview) and their tests.
 */

/** The renderers the file tab knows; `unsupported` = binary we cannot show (download/open only). */
export type PreviewKind = 'pdf' | 'image' | 'markdown' | 'docx' | 'pptx' | 'sheet' | 'text' | 'unsupported'

/** Raster/vector images the WebView decodes natively through `<img>`. */
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'])
/** Spreadsheet formats SheetJS parses (OOXML, legacy BIFF, OpenDocument and delimited text). */
const SHEET_EXT = new Set(['xlsx', 'xlsm', 'xlsb', 'xls', 'ods', 'csv', 'tsv'])
const MARKDOWN_EXT = new Set(['md', 'markdown', 'mdx'])
/**
 * Binary formats we know we cannot render. Anything else without a known extension is treated as
 * text (agents write many plain-text formats: .py, .json, .yaml, .log, …); these would otherwise
 * be decoded as garbage. Legacy `.doc`/`.ppt` are binary formats the OOXML renderers cannot read.
 */
const BINARY_EXT = new Set([
  'doc', 'ppt', 'odt', 'odp', 'zip', 'gz', 'tgz', '7z', 'rar', 'tar', 'exe', 'dll', 'dmg', 'bin',
  'mp3', 'mp4', 'mov', 'wav', 'avi', 'mkv', 'webm', 'ogg', 'heic', 'tif', 'tiff', 'psd',
  'ttf', 'otf', 'woff', 'woff2', 'sqlite', 'db', 'pyc', 'class', 'jar', 'so', 'dylib', 'wasm',
])

/** Lower-cased extension of a path (`''` when there is none). */
export function fileExtension(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

/**
 * Which renderer shows the file.
 *
 * @param path workspace-relative path (only its extension matters)
 * @param mime optional MIME type (uploads carry it); consulted only when the extension is unknown
 */
export function previewKind(path: string, mime?: string | null): PreviewKind {
  const ext = fileExtension(path)
  if (ext === 'pdf') return 'pdf'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (MARKDOWN_EXT.has(ext)) return 'markdown'
  if (ext === 'docx' || ext === 'docm' || ext === 'dotx') return 'docx'
  if (ext === 'pptx' || ext === 'pptm' || ext === 'potx') return 'pptx'
  if (SHEET_EXT.has(ext)) return 'sheet'
  if (BINARY_EXT.has(ext)) return 'unsupported'

  // Extension unknown or missing: let the MIME type decide.
  const m = (mime ?? '').toLowerCase()
  if (m === 'application/pdf') return 'pdf'
  if (m.startsWith('image/')) return 'image'
  if (m === 'text/markdown') return 'markdown'
  if (m.includes('wordprocessingml')) return 'docx'
  if (m.includes('presentationml')) return 'pptx'
  if (m.includes('spreadsheetml') || m === 'text/csv') return 'sheet'
  if (m && !m.startsWith('text/') && m !== 'application/json' && !m.endsWith('+xml') && m !== 'application/octet-stream') {
    return 'unsupported'
  }
  return 'text'
}

/**
 * Whether a path is a document the file tab renders (PDF, image, Markdown, Word, PowerPoint,
 * spreadsheet), as opposed to plain text/code or an unsupported binary. The artifacts panel uses it
 * to open these files in the preview on click even when they also have an artifact card in the
 * chat: a rendered document is what the user wants to see, whereas for code the card (with its
 * diff/history) is more useful than the raw text.
 */
export function isRenderedDocument(path: string, mime?: string | null): boolean {
  const kind = previewKind(path, mime)
  return kind !== 'text' && kind !== 'unsupported'
}

/** MIME type used for the download/preview Blob of an image (the WebView needs it for SVG). */
export function imageMime(path: string): string {
  const ext = fileExtension(path)
  if (ext === 'svg') return 'image/svg+xml'
  if (ext === 'jpg') return 'image/jpeg'
  if (ext === 'ico') return 'image/x-icon'
  return `image/${ext || 'png'}`
}

/**
 * Extensions the shell hands to the OS default app ("Apri con app di sistema"): documents and
 * images only. Mirrors `OPEN_EXTERNAL_EXT` in `src-tauri/src/files.rs`, which is the real gate
 * (it refuses anything else): this copy only decides whether the UI shows the button, so scripts
 * and executables the agent wrote never get one.
 */
const OPEN_EXTERNAL_EXT = new Set([
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'heic', 'tif', 'tiff', 'docx', 'doc',
  'odt', 'rtf', 'pptx', 'ppt', 'odp', 'xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv', 'txt', 'md',
])

/** Whether the "open with system app" action is offered for `path` (see {@link OPEN_EXTERNAL_EXT}). */
export function canOpenExternally(path: string): boolean {
  return OPEN_EXTERNAL_EXT.has(fileExtension(path))
}
