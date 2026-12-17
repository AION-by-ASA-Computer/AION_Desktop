/**
 * The tree of the Plugins page: sections "Included in AION", "Written by you", "Imported", each plugin
 * expandable to its skills.
 *
 * Role: left pane of the explorer layout. Implements the WAI-ARIA tree pattern: one tab stop (roving
 * tabindex on the selected row), Up/Down/Home/End/Left/Right through `plugin-tree.keyOutcome`, correct
 * `role`/`aria-level`/`aria-expanded`/`aria-selected`. Selection and expansion are owned by the page;
 * this component only draws and routes input. A damaged plugin shows a warning icon instead of a count.
 * Used by: `PluginsPage.tsx`.
 */
import { ChevronRight, FileText, Package, Server, TriangleAlert } from 'lucide-react'
import { useId, useRef, type KeyboardEvent } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { PERSONAL_PLUGIN_ID } from '@/data/plugins'
import { keyOutcome, rowKey, visibleRows, type Selection, type TreeGroup, type TreeGroupKey } from './plugin-tree'

/** i18n key of each section caption. */
const GROUP_LABEL: Record<TreeGroupKey, string> = {
  builtin: 'desktop.plugins.groupBuiltin',
  personal: 'desktop.plugins.groupPersonal',
  import: 'desktop.plugins.groupImported',
}

/** Classes shared by every row; the selected one gets the AION tint. */
const ROW =
  'focus-ring group flex h-[30px] w-full cursor-pointer items-center gap-[7px] rounded-lg pr-2.5 text-left text-[13px] transition-colors hover:bg-foreground/5'

export function PluginTree({
  groups,
  selection,
  expanded,
  searching,
  onSelect,
  onToggle,
}: {
  groups: TreeGroup[]
  selection: Selection | null
  expanded: ReadonlySet<string>
  /** A search is active: every plugin is open and shows only its matching skills. */
  searching: boolean
  /** A row was chosen (click or Enter). */
  onSelect: (sel: Selection) => void
  /** Open or close a plugin without selecting it. */
  onToggle: (pluginId: string, open: boolean) => void
}) {
  const t = useT()
  const uid = useId()
  const refs = useRef(new Map<string, HTMLButtonElement>())
  const rows = visibleRows(groups, expanded, searching)
  const selectedKey = selection ? rowKey(selection.pluginId, selection.skill) : null
  // Roving tabindex: the selected row is the tab stop, or the first row when it is not visible.
  const tabStop = rows.some((r) => r.key === selectedKey) ? selectedKey : (rows[0]?.key ?? null)

  /** Arrow-key navigation (pattern in `keyOutcome`); keys it does not know are left to the browser. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const current = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row
    if (!current) return
    const out = keyOutcome(rows, current, e.key, expanded)
    if (!out) return
    e.preventDefault()
    if (out.toggle) onToggle(out.toggle.pluginId, out.toggle.open)
    if (out.focus) refs.current.get(out.focus)?.focus()
  }

  const setRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) refs.current.set(key, el)
    else refs.current.delete(key)
  }

  return (
    <div role="tree" aria-label={t('desktop.plugins.title')} onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
      {groups.map((group) => (
        <div key={group.key} role="group" aria-labelledby={`${uid}-${group.key}`}>
          <div id={`${uid}-${group.key}`} className="px-2.5 pb-[5px] pt-3.5 text-xs text-muted-foreground">
            {t(GROUP_LABEL[group.key])}
          </div>
          {group.nodes.map(({ plugin, skills }) => {
            const open = searching || expanded.has(plugin.id)
            const key = rowKey(plugin.id)
            const isSel = selectedKey === key
            // A plugin that only declares MCP servers (no skills) is an MCP: it gets the server icon and
            // counts its servers, otherwise its count would always read 0.
            const mcpOnly = plugin.skills.length === 0 && plugin.mcpServers.length > 0
            const Icon = mcpOnly ? Server : Package
            const count = mcpOnly ? plugin.mcpServers.length : plugin.skills.length
            const label = plugin.id === PERSONAL_PLUGIN_ID ? t('desktop.plugins.personalName') : plugin.name
            return (
              <div key={plugin.id}>
                <button
                  type="button"
                  ref={setRef(key)}
                  role="treeitem"
                  data-row={key}
                  aria-level={1}
                  aria-selected={isSel}
                  aria-expanded={plugin.skills.length > 0 ? open : undefined}
                  tabIndex={tabStop === key ? 0 : -1}
                  onClick={() => onSelect({ pluginId: plugin.id })}
                  className={cn(ROW, 'pl-1.5 font-semibold', isSel && 'bg-primary/10 font-medium')}
                >
                  {/* The chevron is a mouse affordance; keyboard users open with Right. */}
                  <span
                    aria-hidden
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!searching) onToggle(plugin.id, !open)
                    }}
                    className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground', plugin.skills.length === 0 && 'invisible')}
                  >
                    <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />
                  </span>
                  {plugin.error ? (
                    <TriangleAlert className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-label={t('desktop.plugins.damaged')} />
                  ) : (
                    <Icon className={cn('h-4 w-4 shrink-0', isSel ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {plugin.error ? null : <span className="text-xs font-normal tabular-nums text-muted-foreground">{count}</span>}
                </button>
                {open
                  ? skills.map((skill) => {
                      const skillKey = rowKey(plugin.id, skill.name)
                      const skillSel = selectedKey === skillKey
                      return (
                        <button
                          key={skill.name}
                          type="button"
                          ref={setRef(skillKey)}
                          role="treeitem"
                          data-row={skillKey}
                          aria-level={2}
                          aria-selected={skillSel}
                          tabIndex={tabStop === skillKey ? 0 : -1}
                          onClick={() => onSelect({ pluginId: plugin.id, skill: skill.name })}
                          className={cn(ROW, 'pl-[30px]', skillSel && 'bg-primary/10 font-medium')}
                        >
                          <FileText className={cn('h-4 w-4 shrink-0', skillSel ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{skill.title}</span>
                        </button>
                      )
                    })
                  : null}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}
