/**
 * Frame helpers of the agent screen (BrowserPanel.tsx), kept apart from the component so they can
 * be unit-tested (and so React Fast Refresh keeps working on the component file).
 *
 * - `parseFrame` reads the answers of `browser_frame`: a 16-byte header (sequence number, CSS size
 *   the frame shows; `FrameSlot::next` in src-tauri/src/browser/screen.rs) followed by the JPEG;
 * - `mapPoint` maps a pointer position to page pixels when the frame is letterboxed in the canvas;
 * - `pageRectToElement` does the opposite for a box: page pixels to the canvas element, to outline
 *   the element the agent acts on.
 */

/** Size of the frame header written by the shell: u64 sequence number, u32 CSS width and height, all little endian. */
const FRAME_HEADER_BYTES = 16

/** Raw channel payloads arrive as ArrayBuffer; older runtimes may give a byte array. */
export function toBytes(data: unknown): Uint8Array<ArrayBuffer> | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)
  if (Array.isArray(data)) return new Uint8Array(data as number[])
  return null
}

/** One decoded frame: its sequence number, the CSS size of the page area it shows, the JPEG. */
export interface Frame {
  /** Passed back as `after` to ask for the next, newer frame. */
  seq: number
  cssWidth: number
  cssHeight: number
  jpeg: Uint8Array<ArrayBuffer>
}

/** Splits a `browser_frame` answer; null when it holds no frame (empty: nothing new was painted). */
export function parseFrame(bytes: Uint8Array<ArrayBuffer>): Frame | null {
  if (bytes.byteLength <= FRAME_HEADER_BYTES) return null
  const header = new DataView(bytes.buffer, bytes.byteOffset, FRAME_HEADER_BYTES)
  return {
    seq: Number(header.getBigUint64(0, true)),
    cssWidth: header.getUint32(8, true),
    cssHeight: header.getUint32(12, true),
    jpeg: bytes.subarray(FRAME_HEADER_BYTES),
  }
}

/**
 * Maps a pointer position to page CSS pixels when the frame is drawn letterboxed (`object-contain`)
 * inside the canvas element. `element` is the canvas box on screen, `bitmap` the canvas pixel size
 * (the frame's), `page` the CSS size the frame shows.
 */
export function mapPoint(
  client: { x: number; y: number },
  element: { left: number; top: number; width: number; height: number },
  bitmap: { width: number; height: number },
  page: { width: number; height: number },
): { x: number; y: number } {
  if (bitmap.width === 0 || bitmap.height === 0) return { x: 0, y: 0 }
  const fit = Math.min(element.width / bitmap.width, element.height / bitmap.height)
  const drawnWidth = bitmap.width * fit
  const drawnHeight = bitmap.height * fit
  const left = element.left + (element.width - drawnWidth) / 2
  const top = element.top + (element.height - drawnHeight) / 2
  return {
    x: ((client.x - left) * page.width) / Math.max(drawnWidth, 1),
    y: ((client.y - top) * page.height) / Math.max(drawnHeight, 1),
  }
}

/**
 * Maps a box in page CSS pixels to pixels of the canvas element (relative to its top-left corner),
 * through the same letterbox as `mapPoint`. `element` is the canvas element size, `bitmap` the
 * canvas pixel size (the frame's), `page` the CSS size the frame shows.
 */
export function pageRectToElement(
  rect: { x: number; y: number; width: number; height: number },
  element: { width: number; height: number },
  bitmap: { width: number; height: number },
  page: { width: number; height: number },
): { left: number; top: number; width: number; height: number } | null {
  if (bitmap.width === 0 || bitmap.height === 0 || page.width === 0 || page.height === 0) return null
  const fit = Math.min(element.width / bitmap.width, element.height / bitmap.height)
  const drawnWidth = bitmap.width * fit
  const drawnHeight = bitmap.height * fit
  const scaleX = drawnWidth / page.width
  const scaleY = drawnHeight / page.height
  return {
    left: (element.width - drawnWidth) / 2 + rect.x * scaleX,
    top: (element.height - drawnHeight) / 2 + rect.y * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
  }
}

/**
 * True when a box is laid out with a size, i.e. the panel copy is on screen. A copy inside a
 * `display: none` container (the dock is rendered twice, see BrowserPanel docs) measures 0 × 0.
 */
export function hasArea(rect: { width: number; height: number }): boolean {
  return rect.width >= 1 && rect.height >= 1
}
