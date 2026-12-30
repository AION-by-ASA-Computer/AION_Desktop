/**
 * Protection against files dropped outside a drop zone.
 *
 * Why: a WebView opens a file dropped on it, which would replace the whole app with that file. The shell leaves
 * file drops to the page (`dragDropEnabled: false` in `tauri.conf.json`, required on Windows for the drop zones
 * to work), so the page has to refuse the ones nobody handles.
 * Used by: `main.tsx`, once, at startup.
 */

/**
 * Refuses, on the whole window, the file drags that no drop zone has taken. Zones run first and call
 * `preventDefault`, which is how they are recognised. Drags of text or of rows of the app are left alone.
 *
 * @returns a function that removes the protection (tests)
 */
export function installFileDropGuard(target: Window = window): () => void {
  const refuse = (event: DragEvent) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    // "Not allowed" pointer: the user sees that nothing would happen here.
    event.dataTransfer.dropEffect = 'none'
  }
  target.addEventListener('dragover', refuse)
  target.addEventListener('drop', refuse)
  return () => {
    target.removeEventListener('dragover', refuse)
    target.removeEventListener('drop', refuse)
  }
}
