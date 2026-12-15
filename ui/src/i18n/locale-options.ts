/**
 * Languages offered by the language selector (profile menu / settings).
 *
 * Role: display data (name, flag) for the locales the desktop ships. Derived from AION_Agents
 * chat-ui `lib/i18n/locale-options.ts` (commit c860fcd, Apache-2.0), reduced to Italian and English.
 */
import type { Locale } from './i18n-store'

export const LOCALE_OPTIONS: ReadonlyArray<{ code: Locale; name: string; flag: string }> = [
  { code: 'it', name: 'Italiano', flag: '🇮🇹' },
  { code: 'en', name: 'English', flag: '🇬🇧' },
]

/** Option for a locale code; English when the code is unknown. */
export function localeOption(code: Locale) {
  return LOCALE_OPTIONS.find((opt) => opt.code === code) ?? LOCALE_OPTIONS[1]
}
