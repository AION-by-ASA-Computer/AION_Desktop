// @vitest-environment happy-dom
/**
 * Tests of the Plugins screen over the in-memory ports: the short gallery and its "Show all" pages, giving one skill
 * to one agent, and changing (and resetting) the command of a plugin's server.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { BUILTIN_PLUGIN_ID } from '@/data/plugins'
import type { MarketView, McpServerInfo } from '@/domain/entities'
import { FRAME_EFFECT_KEY, readFrameEffect } from '@/dock/browser/frame-effect'
import { t } from '@/i18n/i18n-store'
import { formOf } from '../agents/agent-form'
import PluginsPage from './PluginsPage'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const L = (key: string, vars?: Record<string, string | number>) => t(`desktop.plugins.${key}`, vars)

let root: Root
let host: HTMLElement
let data: AppData

/** What the user sees: levels kept mounted under another one are inside a `hidden` element. */
const visible = <T extends HTMLElement>(selector: string) => [...host.querySelectorAll<T>(selector)].filter((el) => !el.closest('.hidden'))
const nameOf = (el: HTMLElement) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()
const button = (name: string) => {
  // The exact name first: "Save" must not find "Save settings".
  const all = visible<HTMLButtonElement>('button')
  const found = all.find((b) => nameOf(b) === name) ?? all.find((b) => nameOf(b).startsWith(name))
  if (!found) throw new Error(`no button "${name}" among: ${visible('button').map(nameOf).join(' | ')}`)
  return found
}
const click = (name: string) => act(async () => button(name).click())
const headings = () => visible('h1, h2').map((h) => h.textContent)

/** Types in a field the way React notices. */
async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function open() {
  await act(async () =>
    root.render(
      <DataProvider value={data}>
        <PluginsPage />
      </DataProvider>,
    ),
  )
}

beforeEach(() => {
  data = createAppData()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('gallery', () => {
  /** A followed marketplace with `count` installable plugins, half of them in the category "design". */
  const bigMarket = (count: number): MarketView => ({
    id: 'big',
    repo: 'acme/big',
    builtin: false,
    catalog: {
      id: 'big', repo: 'acme/big', commit: 'c', fetchedAt: Math.floor(Date.now() / 1000), name: 'big', description: '', owner: 'Acme', renames: {},
      plugins: Array.from({ length: count }, (_, i) => ({ name: `tool-${i}`, description: `Tool ${i}`, category: i % 2 ? 'design' : 'data', tags: [], source: { kind: 'github' as const, repo: 'acme/big', commit: 'c', path: `p/${i}` } })),
    },
  })

  /** Scenario: a big catalog takes six boxes of the gallery; "Show all" opens a page with that section only, and back returns. */
  it('shows a few boxes per section and all of them on the section page', async () => {
    data.plugins.marketplaceList = async () => [bigMarket(40)]
    await open()
    expect(headings()).toEqual([L('title'), L('sectionInstalled'), L('sectionVerified'), L('sectionMarket')])
    const tools = () => visible('.pl-box').filter((b) => b.textContent?.includes('Tool '))
    expect(tools()).toHaveLength(6)
    // Every box to discover has its logo in the background, verified or not.
    expect(visible('.pl-box').every((b) => b.querySelector('.pl-ghost'))).toBe(true)

    await click(L('showAllNamed', { name: L('sectionMarket'), count: 40 }))
    expect(headings()).toEqual([L('sectionMarket')])
    expect(tools()).toHaveLength(24)
    await click('design')
    expect(tools()).toHaveLength(20)

    // A detail page opened from here comes back here, with the filter as it was.
    await click('tool-1')
    expect(tools()).toHaveLength(0)
    await click(L('galleryCrumb'))
    expect(tools()).toHaveLength(20)
    await click(L('galleryCrumb'))
    expect(headings()).toContain(L('sectionInstalled'))
  })

  /** Scenario: refresh and sources are labelled buttons of the header; refreshing says how it went. New skills start in "My skills". */
  it('has clear actions at the top', async () => {
    await open()
    const header = visible('header')[0]
    const names = [...header.querySelectorAll('button')].map(nameOf)
    expect(names).toEqual([L('refresh'), L('marketSources'), L('addPlugin')])
    expect(visible('button').map(nameOf)).not.toContain(L('newSkill'))
    await click(L('refresh'))
    expect(visible('[role=status]').map((e) => e.textContent)).toContain(L('refreshed'))
    data.plugins.marketplaceRefresh = async () => Promise.reject(new Error('offline'))
    await click(L('refresh'))
    expect(visible('[role=alert]').map((e) => e.textContent)).toContain(L('refreshFailed'))
    await click(L('personalName'))
    button(L('newSkill'))
  })

  /** Scenario: a search with no match says so; one that matches leaves only the sections with a result. */
  it('searches every section', async () => {
    await open()
    const field = () => visible<HTMLInputElement>('input[type=search]')[0]
    await type(field(), 'clickup')
    expect(headings()).toEqual([L('title'), L('sectionVerified')])
    await type(field(), 'zzz')
    expect(host.textContent).toContain(L('searchEmpty', { q: 'zzz' }))
  })
})

describe('my skills', () => {
  /** Scenario: pressing an agent under a skill gives it that skill only; pressing again takes it away. */
  it('gives one skill to one agent', async () => {
    const skill = { description: 'd', body: 'x' }
    await data.plugins.createSkill({ ...skill, name: 'one' })
    await data.plugins.createSkill({ ...skill, name: 'two' })
    const anna = await data.profiles.create({ name: 'Anna', description: '', instructions: '' })
    await open()
    await click(L('personalName'))
    const agentOf = (name: string) => [...visible(`[aria-label="${L('skillAgents', { name })}"]`)[0].querySelectorAll('button')].find((b) => b.textContent === 'Anna')!
    await act(async () => agentOf('one').click())
    expect(agentOf('one').getAttribute('aria-pressed')).toBe('true')
    expect(agentOf('two').getAttribute('aria-pressed')).toBe('false')
    expect((await data.profiles.get(anna.slug)).plugins?.personal).toEqual({ enabled: true, disabledSkills: ['two'] })
    await act(async () => agentOf('one').click())
    expect(agentOf('one').getAttribute('aria-pressed')).toBe('false')
  })
})

describe('launch command', () => {
  /** Scenario: the command of a catalog plugin is edited, marked as changed, then brought back; a mistake keeps the draft. */
  it('edits the command and resets it to the original', async () => {
    const staged = await data.plugins.marketInspect('claude-plugins-official', 'sentry')
    await data.plugins.importInstall(staged.stagingId, [])
    const target = async () => (await data.plugins.list()).find((p) => p.id === 'sentry')!.mcpServers[0]
    const original = (await target()).target
    await open()
    await click('sentry')
    expect(button(L('launch.reset')).disabled).toBe(true)

    await click(L('launch.editCommand'))
    await type(visible<HTMLTextAreaElement>('textarea')[0], 'npx -y @sentry/mcp-server@1.2.3\n  --region "eu west"')
    await click(t('myProfilesPage.save'))
    expect(await target()).toMatchObject({ target: 'npx -y @sentry/mcp-server@1.2.3 --region "eu west"', original })
    expect(host.textContent).toContain(L('launch.customised'))

    await click(L('launch.reset'))
    expect((await target()).target).toBe(original)
    expect((await target()).original).toBeUndefined()
    expect(button(L('launch.reset')).disabled).toBe(true)
  })

  /** Scenario: an address that is not http(s) is refused with an explanation and the draft stays open. */
  it('keeps the draft when the address is refused', async () => {
    const staged = await data.plugins.marketInspect('claude-plugins-official', 'linear')
    await data.plugins.importInstall(staged.stagingId, [])
    await open()
    await click('linear')
    await click(L('launch.editUrl'))
    await type(visible<HTMLTextAreaElement>('textarea')[0], 'ftp://x')
    await click(t('myProfilesPage.save'))
    expect(visible('[role=alert]').map((e) => e.textContent)).toContain(L('launch.errorInvalid'))
    expect(visible<HTMLTextAreaElement>('textarea')[0].value).toBe('ftp://x')
  })
})

describe('plugin page', () => {
  /** Installs a plugin of a demo catalog for no agent and opens its page. */
  async function openInstalled(market: string, id: string, shown = id) {
    const staged = await data.plugins.marketInspect(market, id)
    await data.plugins.importInstall(staged.stagingId, [])
    await open()
    await click(shown)
  }

  /**
   * Scenario: a plugin of AION's catalog whose files only carry its id is called as in the catalog and marked as
   * verified; with no agent the page says it does nothing yet, and one press on an agent turns it on.
   */
  it('shows the catalog name and turns the plugin on for an agent', async () => {
    const list = data.plugins.list
    data.plugins.list = async () => (await list()).map((p) => (p.id === 'clickup' ? { ...p, name: 'clickup' } : p))
    await openInstalled('aion-plugins', 'clickup', 'ClickUp')
    expect(headings()[0]).toBe('ClickUp')
    expect(visible('.pl-hero')[0].textContent).toContain(L('verifiedBadge'))
    expect(host.textContent).toContain(L('agentsNone'))
    const agent = () => visible<HTMLButtonElement>(`[aria-label="${L('agentsTitle')}"] button`)[0]
    await act(async () => agent().click())
    expect(agent().getAttribute('aria-pressed')).toBe('true')
    expect(host.textContent).not.toContain(L('agentsNone'))
    expect((await data.profiles.list())[0].plugins?.clickup?.enabled).toBe(true)
  })

  /** Scenario: a server that needs a key cannot start without it, so the settings come before the servers. */
  it('puts required settings before the servers', async () => {
    await openInstalled('claude-plugins-official', 'sentry')
    const titles = headings().map((h) => h?.replace(/\d+$/, ''))
    expect(titles.indexOf(L('configTitle'))).toBeGreaterThan(0)
    expect(titles.indexOf(L('configTitle'))).toBeLessThan(titles.indexOf(L('mcpServers')))
  })

  /** Scenario: the page of a catalog entry has its install button in the top panel, and its skills open from there. */
  it('offers the install in the panel of a catalog entry', async () => {
    await open()
    await click('stripe')
    const install = [...visible('.pl-hero')[0].querySelectorAll('button')].map(nameOf)
    expect(install).toEqual([L('marketInstall')])
    await click('Handling webhooks')
    expect(headings()[0]).toBe('Handling webhooks')
  })
})

describe('many agents', () => {
  /**
   * Scenario: 12 agents, the last created is the only one that uses a plugin, then all of them do. The page shows 8
   * with the one in use first, folds the rest behind a button that counts them, keeps a toggle in its place when it
   * is pressed, and the gallery row shows 3 symbols and "+9".
   */
  it('folds the toggles and counts the agents left out', async () => {
    const [first] = await data.profiles.list()
    while ((await data.profiles.list()).length < 12) {
      await data.profiles.create({ ...formOf(first), name: `Agent ${(await data.profiles.list()).length}` })
    }
    const all = await data.profiles.list()
    const last = all[all.length - 1]
    const staged = await data.plugins.marketInspect('aion-plugins', 'clickup')
    await data.plugins.importInstall(staged.stagingId, [])
    // The in-memory port does not assign an installed plugin to agents, unlike the shell: done here.
    await data.profiles.update(last.slug, { ...formOf(last), plugins: { ...last.plugins, clickup: { enabled: true, disabledSkills: [], disabledServers: [] } } })
    await open()
    await click('ClickUp')
    const toggles = () => visible<HTMLButtonElement>(`[aria-label="${L('agentsTitle')}"] button[aria-pressed]`)
    expect(toggles()).toHaveLength(8)
    expect(toggles()[0].textContent).toBe(last.name)

    await act(async () => toggles()[0].click())
    expect(toggles()[0].textContent).toBe(last.name)
    expect(toggles()[0].getAttribute('aria-pressed')).toBe('false')

    await click(L('agentsMore', { count: 4 }))
    expect(toggles()).toHaveLength(12)
    for (let i = 0; i < 12; i++) await act(async () => toggles()[i].click())
    await click(L('agentsLess'))
    expect(button(L('agentsMoreOn', { count: 4, on: 4 }))).toBeTruthy()

    await click(L('galleryCrumb'))
    const row = visible('.pl-row').find((r) => r.textContent?.includes('ClickUp'))
    expect(row?.querySelectorAll('.pl-marks svg')).toHaveLength(3)
    expect(row?.querySelector('.pl-marks .more')?.textContent).toBe('+9')
  })
})

describe('browser animation', () => {
  afterEach(() => localStorage.removeItem(FRAME_EFFECT_KEY))

  /** Scenario: the AION plugin, which has the browser, offers the light animation; the choice is saved at once. */
  it('switches to the light version on the AION page', async () => {
    const list = data.plugins.list
    const browser: McpServerInfo = { name: 'browser', transport: 'stdio', target: 'aion browser' }
    data.plugins.list = async () => (await list()).map((p) => (p.id === BUILTIN_PLUGIN_ID ? { ...p, mcpServers: [browser] } : p))
    await open()
    await act(async () => visible('.pl-row').find((r) => r.textContent?.startsWith('AION'))!.click())
    const radio = (value: string) => visible<HTMLInputElement>(`input[name="browser-effect"][value="${value}"]`)[0]
    expect(radio('full').checked).toBe(true)
    await act(async () => radio('light').click())
    expect(radio('light').checked).toBe(true)
    expect(readFrameEffect()).toBe('light')
    expect(localStorage.getItem(FRAME_EFFECT_KEY)).toBe('light')
  })

  /** Scenario: the stored value is not one the app knows (edited, or from another version): the default is used. */
  it('ignores an unknown stored value', () => {
    localStorage.setItem(FRAME_EFFECT_KEY, 'turbo')
    expect(readFrameEffect()).toBe('full')
  })
})
