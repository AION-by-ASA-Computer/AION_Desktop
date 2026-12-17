/**
 * Pure helpers behind the tree of the Plugins page (no React, no I/O).
 *
 * Role: turn the plugin list into the grouped, searchable, keyboard-navigable tree of the "explorer"
 * layout (tree on the left, reader on the right). Keeping the rules here makes them testable without
 * a DOM: grouping by origin, the search filter, which rows are visible, and how arrow keys move.
 * Used by: `PluginTree.tsx` (rendering and focus) and `PluginsPage.tsx` (selection).
 */
import type { PluginInfo, SkillSummary } from '@/domain/entities'

/** Section of the tree a plugin is listed under. */
export type TreeGroupKey = 'builtin' | 'personal' | 'import'

/** What is open in the reader: a plugin, or one of its skills. */
export interface Selection {
  pluginId: string
  /** Skill name; absent when the plugin itself is selected. */
  skill?: string
}

/** One plugin of the tree with the skills that survive the current search. */
export interface TreeNode {
  plugin: PluginInfo
  skills: SkillSummary[]
}

/** One section of the tree ("Included in AION", "Written by you", "Imported"). */
export interface TreeGroup {
  key: TreeGroupKey
  nodes: TreeNode[]
}

/** One focusable row, in display order. */
export interface TreeRow {
  /** Stable key, also used for roving focus. */
  key: string
  pluginId: string
  skill?: string
  /** ARIA tree level: 1 for plugins, 2 for skills. */
  level: 1 | 2
}

/** Order of the sections in the tree. */
const GROUP_ORDER: TreeGroupKey[] = ['builtin', 'personal', 'import']

/** Key of the row of a plugin or skill. */
export function rowKey(pluginId: string, skill?: string): string {
  return skill === undefined ? `p:${pluginId}` : `s:${pluginId}/${skill}`
}

/** Section of a plugin: its origin. */
export function groupOf(plugin: PluginInfo): TreeGroupKey {
  return plugin.origin
}

/** Lower-cased, trimmed query; empty means "no search". */
export function normalizeQuery(q: string): string {
  return q.trim().toLocaleLowerCase()
}

/** True when `q` (already normalized) occurs in the skill's title, name or description. */
export function skillMatches(skill: SkillSummary, q: string): boolean {
  return [skill.title, skill.name, skill.description].some((s) => s.toLocaleLowerCase().includes(q))
}

/**
 * Build the tree for a search `query`.
 *
 * Without a query every plugin is listed with all its skills, and the section of the user's own
 * skills is kept even when empty (the reader then explains how to add one). With a query a plugin
 * stays when its name matches (and then shows every skill) or when some of its skills match (and
 * then shows only those); empty sections disappear.
 */
export function buildTree(plugins: PluginInfo[], query: string): TreeGroup[] {
  const q = normalizeQuery(query)
  const groups = new Map<TreeGroupKey, TreeNode[]>(GROUP_ORDER.map((k) => [k, []]))
  for (const plugin of plugins) {
    const nodes = groups.get(groupOf(plugin))
    if (!nodes) continue
    if (!q) {
      nodes.push({ plugin, skills: plugin.skills })
      continue
    }
    const hits = plugin.skills.filter((s) => skillMatches(s, q))
    if (plugin.name.toLocaleLowerCase().includes(q)) nodes.push({ plugin, skills: plugin.skills })
    else if (hits.length > 0) nodes.push({ plugin, skills: hits })
  }
  return GROUP_ORDER.map((key) => ({ key, nodes: groups.get(key) ?? [] })).filter((g) => g.nodes.length > 0 || (!q && g.key === 'personal'))
}

/**
 * Rows in display order. A plugin's skills are listed when it is expanded, or always while
 * searching (so a hit is never hidden behind a closed plugin).
 */
export function visibleRows(groups: TreeGroup[], expanded: ReadonlySet<string>, searching: boolean): TreeRow[] {
  const rows: TreeRow[] = []
  for (const group of groups) {
    for (const { plugin, skills } of group.nodes) {
      rows.push({ key: rowKey(plugin.id), pluginId: plugin.id, level: 1 })
      if (searching || expanded.has(plugin.id)) {
        for (const s of skills) rows.push({ key: rowKey(plugin.id, s.name), pluginId: plugin.id, skill: s.name, level: 2 })
      }
    }
  }
  return rows
}

/** Result of a key press in the tree: move focus, and/or open or close a plugin. */
export interface KeyOutcome {
  /** Row to focus. */
  focus?: string
  /** Plugin to expand (`open: true`) or collapse. */
  toggle?: { pluginId: string; open: boolean }
}

/**
 * Keyboard model of the tree (the WAI-ARIA tree pattern): Up/Down move, Home/End jump, Right opens
 * a plugin or enters it, Left closes it or goes back to the plugin from one of its skills.
 * Returns null for a key the tree does not handle, so the caller leaves it alone.
 */
export function keyOutcome(rows: TreeRow[], current: string, key: string, expanded: ReadonlySet<string>): KeyOutcome | null {
  const i = rows.findIndex((r) => r.key === current)
  if (i < 0) return null
  const row = rows[i]
  switch (key) {
    case 'ArrowDown':
      return i + 1 < rows.length ? { focus: rows[i + 1].key } : {}
    case 'ArrowUp':
      return i > 0 ? { focus: rows[i - 1].key } : {}
    case 'Home':
      return { focus: rows[0].key }
    case 'End':
      return { focus: rows[rows.length - 1].key }
    case 'ArrowRight': {
      if (row.level !== 1) return {}
      if (!expanded.has(row.pluginId)) return { toggle: { pluginId: row.pluginId, open: true } }
      const next = rows[i + 1]
      return next && next.level === 2 ? { focus: next.key } : {}
    }
    case 'ArrowLeft': {
      if (row.level === 2) return { focus: rowKey(row.pluginId) }
      return expanded.has(row.pluginId) ? { toggle: { pluginId: row.pluginId, open: false } } : {}
    }
    default:
      return null
  }
}

/** The plugin of a selection, or undefined when it no longer exists (e.g. just uninstalled). */
export function selectedPlugin(plugins: PluginInfo[], sel: Selection | null): PluginInfo | undefined {
  return sel ? plugins.find((p) => p.id === sel.pluginId) : undefined
}

/** Default selection on first load: the first plugin of the list (the built-in one). */
export function defaultSelection(plugins: PluginInfo[]): Selection | null {
  return plugins.length > 0 ? { pluginId: plugins[0].id } : null
}

/**
 * Keep a selection valid after the list changed: a removed skill falls back to its plugin, a
 * removed plugin to the default one.
 */
export function reconcileSelection(plugins: PluginInfo[], sel: Selection | null): Selection | null {
  const plugin = selectedPlugin(plugins, sel)
  if (!sel || !plugin) return defaultSelection(plugins)
  if (sel.skill !== undefined && !plugin.skills.some((s) => s.name === sel.skill)) return { pluginId: plugin.id }
  return sel
}

/**
 * Instructions without their leading `# Title` line: the reader shows the title as its own heading,
 * so repeating it as the first line of the text would print it twice. Only a heading at the very
 * start is removed; the stored text (and the source view) is never altered.
 */
export function bodyWithoutTitle(body: string): string {
  return body.replace(/^\s*# [^\n]*\n+/, '')
}
