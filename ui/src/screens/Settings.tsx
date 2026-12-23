/**
 * Settings screen (entry page): the hub that links to the desktop-only settings sections.
 *
 * Role: target of the sidebar's "Settings" entries (nav bar and profile menu). For now it only
 * leads to the remote models tab (where API keys are connected) and shows the "About and updates" section (running version,
 * manual update check, `shell/updater/AboutUpdates.tsx`) and the system notifications (`shell/notifications/`); appearance and language live in the profile menu, and further
 * sections (fine-tuning, learned skills...) arrive with later phases. Rendered by `App` at
 * `/settings`, inside `MainShell`.
 */
import { KeyRound, Settings as SettingsIcon } from 'lucide-react'
import { SecondaryPageLayout } from '@/components/layout/SecondaryPageLayout'
import { useT } from '@/i18n/use-t'
import { AboutUpdates } from '@/shell/updater/AboutUpdates'
import { NotificationSettings } from '@/shell/notifications/NotificationSettings'
import { Link } from '@/router'

/** Settings hub: one card per section. */
export default function Settings() {
  const t = useT()
  return (
    // The shell does not scroll its content: the page owns its scroll area.
    <div className="h-full overflow-y-auto">
      <SecondaryPageLayout
        title={t('sidebar.settings')}
        subtitle={t('desktop.settingsIntro')}
        headerIcon={<SettingsIcon className="h-5 w-5" aria-hidden />}
        backLabel={t('desktop.models.back')}
      >
        <ul className="flex flex-col gap-2">
          <li>
            <Link
              href="/models?tab=remote"
              className="focus-ring flex items-center gap-3 rounded-2xl border border-border bg-card/60 px-4 py-3 text-sm font-medium transition hover:bg-muted/60"
            >
              <KeyRound className="h-4 w-4 text-primary" aria-hidden />
              {t('desktop.nav.providers')}
            </Link>
          </li>
        </ul>
        {/* Desktop app only: which system notifications to receive, and a test. */}
        <NotificationSettings />
        {/* Desktop app only: version, "Check for updates" and install. */}
        <AboutUpdates />
      </SecondaryPageLayout>
    </div>
  )
}
