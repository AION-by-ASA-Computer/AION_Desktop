/**
 * Rules of the "What it can do" form of a connector: command line and permissions of its server.
 *
 * Role: pure helpers for `ConnectorAccess.tsx`. The "allow writing" switch is only a shortcut that edits the two
 * texts (removes `--read-only`, turns `Mail.Read` into `Mail.ReadWrite`…), so what the user added by hand is kept and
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

/** Graph permission families whose write form is `<name>.ReadWrite`. */
const WRITABLE = ['Mail', 'Calendars', 'Contacts', 'Files', 'Tasks']

/** Sending mail is a permission of its own, not part of `Mail.ReadWrite`. */
const SEND = 'Mail.Send'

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

/** True when the server may change things: its command does not ask for read-only. */
export const writes = (access: Access): boolean => access.command !== null && !access.command.split(/\s+/).includes(READ_ONLY)

/** `access` with writing allowed or not; everything else the user typed stays. */
export function withWriting(access: Access, on: boolean): Access {
  if (access.command === null) return access
  const words = access.command.trim().split(/\s+/).filter((w) => w !== READ_ONLY)
  // Where the default command has it, so that on and off again gives back the same text.
  if (!on) words.splice(words.includes('--org-mode') ? words.indexOf('--org-mode') + 1 : words.length, 0, READ_ONLY)
  const swapped = splitScopes(access.scopes)
    .filter((s) => on || s !== SEND)
    .map((s) => {
      const [name, kind] = s.split('.')
      if (!WRITABLE.includes(name) || s.split('.').length !== 2) return s
      if (on && kind === 'Read') return `${name}.ReadWrite`
      return !on && kind === 'ReadWrite' ? `${name}.Read` : s
    })
  // Sending is added only next to mail: a user who removed mail does not want it back.
  if (on && swapped.includes('Mail.ReadWrite')) swapped.splice(swapped.indexOf('Mail.ReadWrite') + 1, 0, SEND)
  return { command: multiLine(words.join(' ')), scopes: [...new Set(swapped)].join('\n') }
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
