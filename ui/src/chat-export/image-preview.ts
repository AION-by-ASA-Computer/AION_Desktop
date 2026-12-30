/**
 * Pictures of a chat, converted for the PDF.
 *
 * Why: PDF accepts only PNG and JPEG, a photo from a phone would weigh several MB, and a damaged file would
 * make the whole export fail. The WebView decodes the picture, whatever its format, and draws it again at the
 * size paper needs.
 * Used by: `exporter.ts`.
 */
import type { ImagePreview } from './render'

/** Longest side in pixels: about 250 dpi at the size the PDF prints. */
const MAX_SIDE = 1100

/** Converts the bytes of a picture; null when the WebView cannot read it. */
export async function imagePreview(bytes: Uint8Array): Promise<ImagePreview | null> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]))
  } catch {
    return null
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    // JPEG has no transparency: paper is white.
    context.fillStyle = '#FFFFFF'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    // Drawings and screenshots stay sharp as PNG; photos, where PNG is heavy, become JPEG.
    const png = canvas.toDataURL('image/png')
    const dataUrl = png.length > 700_000 ? canvas.toDataURL('image/jpeg', 0.85) : png
    return { dataUrl, width: bitmap.width, height: bitmap.height }
  } finally {
    bitmap.close()
  }
}
