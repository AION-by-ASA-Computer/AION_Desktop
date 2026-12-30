/**
 * Colours, sizes and page geometry of the exported PDF, in points.
 *
 * Role: the same look as the PDF of AION_Agents (`src/chat_export/pdf.py`), in one place for `markdown.ts`,
 * `charts.ts` and `render.ts`.
 */

export const INK = '#18181B'
export const MUTED = '#71717A'
export const FAINT = '#A1A1AA'
export const RULE = '#E4E4E7'
export const SURFACE = '#F4F4F5'
export const CODE_SURFACE = '#F6F6F7'
export const INLINE_CODE_SURFACE = '#EFEFF1'
export const CODE_INK = '#3F3F46'
export const ERROR = '#B91C1C'
/** Lighter than `MUTED`, so that reasoning reads as a side note. */
export const REASONING_INK = '#8A8A93'
/** AION brand colour. */
export const ACCENT = '#E11D48'
/** `ACCENT` at 6% on white: background of the questions. */
export const ACCENT_TINT = '#FDF1F4'
/** Chart series after the brand colour: distinct also in print. */
export const CHART_COLORS = [ACCENT, '#2563EB', '#16A34A', '#D97706', '#7C3AED', '#0891B2', '#DB2777']

export const MM = 72 / 25.4
/** A4. */
export const PAGE_W = 595.28
export const PAGE_H = 841.89
/** Edge of the header and footer lines. The text is 6 pt further in. */
export const MARGIN_X = 20 * MM
export const TEXT_X = MARGIN_X + 6
export const CONTENT_W = PAGE_W - 2 * TEXT_X

/** Names under which the fonts are registered in the PDF library. */
export const SANS = 'DejaVu'
export const MONO = 'DejaVuMono'
/** Advance of every character of the monospace font, relative to its size. */
export const MONO_ADVANCE = 0.602

/** Natural line height of DejaVu relative to its size, which the PDF library multiplies by `lineHeight`. */
const NATURAL_LINE = 1.164
/** Font size and distance between baselines, as the library wants them. */
export function type(fontSize: number, leading: number): { fontSize: number; lineHeight: number } {
  return { fontSize, lineHeight: leading / (fontSize * NATURAL_LINE) }
}
