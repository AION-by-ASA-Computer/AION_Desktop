/**
 * The Settings screen: a floating menu with the sections, the open section next to it.
 *
 * Role: rendered by `screens/Settings.tsx`, reached from the profile menu of the sidebar. The open section is
 * in the address (`/settings/<section>`), so Back works and other screens can link to one. When the
 * screen is narrow the menu becomes a bar above the section: the width that counts is that of the screen
 * without the sidebar, hence the container query.
 */
import { isTauri } from '@tauri-apps/api/core'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

import { useT } from '@/i18n/use-t'
import { usePathname } from '@/router'
import { ModelsSection } from '@/screens/models/ModelsSection'
import { NotificationSettings } from '@/shell/notifications/NotificationSettings'
import { AboutUpdates } from '@/shell/updater/AboutUpdates'
import { OcrSection } from './OcrSection'
import { PreferencesSection } from './PreferencesSection'
import { SettingsMenu } from './SettingsMenu'
import { settingsSectionFromPath, type SettingsSectionId } from './sections'
import './settings.css'

/** What each section shows under its title. */
const CONTENT: Record<SettingsSectionId, () => ReactNode> = {
  models: () => <ModelsSection />,
  notifications: () => <NotificationSettings />,
  preferences: () => <PreferencesSection />,
  ocr: () => <OcrSection />,
  about: () => <AboutUpdates />,
}

export default function SettingsPage() {
  const t = useT()
  const current = settingsSectionFromPath(usePathname())
  const scroller = useRef<HTMLDivElement>(null)
  // Every section starts from the top, instead of the scroll position of the previous one.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [current.id])
  return (
    // `settings-scope` draws the page on a 16px scale: the 14px root makes the small texts too small here.
    <div ref={scroller} className="settings-scope @container h-full overflow-y-auto text-foreground [scrollbar-gutter:stable]">
      <div className="mx-auto flex max-w-[74rem] flex-col gap-7 px-5 pb-16 pt-5 @4xl:flex-row @4xl:gap-10 @4xl:px-8 @4xl:pt-8">
        <SettingsMenu current={current.id} />
        <div className="min-w-0 flex-1">
          <header className="mb-7 @4xl:pt-1">
            <h1 className="text-2xl font-bold tracking-tight">{t(`desktop.settings.sections.${current.id}.title`)}</h1>
            <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
              {t(`desktop.settings.sections.${current.id}.intro`)}
            </p>
          </header>
          {current.desktopOnly && !isTauri() ? (
            <p className="st-panel px-6 py-5 text-sm text-muted-foreground">{t('desktop.settings.desktop_only')}</p>
          ) : (
            CONTENT[current.id]()
          )}
        </div>
      </div>
    </div>
  )
}
