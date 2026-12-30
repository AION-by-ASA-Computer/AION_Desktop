/**
 * Keeps in a text only the characters a font can draw.
 *
 * Why: answers are full of emoji and symbols, and a character missing from the font would be printed as an
 * empty box. Same choices as AION_Agents: pictures disappear, common symbols become their ASCII form, letters
 * of a script the font lacks become "?".
 * Used by: `render.ts`, once per font.
 */

/** Stand-ins for symbols, used only when the font lacks them. */
const SYMBOLS: Record<string, string> = {
  '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '✓': 'v', '✔': 'v', '✗': 'x', '✘': 'x',
  '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', '…': '...', '•': '-', '–': '-', '—': '-',
  '“': '"', '”': '"', '‘': "'", '’': "'", '€': 'EUR', '×': 'x', '−': '-',
}

/** Symbols, modifiers, joiners, variation selectors, control and private characters: they have no stand-in. */
const DROPPED = /^[\p{So}\p{Sk}\p{Mn}\p{Me}\p{C}]$/u

/**
 * Reads which characters a TrueType font covers, from its `cmap` table (formats 4 and 12, the ones Unicode
 * fonts use). The PDF library knows this too but does not tell.
 *
 * @returns a test on the code point; it accepts everything when the table cannot be read
 */
export function fontCoverage(font: Uint8Array): (codePoint: number) => boolean {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const ranges: [number, number][] = []
  const tables = view.getUint16(4)
  for (let i = 0; i < tables; i++) {
    const record = 12 + i * 16
    // 'cmap' as a big-endian number.
    if (view.getUint32(record) !== 0x636d6170) continue
    const cmap = view.getUint32(record + 8)
    const encodings = view.getUint16(cmap + 2)
    for (let e = 0; e < encodings; e++) {
      const sub = cmap + view.getUint32(cmap + 4 + e * 8 + 4)
      const format = view.getUint16(sub)
      if (format === 4) {
        const segX2 = view.getUint16(sub + 6)
        for (let s = 0; s < segX2; s += 2) {
          const end = view.getUint16(sub + 14 + s)
          const start = view.getUint16(sub + 16 + segX2 + s)
          // The last segment (0xffff) only closes the table.
          if (start !== 0xffff) ranges.push([start, end])
        }
      } else if (format === 12) {
        const groups = view.getUint32(sub + 12)
        for (let g = 0; g < groups; g++) ranges.push([view.getUint32(sub + 16 + g * 12), view.getUint32(sub + 20 + g * 12)])
      }
    }
  }
  if (ranges.length === 0) return () => true
  const known = new Map<number, boolean>()
  return (cp) => {
    let covered = known.get(cp)
    if (covered === undefined) {
      covered = ranges.some(([start, end]) => cp >= start && cp <= end)
      known.set(cp, covered)
    }
    return covered
  }
}

/** Returns the function that cleans a text for the given font. */
export function glyphCleaner(font: Uint8Array): (text: string) => string {
  const covered = fontCoverage(font)
  return (text) => {
    let out = ''
    for (const ch of text) {
      // Variation selectors and joiners only change how an emoji looks; fonts "cover" them with an empty glyph.
      const cp = ch.codePointAt(0)!
      if (/\p{Cf}/u.test(ch) || (cp >= 0xfe00 && cp <= 0xfe0f)) continue
      if (ch === '\n' || ch === '\t' || covered(cp)) out += ch
      else if (SYMBOLS[ch]) out += SYMBOLS[ch]
      else if (!DROPPED.test(ch)) out += '?'
    }
    return out
  }
}
