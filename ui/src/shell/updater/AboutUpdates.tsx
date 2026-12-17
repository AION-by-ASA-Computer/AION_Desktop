/**
 * "About and updates" section of the Settings screen: running version, manual update check, install.
 *
 * Role: the on-demand twin of the start-up banner (`shell/UpdateNotice.tsx`), sharing its state
 * (`use-update.ts`). It shows the version of the app (read from the shell with `getVersion`), a
 * "Check for updates" button with its outcome (up to date / new version with its notes / the reason a
 * check failed) and, for an available update, the same "Install and restart" button. The shell refuses
 * the install while a reply is being written, and this section then says so. Outside the desktop app
 * (plain browser during UI development) there is nothing to show and nothing is rendered.
 * Rendered by `screens/Settings.tsx`.
 */
import { getVersion } from '@tauri-apps/api/app'
import { useEffect, useState } from 'react'
import { useT } from '@/i18n/use-t'
import { checkForUpdates, inDesktopShell, installUpdate, progressLabel, useUpdate } from '@/shell/updater/use-update'

/** The section, or nothing outside the desktop app. */
export function AboutUpdates() {
  const t = useT()
  const u = useUpdate()
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    if (!inDesktopShell()) return
    let cancelled = false
    getVersion()
      .then((v) => !cancelled && setVersion(v))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  if (!inDesktopShell()) return null

  const button =
    'focus-ring shrink-0 rounded-full border border-border bg-card/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50'
  const busy = u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'installing'

  /** One line saying how things stand; the install button and notes follow below. */
  let status: string | null = null
  if (u.phase === 'checking') status = t('desktop.update.checking')
  else if (u.phase === 'upToDate') status = t('desktop.update.upToDate')
  else if (u.phase === 'disabled') status = t('desktop.update.disabled')
  else if (u.phase === 'error' && u.error) status = t(`desktop.update.error.${u.error}`)
  else if (u.info) status = t('desktop.update.available', { version: u.info.version })

  return (
    <section aria-labelledby="about-updates-title" className="mt-8 rounded-2xl border border-border bg-card/60 px-4 py-4">
      <h2 id="about-updates-title" className="text-sm font-semibold">
        {t('desktop.update.settingsTitle')}
      </h2>
      {version && <p className="mt-1 text-xs text-muted-foreground">{t('desktop.update.currentVersion', { version })}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className={button} disabled={busy} onClick={() => void checkForUpdates(true)}>
          {t('desktop.update.check')}
        </button>
        {status && (
          <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
            {status}
          </p>
        )}
      </div>

      {u.info && (
        <div className="mt-3 border-t border-border pt-3">
          {u.info.notes && (
            <>
              <h3 className="text-xs font-semibold">{t('desktop.update.notes')}</h3>
              <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{u.info.notes}</p>
            </>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {u.info.installable ? (
              <button type="button" className={button} disabled={busy} onClick={() => void installUpdate()}>
                {t('desktop.update.install')}
              </button>
            ) : (
              <p className="text-xs text-muted-foreground">{t('desktop.update.reinstall')}</p>
            )}
            {u.phase === 'downloading' && (
              <p role="status" className="text-xs text-muted-foreground">
                {t('desktop.update.downloading', { progress: progressLabel(u.downloaded, u.total) })}
              </p>
            )}
            {u.phase === 'installing' && (
              <p role="status" className="text-xs text-muted-foreground">
                {t('desktop.update.installing')}
              </p>
            )}
            {u.phase === 'available' && u.error && (
              <p role="alert" className="text-xs text-destructive">
                {t(`desktop.update.error.${u.error}`)}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
