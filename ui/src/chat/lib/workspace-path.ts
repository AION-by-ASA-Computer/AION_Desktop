/**
 * Compares the paths an agent writes with the chat's listed files.
 *
 * Why: the shell lists the files of the working folder as `workspace/<path>`, while the agent names the same
 * files as it likes (relative, `./`, absolute, with `\`).
 * Used by: `turn-output-files.ts` (which files already have a card) and `TurnTimeline`.
 */

/** Path key used to compare a listed file with a path of the agent (which may be absolute). */
export function pathKey(path: string): string {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.?\/)+/, '')
    .replace(/^workspace\//, '')
    .toLowerCase()
}

/** True when two path keys name the same file (one may be an absolute path ending with the other). */
export function samePath(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

/** True for `/x`, `C:\x`, `\\server\x` and `~/x`: not relative to the working folder. */
export function isOutsidePath(path: string): boolean {
  return /^\s*(~|[\\/]|[a-z]:)/i.test(path)
}

/**
 * The listed file (`workspace/...`) that `path` names, given that `path` is known to be in the working
 * folder. A relative path must match exactly; for an absolute one the root is unknown here, so the listed file
 * with the longest matching end wins (`out/a.docx` before `a.docx`).
 */
export function findWorkspaceFile(path: string, listed: readonly string[]): string | undefined {
  const key = pathKey(path)
  if (!isOutsidePath(path)) return listed.find((rp) => pathKey(rp) === key)
  return listed
    .filter((rp) => key.endsWith(`/${pathKey(rp)}`))
    .sort((a, b) => b.length - a.length)[0]
}
