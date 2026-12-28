/**
 * "Notifications" section of the Settings screen: an example with a test, then what to be told about in chats
 * and in automations.
 *
 * Role: edits the choices of `settings.ts`, and the one on automations, which the shell keeps
 * (`lifecycle.rs`) because runs start without the UI. The test exists because the systems do not tell an app
 * that the user (or a focus mode) silenced it, so trying is the only way to find out. Nothing is
 * rendered outside the desktop app, which has no system notifications. Used by `screens/settings/SettingsPage.tsx`,
 * which gives the title of the section.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { SettingsGroup, SwitchRow } from '@/screens/settings/parts'
import { sendTestNotification } from './agent-notifications'
import { setNotificationSettings, useNotificationSettings } from './settings'

/** The kinds the user can turn on and off. */
type Kind = 'attention' | 'done' | 'automation_start'

/** Texts of the example of each kind: the ones of the real notifications. An automation start has no button. */
const EXAMPLES: Record<Kind, { title: string; body: string; action?: string }> = {
  attention: { title: 'desktop.notifications.example_chat', body: 'desktop.notifications.reason.question', action: 'desktop.notifications.action.reply' },
  done: { title: 'desktop.notifications.example_chat', body: 'desktop.notifications.reason.done', action: 'desktop.notifications.action.open_chat' },
  automation_start: { title: 'desktop.shell.automation.startedTitle', body: 'desktop.shell.automation.startedBody' },
}

/** Picture of a notification of this kind, faded when the user does not receive it. */
function ExampleToast({ kind, on }: { kind: Kind; on: boolean }) {
  const t = useT()
  const example = EXAMPLES[kind]
  return (
    // The key plays the entrance again when the kind changes.
    <div key={kind} aria-hidden className="st-toast w-72 max-w-full shrink-0">
      <div className={cn('rounded-2xl bg-popover p-4 shadow-xl ring-1 ring-foreground/10 transition-opacity', !on && 'opacity-40')}>
        <div className="flex items-start gap-3">
          <img src="/favicon.png" alt="" className="h-10 w-10 shrink-0 rounded-xl" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{t(example.title, { name: t('desktop.notifications.example_automation') })}</p>
            <p className="mt-0.5 text-[0.93em] leading-snug text-muted-foreground">{t(example.body)}</p>
          </div>
        </div>
        {example.action ? (
          <p className="mt-3 rounded-lg bg-primary py-1.5 text-center text-xs font-semibold text-primary-foreground">{t(example.action)}</p>
        ) : null}
      </div>
    </div>
  )
}

export function NotificationSettings() {
  const t = useT()
  const settings = useNotificationSettings()
  const [test, setTest] = useState<'idle' | 'sent' | 'failed'>('idle')
  // The kind shown in the example: the last one the user pointed at.
  const [kind, setKind] = useState<Kind>('attention')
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
  const on = kind === 'automation_start' ? automationStart !== false : settings[kind]
  return (
    <>
      <section
        aria-labelledby="notifications-example"
        className="st-stage flex flex-wrap items-center justify-between gap-x-8 gap-y-6 px-7 py-7"
      >
        <div className="min-w-52 flex-1">
          <h2 id="notifications-example" className="text-lg font-semibold tracking-tight">
            {t('desktop.notifications.example_title')}
          </h2>
          <p className="mt-1.5 max-w-[40ch] text-sm leading-relaxed text-muted-foreground">{t('desktop.notifications.test_hint')}</p>
          <button
            type="button"
            onClick={() =>
              void sendTestNotification().then(
                () => setTest('sent'),
                () => setTest('failed'),
              )
            }
            className="st-btn focus-ring mt-5"
          >
            {t('desktop.notifications.test')}
          </button>
          {test !== 'idle' ? (
            <p role="status" className="mt-3 max-w-[44ch] text-[0.93em] leading-snug text-muted-foreground">
              {t(`desktop.notifications.test_${test}`)}
            </p>
          ) : null}
        </div>
        {/* Room for the tallest example, so that the rows below do not move under the pointer. */}
        <div className="flex min-h-36 items-center">
          <ExampleToast kind={kind} on={on} />
        </div>
      </section>

      <SettingsGroup title={t('desktop.notifications.chats_title')}>
        <SwitchRow
          title={t('desktop.notifications.attention')}
          hint={t('desktop.notifications.attention_hint')}
          checked={settings.attention}
          onChange={(attention) => setNotificationSettings({ attention })}
          onPoint={() => setKind('attention')}
        />
        <SwitchRow
          title={t('desktop.notifications.done')}
          hint={t('desktop.notifications.done_hint')}
          checked={settings.done}
          onChange={(done) => setNotificationSettings({ done })}
          onPoint={() => setKind('done')}
        />
      </SettingsGroup>

      <SettingsGroup title={t('desktop.notifications.automations_title')}>
        {automationStart !== null ? (
          <SwitchRow
            title={t('desktop.notifications.automation_start')}
            hint={t('desktop.notifications.automation_start_hint')}
            checked={automationStart}
            onChange={changeAutomationStart}
            onPoint={() => setKind('automation_start')}
          />
        ) : null}
        {/* Not a choice: said here so that nobody looks for the missing switch. */}
        <p className="px-6 py-4 text-[0.93em] text-muted-foreground">{t('desktop.notifications.automation_end')}</p>
      </SettingsGroup>
    </>
  )
}
