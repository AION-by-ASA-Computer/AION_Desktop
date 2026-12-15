/**
 * Language store of the UI (Italian / English).
 *
 * Role: single source of truth for the current locale and the `t()` translation function. It is
 * a `useSyncExternalStore`-compatible store, so every component re-renders on a language change
 * without a Provider (see `use-t.ts`). Derived from AION_Agents chat-ui `lib/i18n/i18n-store.ts`
 * (commit c860fcd, Apache-2.0) and reduced to the two languages the desktop ships; the `desktop.*`
 * namespace of AION Desktop lives in the same dictionaries (no second lookup path).
 *
 * The locale is persisted in localStorage under `aion_chat_language`, the same key the pre-paint
 * script in `index.html` reads, so the first paint already has the right `<html lang>`.
 */

import it from './locales/it.json'
import en from './locales/en.json'

export type Locale = 'it' | 'en'

type NestedDict = { [key: string]: string | NestedDict }

const DICTIONARIES: Record<Locale, NestedDict> = { it, en }

export const SUPPORTED_LOCALES: readonly Locale[] = ['it', 'en']
const STORAGE_KEY = 'aion_chat_language'
/** Fallback both for unknown browser languages and for keys missing in the active dictionary. */
const DEFAULT_LOCALE: Locale = 'en'

let currentLocale: Locale = DEFAULT_LOCALE
const listeners = new Set<() => void>()

function notifyListeners(): void {
  listeners.forEach((fn) => fn())
}

function isValidLocale(value: unknown): value is Locale {
  return SUPPORTED_LOCALES.includes(value as Locale)
}

/** Map `navigator.language(s)` to a supported locale, `en` when none matches. */
export function detectBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return DEFAULT_LOCALE
  const primary = (navigator.language || '').split('-')[0]?.toLowerCase()
  if (isValidLocale(primary)) return primary
  for (const lang of navigator.languages || []) {
    const code = String(lang).split('-')[0]?.toLowerCase()
    if (isValidLocale(code)) return code
  }
  return DEFAULT_LOCALE
}

/**
 * Load the locale from localStorage (or detect it from the browser and persist it).
 * Called once at startup by `LanguageSync`; notifies subscribers when the value changes.
 */
export function initLocaleFromStorage(): void {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    currentLocale = isValidLocale(stored) ? stored : detectBrowserLocale()
    if (!isValidLocale(stored)) localStorage.setItem(STORAGE_KEY, currentLocale)
    notifyListeners()
  } catch {
    // localStorage unavailable (sandboxed WebView): keep the default locale.
  }
}

/** Subscribe to locale changes (for `useSyncExternalStore`); returns the unsubscribe function. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Current locale (snapshot for `useSyncExternalStore`). */
export function getLocale(): Locale {
  return currentLocale
}

/** Switch language, persist it and notify every subscribed component. Ignores unknown codes. */
export function setLocale(locale: Locale): void {
  if (!isValidLocale(locale)) return
  currentLocale = locale
  try {
    localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    // Not persisted: the choice still applies for this session.
  }
  notifyListeners()
}

/** Resolve a dotted path (`"settings.tab.account"`) in a nested dictionary. */
function getNestedValue(dict: NestedDict, path: string): string | undefined {
  let current: string | NestedDict | undefined = dict
  for (const key of path.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined
    current = current[key]
  }
  return typeof current === 'string' ? current : undefined
}

/** Replace `{{name}}` placeholders; unknown placeholders are left visible to expose bugs. */
function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => (vars[key] !== undefined ? String(vars[key]) : `{{${key}}}`))
}

/**
 * Translate a dotted key in the current language.
 *
 * @param key dotted key, e.g. `"settings.title"` or `"desktop.nav.models"`
 * @param vars values for `{{name}}` placeholders
 * @returns the translation, the English one when missing, or the key itself (makes gaps visible)
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const value = getNestedValue(DICTIONARIES[currentLocale], key)
  if (value !== undefined) return interpolate(value, vars)
  if (currentLocale !== DEFAULT_LOCALE) {
    const fallback = getNestedValue(DICTIONARIES[DEFAULT_LOCALE], key)
    if (fallback !== undefined) return interpolate(fallback, vars)
  }
  return key
}
