/**
 * Rendering options of `DocxPreview` (docx-preview), in their own module so the tests can assert
 * the security-relevant ones without the component file exporting non-components (fast refresh).
 */
/** docx-preview options; `renderAltChunks: false` is a security setting and must not regress. */
export const DOCX_RENDER_OPTIONS = {
  inWrapper: true,
  breakPages: true,
  ignoreLastRenderedPageBreak: true,
  // Images/fonts as data: URLs, so nothing outlives the frame as a leaked blob URL.
  useBase64URL: true,
  // altChunks embed foreign HTML in the document: never render them.
  renderAltChunks: false,
  renderComments: false,
  experimental: false,
} as const
