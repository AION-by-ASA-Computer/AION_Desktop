/**
 * "Notifications" section of the Settings screen: what to be told about, and a test.
 *
 * Role: edits the choices of `settings.ts`. The test exists because the systems do not tell an app
 * that the user (or a focus mode) silenced it, so trying is the only way to find out. Nothing is
 * rendered outside the desktop app, which has no system notifications. Used by `screens/Settings.tsx`.
 */
import { isTauri } from '@tauri-apps/api/core'
import { useState } from 'react'

import { Switch } from '@/components/ui/Switch'
import { useT } from '@/i18n/use-t'
import { sendTestNotification } from './agent-notifications'
import { setNotificationSettings, useNotificationSettings } from './settings'

export function NotificationSettings() {
  const t = useT()
  const settings = useNotificationSettings()
  const [test, setTest] = useState<'idle' | 'sent' | 'failed'>('idle')
  if (!isTauri()) return null
  return (
    <section aria-labelledby="notifications-title" className="mt-8 rounded-2xl border border-border bg-card/60 px-4 py-4">
      <h2 id="notifications-title" className="text-sm font-semibold">
        {t('desktop.notifications.title')}
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">{t('desktop.notifications.intro')}</p>
      <div className="mt-4 flex flex-col gap-4">
        <Switch
          checked={settings.attention}
          onChange={(attention) => setNotificationSettings({ attention })}
          label={t('desktop.notifications.attention')}
          description={t('desktop.notifications.attention_hint')}
        />
        <Switch
          checked={settings.done}
          onChange={(done) => setNotificationSettings({ done })}
          label={t('desktop.notifications.done')}
          description={t('desktop.notifications.done_hint')}
        />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <button
          type="button"
          onClick={() =>
            void sendTestNotification().then(
              () => setTest('sent'),
              () => setTest('failed'),
            )
          }
          className="focus-ring shrink-0 rounded-full border border-border bg-card/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
        >
          {t('desktop.notifications.test')}
        </button>
        {test !== 'idle' ? (
          <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
            {t(`desktop.notifications.test_${test}`)}
          </p>
        ) : null}
      </div>
    </section>
  )
}
