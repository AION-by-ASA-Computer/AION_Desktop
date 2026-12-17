// @vitest-environment happy-dom
/**
 * Tests of the Capacità picker (`SkillPicker`): the three tabs (Plugin, Skill, Servizi), their counters, the
 * tri-state bundle switch and the sync between tabs. The selection rules themselves are covered in
 * `skill-selection.test.ts`; here only what the picker shows and which selection it sends back.
 */
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentPluginSelection, PluginInfo } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { SkillPicker } from './SkillPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const L = (key: string, vars?: Record<string, string | number>) => t(`desktop.agents.${key}`, vars)

/** A plugin with two skills and two services (one the app cannot run, so it must never be offered). */
const plugin = (over: Partial<PluginInfo> = {}): PluginInfo => ({
  id: 'gws',
  name: 'Google Workspace',
  version: '1',
  description: 'Mail and calendar',
  origin: 'import',
  kind: 'plugin',
  skills: [
    { name: 'triage', title: 'triage', description: 'Sorts the inbox' },
    { name: 'calendar', title: 'calendar', description: 'Finds slots' },
  ],
  mcpServers: [
    { name: 'gmail', transport: 'http', target: 'https://x' },
    { name: 'sse-only', transport: 'other', target: 'https://y', unsupported: 'unsupported_transport:sse' },
  ],
  configFields: [],
  unsupported: [],
  hasScripts: false,
  ...over,
})
const builtin = plugin({ id: 'aion', name: 'AION', origin: 'builtin', kind: 'plugin', description: '', skills: [{ name: 'search', title: 'search', description: 'Web search' }], mcpServers: [] })
/** The user's own skills (kind `skills`) and a lone MCP server (kind `server`): the only things the Skill and Servizi tabs list. */
const mine = plugin({ id: 'personal', name: 'personal', origin: 'personal', kind: 'skills', description: '', skills: [{ name: 'my-skill', title: 'my-skill', description: 'Mine' }, { name: 'other', title: 'other', description: 'Other one' }], mcpServers: [] })
const lone = plugin({ id: 'solo', name: 'solo', kind: 'server', description: '', skills: [], mcpServers: [{ name: 'solo', transport: 'http', target: 'https://z' }] })
const broken = plugin({ id: 'old', name: 'Old pack', skills: [], mcpServers: [], error: 'bad manifest' })

let root: Root
let host: HTMLElement
/** The last selection the picker reported, kept by the harness state. */
let current: AgentPluginSelection | undefined

/** Harness that owns the selection like the editor does. */
function Harness({ plugins, start }: { plugins: PluginInfo[]; start: AgentPluginSelection | undefined }) {
  const [sel, setSel] = useState(start)
  // Recorded in the callback (not during render) so tests can read what the picker last reported.
  const change = (next: AgentPluginSelection) => {
    current = next
    setSel(next)
  }
  return <SkillPicker plugins={plugins} selection={sel} onChange={change} />
}

async function mount(plugins: PluginInfo[], start?: AgentPluginSelection) {
  await act(async () => root.render(<Harness plugins={plugins} start={start} />))
}
const tab = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('[role=tab]')).find((b) => b.querySelector('b')?.textContent === label)!
const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.ag-r'))
const row = (name: string) => rows().find((r) => r.querySelector('b')?.textContent?.startsWith(name))!
const click = (el: Element) => act(async () => (el as HTMLElement).click())
const counter = (label: string) => tab(label).querySelector('small')!.textContent

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('SkillPicker', () => {
  /** Scenario: three tabs, the Plugin one always present; skills and services of real plugins are not repeated in the other tabs. */
  it('shows three tabs and lists only standalone skills and services outside the Plugin tab', async () => {
    await mount([builtin, plugin(), mine, lone])
    expect(Array.from(host.querySelectorAll('[role=tab]')).length).toBe(3)
    // Default selection: only the built-in plugin is on.
    expect(counter(L('tabPlugin'))).toBe(L('tabPluginCount', { on: 1, total: 2 }))
    expect(rows().map((r) => r.querySelector('b')?.firstChild?.textContent)).toEqual(['AION', 'Google Workspace'])
    await click(tab(L('tabSkill')))
    expect(rows().map((r) => r.querySelector('b')?.firstChild?.textContent)).toEqual(['my-skill', 'other'])
    await click(tab(L('tabServer')))
    expect(rows().map((r) => r.querySelector('b')?.firstChild?.textContent)).toEqual(['solo'])
  })

  /** Scenario: with only the built-in plugin the Plugin tab is still shown and is the one the picker opens on. */
  it('keeps the Plugin tab with a single real plugin', async () => {
    await mount([builtin, mine])
    expect(Array.from(host.querySelectorAll('[role=tab]')).length).toBe(3)
    expect(tab(L('tabPlugin')).getAttribute('aria-selected')).toBe('true')
    expect(rows().map((r) => r.querySelector('b')?.firstChild?.textContent)).toEqual(['AION'])
  })

  /** Scenario: the bundle switch turns the whole plugin on, then off. */
  it('turns a whole plugin on and off from the Plugin tab', async () => {
    await mount([builtin, plugin()])
    expect(row('Google Workspace').getAttribute('aria-checked')).toBe('false')
    await click(row('Google Workspace'))
    expect(row('Google Workspace').getAttribute('aria-checked')).toBe('true')
    expect(current!.gws).toEqual({ enabled: true, disabledSkills: [] })
    await click(row('Google Workspace'))
    expect(current!.gws.enabled).toBe(false)
  })

  /** Scenario: a plugin with one skill switched off in the selection shows as "mixed" on the Plugin tab. */
  it('shows a partly-on plugin as mixed', async () => {
    await mount([builtin, plugin()], { gws: { enabled: true, disabledSkills: ['triage'] }, aion: { enabled: true, disabledSkills: [] } })
    expect(row('Google Workspace').getAttribute('aria-checked')).toBe('mixed')
    expect(host.textContent).toContain(L('pluginSomeOn', { on: 2, total: 3 }))
  })

  /** Scenario: a personal skill and a lone server switch on their own, and the counters follow. */
  it('switches standalone skills and services on and off', async () => {
    await mount([builtin, plugin(), mine, lone])
    await click(tab(L('tabSkill')))
    await click(row('my-skill'))
    expect(row('my-skill').getAttribute('aria-checked')).toBe('true')
    expect(counter(L('tabSkill'))).toBe(L('tabSkillCount', { on: 1, total: 2 }))
    await click(tab(L('tabServer')))
    expect(row('solo').querySelector('.from')!.textContent).not.toContain(' · ')
    await click(row('solo'))
    expect(current!.solo.enabled).toBe(true)
    expect(counter(L('tabServer'))).toBe(L('tabServerCount', { on: 1, total: 1 }))
  })

  /** Scenario: allowed tools show under a lone service that is on, and the chip's X takes the permission back. */
  it('lists the allowed tools of a service and revokes one', async () => {
    await mount([lone], { solo: { enabled: true, disabledSkills: [], allowedTools: ['solo/send'] } })
    await click(tab(L('tabServer')))
    expect(host.querySelector('.ag-ok')!.textContent).toContain('send')
    await click(host.querySelector('.ag-ok button')!)
    expect(current!.solo.allowedTools).toBeUndefined()
    expect(host.querySelector('.ag-ok')).toBeNull()
  })

  /** Scenario: search and "Solo attive" filter the tab in view; an empty result says so. */
  it('filters by search and by "only on"', async () => {
    await mount([builtin, plugin(), mine], { personal: { enabled: true, disabledSkills: ['other'] } })
    await click(tab(L('tabSkill')))
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!
    const type = (v: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    await type('one')
    expect(rows().map((r) => r.querySelector('b')?.firstChild?.textContent)).toEqual(['other'])
    await type('zzz')
    expect(host.querySelector('.ag-none')).not.toBeNull()
    await type('')
    await click(host.querySelector('.ag-tg')!)
    expect(rows().map((r) => r.querySelector('b')?.firstChild?.textContent)).toEqual(['my-skill'])
  })

  /** Scenario: a damaged plugin has no row and gets one warning, only when nothing filters the list. */
  it('warns about a damaged plugin without offering it', async () => {
    await mount([builtin, broken])
    expect(rows().length).toBe(1)
    expect(host.querySelector('.ag-brk')!.textContent).toContain('Old pack')
    await click(host.querySelector('.ag-tg')!)
    expect(host.querySelector('.ag-brk')).toBeNull()
  })

  /** Scenario: arrow keys move between tabs (WAI-ARIA tabs) and select the one reached. */
  it('moves between tabs with the arrow keys', async () => {
    await mount([builtin, plugin()])
    await act(async () => tab(L('tabPlugin')).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(tab(L('tabSkill')).getAttribute('aria-selected')).toBe('true')
    expect(tab(L('tabPlugin')).tabIndex).toBe(-1)
  })
})
