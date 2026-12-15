/**
 * Invisible component that applies the stored UI language at startup and keeps `<html lang>` in
 * step with it.
 *
 * Role: mounted once in `main.tsx`. Derived from AION_Agents chat-ui `components/i18n/LanguageSync.tsx`
 * (commit c860fcd, Apache-2.0) without its server round trips: the desktop has no user account to
 * save the language to (it stays in localStorage) and the theme is already applied before the first
 * paint by the inline script in `index.html`.
 */
import { useEffect } from 'react'
import { getLocale, initLocaleFromStorage } from './i18n-store'
import { useT } from './use-t'

export function LanguageSync() {
  // Subscribing through useT re-renders this component on every language change.
  useT()

  // Read the stored language once, after mount (the store starts on the default locale).
  useEffect(() => {
    initLocaleFromStorage()
  }, [])

  // Accessibility: screen readers and spell checkers use the document language.
  useEffect(() => {
    document.documentElement.lang = getLocale()
  })

  return null
}
