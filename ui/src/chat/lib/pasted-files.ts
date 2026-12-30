/**
 * Files pasted into the composer (a screenshot, a picture copied from a page, files copied in the file manager).
 *
 * Role: decides whether a paste is an attachment or plain text, and names the pictures that have no name of
 * their own. The chosen files then follow the same path as the ones picked or dropped.
 * Used by: `Composer`.
 */

/** What the rules read of a `DataTransfer`, so that they can be tested without a browser. */
export type ClipboardContent = {
  files: ArrayLike<File>
  getData: (format: string) => string
}

/** Name the WebView gives to every picture that comes from the clipboard as pixels, not as a file. */
const UNNAMED_PICTURE = /^image\.(png|jpe?g|gif|webp)$/i

/**
 * Files to attach from a paste; empty when it must stay a normal text paste.
 *
 * Text wins over files because Excel, Word and similar put both the copied text and a picture of it in the
 * clipboard, and the user expects the text. The exception is text that only repeats the names of the files,
 * which is what the macOS Finder adds to copied files.
 *
 * @param pictureName base name for pictures without one (translated)
 */
export function pastedFiles(clipboard: ClipboardContent, pictureName: string, now: Date = new Date()): File[] {
  const files = Array.from(clipboard.files)
  const lines = clipboard.getData('text/plain').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const names = new Set(files.map((f) => f.name))
  if (lines.some((line) => !names.has(line))) return []
  return files.map((file) => {
    const extension = UNNAMED_PICTURE.exec(file.name)?.[1]
    if (!extension) return file
    // The time tells apart several screenshots of the same message, for the user and for the agent.
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('.')
    return new File([file], `${pictureName} ${time}.${extension}`, { type: file.type })
  })
}
