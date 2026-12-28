/**
 * "Notifications" section of the Settings screen: what to be told about, and a test.
 *
 * Role: edits the choices of `settings.ts`, and the one on automations, which the shell keeps
 * (`lifecycle.rs`) because runs start without the UI. The test exists because the systems do not tell an app
 * that the user (or a focus mode) silenced it, so trying is the only way to find out. Nothing is
 * rendered outside the desktop app, which has no system notifications. Used by `screens/Settings.tsx`.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'

import { Switch } from '@/components/ui/Switch'
import { useT } from '@/i18n/use-t'
import { sendTestNotification } from './agent-notifications'
import { setNotificationSettings, useNotificationSettings } from './settings'

export function NotificationSettings() {
  const t = useT()
  const settings = useNotificationSettings()
  const [test, setTest] = useState<'idle' | 'sent' | 'failed'>('idle')
  // Null until the shell has answered: the switch shows only with its real value.
  const [automationStart, setAutomationStart] = useState<boolean | null>(null)
  useEffect(() => {
    if (!isTauri()) return
    let alive = true
    void invoke<boolean>('automation_start_notice_get').then(
      (on) => alive && setAutomationStart(on),
      () => {},
    )
    return () => {
      alive = false
    }
  }, [])
  /** Shows the choice at once and takes it back if the shell could not save it. */
  const changeAutomationStart = (enabled: boolean) => {
    setAutomationStart(enabled)
    void invoke('automation_start_notice_set', { enabled }).catch(() => setAutomationStart(!enabled))
  }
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
        {automationStart !== null ? (
          <Switch
            checked={automationStart}
            onChange={changeAutomationStart}
            label={t('desktop.notifications.automation_start')}
            description={t('desktop.notifications.automation_start_hint')}
          />
        ) : null}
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
