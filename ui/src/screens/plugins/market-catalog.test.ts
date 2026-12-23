/**
 * Tests of the "Discover" catalog helpers (`market-catalog.ts`) and of the marketplace part of the in-memory
 * `plugins` port: what the catalog lists, finds and filters, and that installing an entry goes through the usual
 * staged import and keeps the entry's source.
 */
import { describe, expect, it } from 'vitest'

import { createMemoryPlugins } from '@/data/adapters/store/plugins'
import type { MarketPlugin, MarketView } from '@/domain/entities'
import { AION_MARKETPLACE_ID, categoriesOf, DEFAULT_MARKETPLACE_ID, flattenMarkets, installedOf, isInstallable, marketLabel, needsRefresh, searchEntries, splitVerified, STALE_AFTER_SECONDS } from './market-catalog'

const entry = (name: string, extra: Partial<MarketPlugin> = {}): MarketPlugin => ({
  name,
  description: `${name} plugin`,
  tags: [],
  source: { kind: 'github', repo: 'acme/market', commit: 'a'.repeat(40), path: `plugins/${name}` },
  ...extra,
})

const view = (id: string, plugins: MarketPlugin[], fetchedAt = 1000): MarketView => ({
  id,
  repo: `acme/${id}`,
  catalog: { id, repo: `acme/${id}`, commit: 'a'.repeat(40), fetchedAt, name: id, description: '', plugins, renames: {} },
  builtin: false,
})

describe('market catalog helpers', () => {
  // Entries of several marketplaces are listed together, with keys that keep same-named entries apart.
  it('flattens marketplaces with distinct keys', () => {
    const all = flattenMarkets([view('one', [entry('x')]), view('two', [entry('x')]), { id: 'empty', repo: 'a/b', builtin: false }])
    expect(all.map((e) => e.key)).toEqual(['one/x', 'two/x'])
  })

  // The search looks at every text field the tile shows, ignoring case.
  it('searches names, descriptions, categories, authors and tags', () => {
    const all = flattenMarkets([
      view('m', [entry('linear', { category: 'productivity' }), entry('stripe', { author: 'Stripe', tags: ['payments'] }), entry('notion')]),
    ])
    expect(searchEntries(all, 'PRODUCTIVITY').map((e) => e.plugin.name)).toEqual(['linear'])
    expect(searchEntries(all, 'payments').map((e) => e.plugin.name)).toEqual(['stripe'])
    expect(searchEntries(all, 'notion plugin').map((e) => e.plugin.name)).toEqual(['notion'])
    expect(searchEntries(all, '  ')).toHaveLength(3)
  })

  // Chips list the most populated categories first; entries without one add nothing.
  it('orders categories by size', () => {
    const all = flattenMarkets([view('m', [entry('a', { category: 'dev' }), entry('b', { category: 'design' }), entry('c', { category: 'dev' }), entry('d')])])
    expect(categoriesOf(all)).toEqual(['dev', 'design'])
  })

  // GitHub sources, and local folders in development, are installable; the others are shown with their reason.
  it('tells installable entries apart', () => {
    expect(isInstallable(entry('a'))).toBe(true)
    expect(isInstallable(entry('l', { source: { kind: 'local', path: 'C:\\\\catalog\\\\plugins\\\\l' } }))).toBe(true)
    expect(isInstallable(entry('b', { source: { kind: 'unsupported', reason: 'command' } }))).toBe(false)
  })

  // A missing or day-old catalog is read again; a fresh one is not.
  it('detects stale catalogs', () => {
    expect(needsRefresh([view('m', [], 1000)], 1000 + STALE_AFTER_SECONDS - 1)).toBe(false)
    expect(needsRefresh([view('m', [], 1000)], 1000 + STALE_AFTER_SECONDS + 1)).toBe(true)
    expect(needsRefresh([{ id: 'm', repo: 'a/b', builtin: false }], 0)).toBe(true)
  })
})

describe('AION catalog', () => {
  // AION's catalog leaves the marketplace list, and its card counts as installed only for a plugin that came from it:
  // one with the same name from another source must not get the verified mark.
  it('is separate and vouches only for its own plugins', async () => {
    const port = createMemoryPlugins()
    const { verified, others } = splitVerified(await port.marketplaceList())
    expect(others.map((m) => m.id)).toEqual([DEFAULT_MARKETPLACE_ID])
    const [clickup] = flattenMarkets([verified!])
    const preview = await port.marketInspect(AION_MARKETPLACE_ID, 'clickup')
    await port.importInstall(preview.stagingId, [])
    const installed = await port.list()
    expect(installedOf(clickup, installed)?.id).toBe('clickup')
    expect(installedOf(clickup, installed.map((p) => ({ ...p, source: undefined })))).toBeUndefined()
  })
})

describe('in-memory marketplace', () => {
  // Installing a catalog entry stages it like any import; once installed it keeps its marketplace source.
  it('installs an entry through the staged import', async () => {
    const port = createMemoryPlugins()
    const [official] = await port.marketplaceList()
    const preview = await port.marketInspect(official.id, 'linear')
    expect(preview.plugin.id).toBe('linear')
    await port.importInstall(preview.stagingId, [])
    const installed = (await port.list()).find((p) => p.id === 'linear')
    expect(installed?.source?.marketplace).toBe(official.id)
  })

  // An entry whose source is not on GitHub is refused with its own code.
  it('refuses unsupported entries', async () => {
    const port = createMemoryPlugins()
    await expect(port.marketInspect('claude-plugins-official', 'xcode-tools')).rejects.toMatchObject({ code: 'source_unsupported' })
  })

  // The default marketplace is shown with a neutral label instead of its repository name; added ones keep theirs.
  it('labels the default marketplace neutrally', () => {
    const t = (key: string) => `t:${key}`
    expect(marketLabel(DEFAULT_MARKETPLACE_ID, 'claude-plugins-official', t)).toBe('t:desktop.plugins.marketDefaultName')
    expect(marketLabel('acme-market', 'Acme tools', t)).toBe('Acme tools')
    expect(marketLabel('acme-market', undefined, t)).toBe('acme-market')
  })
})
