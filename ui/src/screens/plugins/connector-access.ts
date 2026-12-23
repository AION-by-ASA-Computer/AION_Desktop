/**
 * Rules of the "What it can do" form of a connector: command line and permissions of its server.
 *
 * Role: pure helpers for `ConnectorAccess.tsx`. The two "allow writing" switches are only shortcuts that edit the
 * two texts (remove `--read-only`, turn `Mail.Read` into `Mail.ReadWrite`…), so what the user added by hand is kept and
 * what they see is exactly what runs. The shell checks the result again (`check_settings` in
 * `src-tauri/src/connectors/mod.rs`).
 */
import type { PluginConfigField, PluginConfigValue } from '@/domain/entities'
import { multiLine, oneLine } from './command-text'

/** Setting keys of the server (as opposed to the company app's IDs). The first exists only for Microsoft. */
export const ACCESS_KEYS = ['command', 'scopes'] as const

/**
 * The two texts of the form, one option and one permission per line; `command` is null for a remote server, which has
 * none. They are saved on one line.
 */
export interface Access {
  command: string | null
  scopes: string
}

/** Option of the Microsoft server that hides every tool that changes something. */
const READ_ONLY = '--read-only'

/** What a switch of the form allows to change: the user's mail, or everything else in the account. */
export type WriteArea = 'mail' | 'other'

/** Graph permission families of each area, whose write form is `<name>.ReadWrite`. */
const FAMILIES: Record<WriteArea, string[]> = { mail: ['Mail'], other: ['Calendars', 'Contacts', 'Files', 'Tasks'] }

/** Sending mail is a permission of its own, not part of `Mail.ReadWrite`. */
const SEND = 'Mail.Send'

/** True for a permission that lets the server change something, such as `Mail.ReadWrite` or `Mail.Send.Shared`. */
const isWrite = (scope: string): boolean => /\.(ReadWrite|Send)\b/.test(scope)

/** Splits a list of permissions typed or pasted with spaces, commas or line breaks. */
export const splitScopes = (text: string): string[] => [...new Set(text.split(/[\s,]+/).filter(Boolean))]

/** What is in force now: the user's values, else the plugin's defaults. */
export function accessOf(fields: PluginConfigField[], stored: Record<string, PluginConfigValue>): Access {
  const value = (key: string) => {
    const field = fields.find((f) => f.key === key)
    return field ? (stored[key]?.value ?? field.default ?? '') : null
  }
  const command = value('command')
  return { command: command === null ? null : multiLine(command), scopes: splitScopes(value('scopes') ?? '').join('\n') }
}

/** True when the server may change things in `area`: it is not read-only and has a permission for it. */
export function writes(access: Access, area: WriteArea): boolean {
  if (access.command === null || access.command.split(/\s+/).includes(READ_ONLY)) return false
  return splitScopes(access.scopes).some((s) => isWrite(s) && FAMILIES[area].includes(s.split('.')[0]))
}

/** The write permissions of `area` turned into their read form (`Mail.ReadWrite.Shared` → `Mail.Read.Shared`), sending removed. */
const readForm = (scopes: string[], area: WriteArea): string[] =>
  scopes.flatMap((s) => (!isWrite(s) || !FAMILIES[area].includes(s.split('.')[0]) ? s : s.startsWith(SEND) ? [] : s.replace('.ReadWrite', '.Read')))

/**
 * `access` with writing in `area` allowed or not; everything else the user typed stays. Shared mailboxes are never
 * opened to writing from here: who wants that adds `Mail.ReadWrite.Shared` or `Mail.Send.Shared` to the text.
 */
export function withWriting(access: Access, area: WriteArea, on: boolean): Access {
  if (access.command === null) return access
  const words = access.command.trim().split(/\s+/)
  let scopes = splitScopes(access.scopes)
  // Write permissions have no effect next to `--read-only`: removing the option for one area must not wake up the other.
  if (words.includes(READ_ONLY)) scopes = readForm(scopes, area === 'mail' ? 'other' : 'mail')
  if (on) {
    scopes = scopes.map((s) => (FAMILIES[area].some((f) => s === `${f}.Read`) ? s.replace('.Read', '.ReadWrite') : s))
    // Sending is added only next to mail: a user who removed mail does not want it back.
    if (scopes.includes('Mail.ReadWrite') && area === 'mail') scopes.splice(scopes.indexOf('Mail.ReadWrite') + 1, 0, SEND)
  } else scopes = readForm(scopes, area)
  const command = words.filter((w) => w !== READ_ONLY)
  // Nothing left to write: the server also hides its tools, whatever the account would allow.
  if (!scopes.some(isWrite)) command.splice(command.includes('--org-mode') ? command.indexOf('--org-mode') + 1 : command.length, 0, READ_ONLY)
  return { command: multiLine(command.join(' ')), scopes: [...new Set(scopes)].join('\n') }
}

/** What to save: only what differs from the stored values; a text equal to the default clears the user's one. */
export function accessUpdate(fields: PluginConfigField[], stored: Record<string, PluginConfigValue>, next: Access): Record<string, string | null> {
  const typed: Record<string, string> = { scopes: splitScopes(next.scopes).join(' ') }
  if (next.command !== null) typed.command = oneLine(next.command)
  const out: Record<string, string | null> = {}
  for (const [key, text] of Object.entries(typed)) {
    const fallback = fields.find((f) => f.key === key)?.default ?? ''
    const value = text === '' || text === fallback ? null : text
    if (value !== (stored[key]?.value ?? null)) out[key] = value
  }
  return out
}
