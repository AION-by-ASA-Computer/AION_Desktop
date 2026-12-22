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

  /** Scenario: the user turns writing on: server option and permissions change together. */
  it('allows writing', () => {
    expect(writes(initial)).toBe(false)
    const next = withWriting(initial, true)
    expect(writes(next)).toBe(true)
    expect(next.scopes.split('\n')).toEqual(['User.Read', 'Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite', 'Contacts.ReadWrite', 'Files.ReadWrite', 'Tasks.ReadWrite'])
  })

  /** Scenario: on and off again: back to the exact defaults, so nothing custom stays saved. */
  it('goes back to the defaults', () => {
    const back = withWriting(withWriting(initial, true), false)
    expect(back).toEqual(initial)
    expect(accessUpdate(microsoft, { command: { value: 'npx x', set: true }, scopes: { value: 'User.Read', set: true } }, back)).toEqual({ command: null, scopes: null })
  })

  /** Scenario: permissions and options typed by hand survive the switch. */
  it('keeps what the user added', () => {
    const custom = { command: `${initial.command} --cloud china`, scopes: 'Mail.Read, Sites.Read.All\nChat.Read' }
    const next = withWriting(custom, true)
    expect(next.scopes).toBe('Mail.ReadWrite\nMail.Send\nSites.Read.All\nChat.Read')
    expect(next.command).toContain('--cloud china')
  })

  /** Scenario: nothing changed: nothing to save. Gmail has permissions but no command. */
  it('saves only changes', () => {
    expect(accessUpdate(microsoft, {}, initial)).toEqual({})
    const gmail = accessOf(fieldsOf('aion-gmail'), {})
    expect(gmail.command).toBeNull()
    expect(withWriting(gmail, true)).toEqual(gmail)
    expect(accessUpdate(fieldsOf('aion-gmail'), {}, { ...gmail, scopes: 'a  b' })).toEqual({ scopes: 'a b' })
  })
})
