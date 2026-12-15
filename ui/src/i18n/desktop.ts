/**
 * Translations of the strings that exist only in AION Desktop (`desktop.*` keys).
 *
 * Role: chat-ui's own `useT` serves the strings of the reused components; ours live in
 * `it.json` / `en.json` next to this file. The current language comes from chat-ui's i18n store
 * (so one language selector drives both). Only Italian and English are translated here: for
 * es/fr/de chat-ui shows its own translations and our strings fall back to English.
 * Used by every screen under `ui/src/screens`.
 */
import { getLocale } from '@/lib/i18n/i18n-store'
import { useT } from '@/lib/i18n/use-t'
import en from './en.json'
import it from './it.json'

type Dict = { [key: string]: string | Dict }

const DICTIONARIES: Record<string, Dict> = { it, en }

/** Resolve a dotted key in one dictionary; undefined when missing. */
function lookup(dict: Dict, key: string): string | undefined {
  let cur: string | Dict | undefined = dict
  for (const part of key.split('.')) {
    if (typeof cur !== 'object' || cur === null) return undefined
    cur = cur[part]
  }
  return typeof cur === 'string' ? cur : undefined
}

/** Translate a `desktop.*` key in the current language, replacing `{{name}}` placeholders. */
export function translateDesktop(key: string, vars?: Record<string, string | number>): string {
  const dict = DICTIONARIES[getLocale()] ?? en
  const text = lookup(dict, key) ?? lookup(en, key) ?? key
  return vars ? text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars[k] ?? `{{${k}}}`)) : text
}

/**
 * Hook returning `t` for desktop strings. It calls chat-ui's `useT` only to subscribe to the
 * language store, so components re-render when the language changes.
 */
export function useDesktopT(): typeof translateDesktop {
  useT()
  return translateDesktop
}
