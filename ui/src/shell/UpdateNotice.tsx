/**
 * Discreet banner that tells the user a newer version is available.
 *
 * Role: mounted by `MainShell` next to `GitBashNotice`, same look. It starts ONE silent check a few
 * seconds after the app opened (the shell contacts GitHub only then, never in dev builds) and shows
 * nothing unless a newer version exists. The user decides: "Install and restart" downloads, installs
 * and restarts (the shell refuses while a reply is being written and the banner says so, the button
 * stays usable); "Later" hides the banner until the next launch. Nothing is ever installed by itself.
 * On a Linux `.deb` install the update cannot be applied in place, so the banner only says to reinstall.
 * State lives in `updater/use-update.ts`, shared with the section in Settings.
 */
import { useEffect } from 'react'
import { useT } from '@/i18n/use-t'
import {
  checkForUpdates,
  inDesktopShell,
  installUpdate,
  postponeUpdate,
  progressLabel,
  STARTUP_CHECK_DELAY_MS,
  useUpdate,
} from '@/shell/updater/use-update'

/** The banner, or nothing. */
export function UpdateNotice() {
  const t = useT()
  const u = useUpdate()

  // One silent check per launch (the effect runs once; the mount of MainShell lasts the whole session).
  useEffect(() => {
    if (!inDesktopShell()) return
    const timer = setTimeout(() => void checkForUpdates(false), STARTUP_CHECK_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])

  const shown = u.info && !u.postponed && (u.phase === 'available' || u.phase === 'downloading' || u.phase === 'installing')
  if (!shown || !u.info) return null

  const button =
    'focus-ring shrink-0 rounded-full border border-black/[0.08] dark:border-white/[0.08] bg-card/60 dark:bg-card/40 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted/60'
  const busy = u.phase === 'downloading' || u.phase === 'installing'

  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-black/[0.06] dark:border-white/[0.08] bg-muted/50 px-4 py-2 text-xs"
    >
      <p className="min-w-0 flex-1 text-muted-foreground">
        <span className="font-semibold text-foreground">{t('desktop.update.available', { version: u.info.version })}. </span>
        {!u.info.installable
          ? t('desktop.update.reinstall')
          : u.phase === 'downloading'
            ? t('desktop.update.downloading', { progress: progressLabel(u.downloaded, u.total) })
            : u.phase === 'installing'
              ? t('desktop.update.installing')
              : u.error
                ? t(`desktop.update.error.${u.error}`)
                : t('desktop.update.restartNote')}
      </p>
      {u.info.installable && !busy && (
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className={button} onClick={() => void installUpdate()}>
            {t('desktop.update.install')}
          </button>
          <button type="button" className={button} onClick={postponeUpdate}>
            {t('desktop.update.later')}
          </button>
        </div>
      )}
      {!u.info.installable && (
        <button type="button" className={button} onClick={postponeUpdate}>
          {t('desktop.update.later')}
        </button>
      )}
    </div>
  )
}
