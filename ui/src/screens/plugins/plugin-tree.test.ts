/**
 * Tests of the pure tree helpers: grouping, search, visible rows, keyboard model and selection repair.
 * Each test states the scenario it covers.
 */
import { describe, expect, it } from 'vitest'
import type { PluginInfo } from '@/domain/entities'
import { bodyWithoutTitle, buildTree, keyOutcome, reconcileSelection, rowKey, skillMatches, visibleRows } from './plugin-tree'

/** Build a plugin with skills named after the given names (title = Capitalized name). */
function plugin(id: string, origin: PluginInfo['origin'], skills: string[], name = id): PluginInfo {
  return {
    id,
    name,
    version: '',
    description: '',
    origin,
    kind: origin === 'personal' ? 'skills' : 'plugin',
    skills: skills.map((s) => ({ name: s, title: s.toUpperCase(), description: `does ${s}` })),
    mcpServers: [], configFields: [],
    unsupported: [],
    hasScripts: false,
  }
}

const list = [plugin('aion', 'builtin', ['charts', 'files'], 'AION'), plugin('personal', 'personal', []), plugin('acme', 'import', ['tax', 'bank'], 'Acme')]

describe('buildTree', () => {
  /** Scenario: no query keeps the three sections in order, even the empty personal one. */
  it('groups by origin and keeps the empty personal section', () => {
    const groups = buildTree(list, '')
    expect(groups.map((g) => g.key)).toEqual(['builtin', 'personal', 'import'])
    expect(groups[1].nodes[0].skills).toEqual([])
  })

  /** Scenario: a query on a skill keeps only that skill and drops the sections with no hit. */
  it('filters skills and hides empty sections while searching', () => {
    const groups = buildTree(list, '  TAX ')
    expect(groups.map((g) => g.key)).toEqual(['import'])
    expect(groups[0].nodes[0].skills.map((s) => s.name)).toEqual(['tax'])
  })

  /** Scenario: a query on the plugin's own name keeps all of its skills. */
  it('keeps every skill when the plugin name matches', () => {
    const groups = buildTree(list, 'acme')
    expect(groups[0].nodes[0].skills).toHaveLength(2)
  })

  /** Scenario: nothing matches, so the tree is empty (the page shows the empty-search message). */
  it('returns no sections when nothing matches', () => {
    expect(buildTree(list, 'zzz')).toEqual([])
  })

  /** Scenario: the description is searched too, case-insensitively. */
  it('matches on description', () => {
    expect(skillMatches({ name: 'a', title: 'A', description: 'Draw a Chart' }, 'chart')).toBe(true)
  })
})

describe('visibleRows', () => {
  const groups = buildTree(list, '')

  /** Scenario: collapsed plugins list only themselves. */
  it('lists only plugins when collapsed', () => {
    expect(visibleRows(groups, new Set(), false).map((r) => r.key)).toEqual(['p:aion', 'p:personal', 'p:acme'])
  })

  /** Scenario: an expanded plugin lists its skills at level 2. */
  it('lists the skills of expanded plugins', () => {
    const rows = visibleRows(groups, new Set(['aion']), false)
    expect(rows.map((r) => [r.key, r.level])).toContainEqual(['s:aion/charts', 2])
  })

  /** Scenario: while searching every plugin is open. */
  it('opens everything while searching', () => {
    const rows = visibleRows(buildTree(list, 'tax'), new Set(), true)
    expect(rows.map((r) => r.key)).toEqual(['p:acme', 's:acme/tax'])
  })
})

describe('keyOutcome', () => {
  const groups = buildTree(list, '')
  const open = new Set(['aion'])
  const rows = visibleRows(groups, open, false)

  /** Scenario: arrows move by one row and stop at the ends. */
  it('moves with Up and Down', () => {
    expect(keyOutcome(rows, 'p:aion', 'ArrowDown', open)).toEqual({ focus: 's:aion/charts' })
    expect(keyOutcome(rows, 'p:aion', 'ArrowUp', open)).toEqual({})
    expect(keyOutcome(rows, rows[rows.length - 1].key, 'ArrowDown', open)).toEqual({})
  })

  /** Scenario: Home and End jump to the first and last row. */
  it('jumps with Home and End', () => {
    expect(keyOutcome(rows, 's:aion/charts', 'Home', open)).toEqual({ focus: 'p:aion' })
    expect(keyOutcome(rows, 'p:aion', 'End', open)).toEqual({ focus: 'p:acme' })
  })

  /** Scenario: Right opens a closed plugin, then enters it; Left closes, or returns to the parent. */
  it('opens, enters and closes plugins with Right and Left', () => {
    expect(keyOutcome(rows, 'p:acme', 'ArrowRight', open)).toEqual({ toggle: { pluginId: 'acme', open: true } })
    expect(keyOutcome(rows, 'p:aion', 'ArrowRight', open)).toEqual({ focus: 's:aion/charts' })
    expect(keyOutcome(rows, 's:aion/files', 'ArrowLeft', open)).toEqual({ focus: 'p:aion' })
    expect(keyOutcome(rows, 'p:aion', 'ArrowLeft', open)).toEqual({ toggle: { pluginId: 'aion', open: false } })
  })

  /** Scenario: other keys, or an unknown row, are not handled. */
  it('ignores other keys', () => {
    expect(keyOutcome(rows, 'p:aion', 'a', open)).toBeNull()
    expect(keyOutcome(rows, 'p:nope', 'ArrowDown', open)).toBeNull()
  })
})

describe('reconcileSelection', () => {
  /** Scenario: a deleted skill falls back to its plugin; a removed plugin to the first one. */
  it('repairs a selection that no longer exists', () => {
    expect(reconcileSelection(list, { pluginId: 'acme', skill: 'gone' })).toEqual({ pluginId: 'acme' })
    expect(reconcileSelection(list, { pluginId: 'gone' })).toEqual({ pluginId: 'aion' })
    expect(reconcileSelection(list, { pluginId: 'acme', skill: 'tax' })).toEqual({ pluginId: 'acme', skill: 'tax' })
    expect(reconcileSelection([], null)).toBeNull()
  })

  /** Scenario: row keys tell plugins from skills. */
  it('builds distinct row keys', () => {
    expect(rowKey('a')).not.toBe(rowKey('a', 'b'))
  })
})

describe('bodyWithoutTitle', () => {
  /** Scenario: a leading h1 is dropped, a later one or a body without it is left alone. */
  it('removes only a leading title', () => {
    expect(bodyWithoutTitle('# Charts\n\nText\n# Later')).toBe('Text\n# Later')
    expect(bodyWithoutTitle('Intro\n# Later')).toBe('Intro\n# Later')
    expect(bodyWithoutTitle('# Only')).toBe('# Only')
  })
})
