/** Tests of the command and permissions rules of a connector, on the real defaults of the bundled plugins. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { PluginConfigField } from '@/domain/entities'
import { accessOf, accessUpdate, withWriting, writes } from './connector-access'

/** Settings declared by a bundled plugin; vitest runs in `ui/`. */
function fieldsOf(plugin: string): PluginConfigField[] {
  const manifest = JSON.parse(readFileSync(resolve(process.cwd(), '../pi/plugins', plugin, '.claude-plugin/plugin.json'), 'utf8'))
  return Object.entries(manifest.userConfig as Record<string, Partial<PluginConfigField>>).map(([key, f]) => ({
    key,
    kind: 'string',
    title: '',
    description: '',
    required: false,
    sensitive: false,
    default: null,
    ...f,
  }))
}

describe('connector access', () => {
  const microsoft = fieldsOf('aion-microsoft-365')
  const initial = accessOf(microsoft, {})

  /** Scenario: a new user: agents write and send mail and read shared mailboxes; the rest is read-only. */
  it('starts with mail only', () => {
    expect([writes(initial, 'mail'), writes(initial, 'other')]).toEqual([true, false])
    expect(initial.scopes.split('\n')).toEqual(['User.Read', 'Mail.ReadWrite', 'Mail.Send', 'Mail.Read.Shared', 'Calendars.Read', 'Contacts.Read', 'Files.Read', 'Tasks.Read'])
  })

  /** Scenario: the user also allows changes to calendar, contacts, files and tasks. */
  it('allows writing the rest', () => {
    const next = withWriting(initial, 'other', true)
    expect(writes(next, 'other')).toBe(true)
    expect(next.scopes.split('\n').slice(4)).toEqual(['Calendars.ReadWrite', 'Contacts.ReadWrite', 'Files.ReadWrite', 'Tasks.ReadWrite'])
  })

  /** Scenario: nothing may write: the server is told to be read-only, too. On again gives back the exact defaults. */
  it('goes read-only and back to the defaults', () => {
    const off = withWriting(initial, 'mail', false)
    expect(off.command).toContain('--read-only')
    expect(off.scopes).not.toMatch(/ReadWrite|Send/)
    const back = withWriting(off, 'mail', true)
    expect(back).toEqual(initial)
    expect(accessUpdate(microsoft, { command: { value: 'npx x', set: true }, scopes: { value: 'User.Read', set: true } }, back)).toEqual({ command: null, scopes: null })
  })

  /** Scenario: permissions and options typed by hand survive the switch. */
  it('keeps what the user added', () => {
    const custom = { command: `${initial.command} --cloud china`, scopes: 'Mail.Read, Sites.Read.All\nChat.Read' }
    const next = withWriting(custom, 'mail', true)
    expect(next.scopes).toBe('Mail.ReadWrite\nMail.Send\nSites.Read.All\nChat.Read')
    expect(next.command).toContain('--cloud china')
  })

  /** Scenario: writing from shared mailboxes was added by hand: turning mail off removes that as well. */
  it('turns off shared mailboxes with mail', () => {
    const custom = { ...initial, scopes: 'Mail.ReadWrite Mail.ReadWrite.Shared Mail.Send.Shared' }
    expect(withWriting(custom, 'mail', false).scopes).toBe('Mail.Read\nMail.Read.Shared')
  })

  /** Scenario: write permissions made harmless by `--read-only`: allowing mail must not enable the files. */
  it('does not wake up the other area', () => {
    const custom = { command: `${initial.command} --read-only`, scopes: 'Mail.Read Files.ReadWrite' }
    expect(withWriting(custom, 'mail', true).scopes).toBe('Mail.ReadWrite\nMail.Send\nFiles.Read')
  })

  /** Scenario: nothing changed: nothing to save. Gmail has permissions but no command. */
  it('saves only changes', () => {
    expect(accessUpdate(microsoft, {}, initial)).toEqual({})
    const gmail = accessOf(fieldsOf('aion-gmail'), {})
    expect(gmail.command).toBeNull()
    expect(withWriting(gmail, 'mail', true)).toEqual(gmail)
    expect(accessUpdate(fieldsOf('aion-gmail'), {}, { ...gmail, scopes: 'a  b' })).toEqual({ scopes: 'a b' })
  })
})
