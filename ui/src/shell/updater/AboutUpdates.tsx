/**
 * "About and updates" section of the Settings screen: running version, manual update check, install.
 *
 * Role: the on-demand twin of the start-up banner (`shell/UpdateNotice.tsx`), sharing its state
 * (`use-update.ts`). It shows the version of the app (read from the shell with `getVersion`), a
 * "Check for updates" button with its outcome (up to date / new version with its notes / the reason a
 * check failed) and, for an available update, the same "Install and restart" button. The shell refuses
 * the install while a reply is being written, and this section then says so. Outside the desktop app
 * (plain browser during UI development) there is nothing to show and nothing is rendered.
 * Rendered by `screens/settings/SettingsPage.tsx`, which gives the title and
 * the styles (`settings.css`).
 */
import { getVersion } from '@tauri-apps/api/app'
import { useEffect, useState } from 'react'
import { Logo } from '@/components/ui/Logo'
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

  const busy = u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'installing'

  /** One line saying how things stand; the install button and notes follow below. */
  let status: string | null = null
  if (u.phase === 'checking') status = t('desktop.update.checking')
  else if (u.phase === 'upToDate') status = t('desktop.update.upToDate')
  else if (u.phase === 'disabled') status = t('desktop.update.disabled')
  else if (u.phase === 'error' && u.error) status = t(`desktop.update.error.${u.error}`)
  else if (u.info) status = t('desktop.update.available', { version: u.info.version })

  return (
    <>
      <section className="st-stage flex flex-wrap items-center justify-between gap-x-10 gap-y-7 px-7 py-8">
        <div className="min-w-52 flex-1">
          {version && <p className="text-lg font-semibold tracking-tight">{t('desktop.update.currentVersion', { version })}</p>}
          <button type="button" className={`st-btn focus-ring mt-4 ${u.info ? 'quiet' : ''}`} disabled={busy} onClick={() => void checkForUpdates(true)}>
            {t('desktop.update.check')}
          </button>
          {status && (
            <p role="status" className="mt-3 max-w-[48ch] text-sm leading-snug text-muted-foreground">
              {status}
            </p>
          )}
        </div>
        <Logo aria-hidden className="h-auto w-56 max-w-full shrink-0" />
      </section>

      {u.info && (
        <section className="st-panel mt-4 px-6 py-5">
          {u.info.notes && (
            <div className="mb-5">
              <h2 className="text-base font-semibold tracking-tight">{t('desktop.update.notes')}</h2>
              <p className="mt-1.5 max-w-[68ch] whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{u.info.notes}</p>
            </div>
          )}
          {/* No line between the notes and the button that installs what they describe. */}
          <div className="flex flex-wrap items-center gap-4 border-t-0!">
            {u.info.installable ? (
              <button type="button" className="st-btn focus-ring" disabled={busy} onClick={() => void installUpdate()}>
                {t('desktop.update.install')}
              </button>
            ) : (
              <p className="text-sm text-muted-foreground">{t('desktop.update.reinstall')}</p>
            )}
            {u.phase === 'downloading' && (
              <p role="status" className="text-sm tabular-nums text-muted-foreground">
                {t('desktop.update.downloading', { progress: progressLabel(u.downloaded, u.total) })}
              </p>
            )}
            {u.phase === 'installing' && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('desktop.update.installing')}
              </p>
            )}
            {u.phase === 'available' && u.error && (
              <p role="alert" className="text-sm text-destructive dark:text-red-400">
                {t(`desktop.update.error.${u.error}`)}
              </p>
            )}
          </div>
        </section>
      )}
    </>
  )
}
