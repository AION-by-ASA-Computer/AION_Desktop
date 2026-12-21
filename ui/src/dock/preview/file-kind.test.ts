/**
 * Tests of `previewKind`: the mapping from a chat file to the dock renderer that shows it.
 */
import { describe, expect, it } from 'vitest'
import { fileExtension, imageMime, isRenderedDocument, previewKind } from './file-kind'

describe('previewKind', () => {
  // Each supported family is picked by extension, case-insensitively, regardless of folders.
  it.each([
    ['workspace/report.PDF', 'pdf'],
    ['uploads/u1/photo.jpeg', 'image'],
    ['workspace/logo.svg', 'image'],
    ['workspace/README.md', 'markdown'],
    ['workspace/offer.docx', 'docx'],
    ['workspace/deck.pptx', 'pptx'],
    ['workspace/budget.xlsx', 'sheet'],
    ['workspace/old.xls', 'sheet'],
    ['workspace/data.csv', 'sheet'],
    ['workspace/main.py', 'text'],
    ['workspace/archive.zip', 'unsupported'],
    ['workspace/legacy.doc', 'unsupported'],
  ])('%s → %s', (path, kind) => {
    expect(previewKind(path)).toBe(kind)
  })

  // Uploads with no usable extension fall back to the MIME type.
  it('uses the MIME type when the extension is unknown', () => {
    expect(previewKind('uploads/u1/scan', 'image/png')).toBe('image')
    expect(previewKind('uploads/u1/file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx')
    expect(previewKind('uploads/u1/blob', 'video/mp4')).toBe('unsupported')
  })

  // Extension-less files with no MIME (e.g. Makefile, LICENSE) are shown as text.
  it('defaults to text without extension or MIME', () => {
    expect(previewKind('workspace/Makefile')).toBe('text')
    expect(previewKind('workspace/.env.example')).toBe('text')
  })
})

describe('helpers', () => {
  // Dotfiles have no extension; Windows separators are honoured.
  it('extracts extensions', () => {
    expect(fileExtension('workspace\\a\\B.TXT')).toBe('txt')
    expect(fileExtension('workspace/.gitignore')).toBe('')
  })

  // SVG needs its exact MIME type or the WebView refuses to decode the blob.
  it('maps image MIME types', () => {
    expect(imageMime('a.svg')).toBe('image/svg+xml')
    expect(imageMime('a.jpg')).toBe('image/jpeg')
    expect(imageMime('a.webp')).toBe('image/webp')
  })
})

// Which artifact-panel rows open the rendered preview instead of scrolling to the chat card.
describe('isRenderedDocument', () => {
  it('is true for documents the file tab renders', () => {
    for (const p of ['a.pdf', 'b.PNG', 'c.md', 'd.docx', 'e.pptx', 'f.xlsx', 'g.csv']) {
      expect(isRenderedDocument(p)).toBe(true)
    }
  })

  it('is false for code/plain text and unsupported binaries', () => {
    for (const p of ['script.py', 'data.json', 'notes.txt', 'archive.zip', 'old.doc']) {
      expect(isRenderedDocument(p)).toBe(false)
    }
  })
})
