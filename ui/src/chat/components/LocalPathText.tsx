/**
 * A file system path quoted in a chat message, clickable to show the file in Finder / File Explorer.
 *
 * Role: renders the `local-path` elements of `rehypeLocalPaths` and the markdown links that point to
 * a local file (`ChatMarkdown`). The text becomes a link only once the shell confirms it exists, so
 * look-alikes such as `/api/users` stay plain. Without a shell (browser preview) nothing is linked.
 */
import { useContext, useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { DataContext } from '@/data/data-context'
import { useT } from '@/i18n/use-t'

/** Texts already found on disk. Misses are not kept: the agent may create the file a moment later. */
const found = new Map<string, string>()
/** Cap of {@link found}; a streaming message adds one entry per partial text. */
const MAX_CACHED = 500

/**
 * The context is read directly, not through `useData`, so a message can also be rendered outside
 * the app's provider (it then has no links).
 */
function useLocalPaths() {
  return useContext(DataContext)?.files.localPaths ?? null
}

/** The part of `text` that exists on disk, or null (also while the shell has not answered). */
function useExistingPrefix(text: string): string | null {
  const localPaths = useLocalPaths()
  const [answer, setAnswer] = useState<{ text: string; match: string | null } | null>(null)

  useEffect(() => {
    if (!localPaths || found.has(text)) return
    let cancelled = false
    localPaths.resolve([text]).then(
      ([match]) => {
        if (match) {
          if (found.size >= MAX_CACHED) found.clear()
          found.set(text, match)
        }
        if (!cancelled) setAnswer({ text, match: match ?? null })
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [localPaths, text])

  if (!localPaths) return null
  const cached = found.get(text)
  if (cached) return cached
  if (answer?.text === text) return answer.match
  // While the text grows (streaming) keep the previous link until the new answer arrives, unless the
  // path itself is still growing: then the old match is only the start of a longer name.
  const previous = answer?.match
  if (previous && text.startsWith(previous) && /^[\s.,;:!?)\]}"'»”]/.test(text.slice(previous.length))) {
    return previous
  }
  return null
}

/** The button that reveals `path`; a failure (file moved meanwhile) is explained in its tooltip. */
export function RevealPathButton({ path, children }: { path: string; children: ReactNode }) {
  const t = useT()
  const localPaths = useLocalPaths()
  const [failed, setFailed] = useState(false)
  if (!localPaths) return <>{children}</>
  const reveal = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault()
    setFailed(false)
    void localPaths.reveal(path).catch(() => setFailed(true))
  }
  const label = failed ? t('chat.reveal_path_failed') : t('chat.reveal_path')
  return (
    // An inline element, not a <button>: a long path has to wrap with the sentence around it.
    <span
      role="button"
      tabIndex={0}
      className={`focus-ring cursor-pointer rounded-sm underline decoration-dotted underline-offset-2 hover:text-primary ${failed ? 'text-destructive' : ''}`}
      title={label}
      onClick={reveal}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') reveal(e)
      }}
    >
      {children}
      {failed ? <span role="alert" className="sr-only">{label}</span> : null}
    </span>
  )
}

/** Renderer of one `local-path` element: the existing prefix as a link, the rest as written. */
export function LocalPathText({ children }: { children?: ReactNode }) {
  const text = String(children ?? '')
  const match = useExistingPrefix(text)
  if (!match || !text.startsWith(match)) return <>{text}</>
  return (
    <>
      <RevealPathButton path={match}>{match}</RevealPathButton>
      {text.slice(match.length)}
    </>
  )
}
