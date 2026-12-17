/**
 * Makes invisible characters visible in text the user is asked to approve.
 *
 * Role: a command or a path written by the model may hold characters that reorder or hide what is on screen
 * (right-to-left overrides, zero-width spaces, terminal control codes). The user must read exactly what
 * would run, so they are written out as `\u{…}`.
 * Used by: the permission card and the permission menu.
 */

/** Control (Cc), format (Cf, which includes the bidirectional overrides) and line separator characters. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** Returns `text` with its invisible characters spelled out. Line breaks and tabs stay as they are. */
export function visibleText(text: string): string {
  return text.replace(INVISIBLE, (c) => (c === '\n' || c === '\t' ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`))
}
