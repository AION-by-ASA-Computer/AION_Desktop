/**
 * Non-blocking notice shown on Windows when Git Bash is not installed.
 *
 * Role: pi's `bash` tool needs the bash of Git for Windows, which many users lack. Chat works
 * without it, so instead of an error dialog this slim banner (mounted by `MainShell` above the
 * content) explains the limit once and links to the download. The detection lives in the shell
 * (`git_bash_status`, `src-tauri/src/git_bash.rs`); on macOS and Linux, outside the Tauri shell
 * (plain browser during UI development) and once the user dismisses it, nothing is rendered.
 */
import { useCallback, useEffect, useState } from 'react'
import { gitBashStatus, openExternalUrl, type GitBashStatus } from '@/data/adapters/shell/ipc'
import { useT } from '@/i18n/use-t'

/** localStorage key remembering that the user dismissed the notice (it never comes back by itself). */
export const GIT_BASH_DISMISSED_KEY = 'aion.gitBashNotice.dismissed'

/** Reads the dismissal flag; storage can be unavailable (private mode), then the notice just shows. */
function wasDismissed(): boolean {
  try {
    return localStorage.getItem(GIT_BASH_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

/** The banner, or nothing. Queries the shell once when mounted and again on "check again". */
export function GitBashNotice() {
  const t = useT()
  const [status, setStatus] = useState<GitBashStatus | null>(null)
  const [dismissed, setDismissed] = useState(wasDismissed)

  /** Asks the shell whether bash is available; a failure leaves the notice hidden (it is only a hint). */
  const refresh = useCallback(async () => {
    try {
      setStatus(await gitBashStatus())
    } catch {
      setStatus(null)
    }
  }, [])

  useEffect(() => {
    // Outside the desktop shell there is no command to call (UI development in a plain browser).
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return
    if (dismissed) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads an external system (the shell); the state is set from its answer
    void refresh()
  }, [dismissed, refresh])

  if (dismissed || !status || !status.required || status.found) return null

  const dismiss = () => {
    try {
      localStorage.setItem(GIT_BASH_DISMISSED_KEY, '1')
    } catch {
      // Not persisted: the notice only reappears at the next launch.
    }
    setDismissed(true)
  }
  const button =
    'focus-ring shrink-0 rounded-full border border-black/[0.08] dark:border-white/[0.08] bg-card/60 dark:bg-card/40 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted/60'

  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-black/[0.06] dark:border-white/[0.08] bg-muted/50 px-4 py-2 text-xs"
    >
      <p className="min-w-0 flex-1 text-muted-foreground">
        <span className="font-semibold text-foreground">{t('desktop.gitBash.title')}. </span>
        {t('desktop.gitBash.body')}
      </p>
      <div className="flex shrink-0 items-center gap-2">
        <button type="button" className={button} onClick={() => void openExternalUrl(status.download_url).catch(() => {})}>
          {t('desktop.gitBash.download')}
        </button>
        <button type="button" className={button} onClick={() => void refresh()}>
          {t('desktop.gitBash.recheck')}
        </button>
        <button type="button" className={button} onClick={dismiss}>
          {t('desktop.gitBash.dismiss')}
        </button>
      </div>
    </div>
  )
}
