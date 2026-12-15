/** Tests of the pure sidebar list model: search, pinned/folder/root partition, nested branches. */
import { describe, expect, it } from 'vitest'
import type { ChatFolder, ConversationSummary } from '@/domain/entities'
import { buildSidebarList } from './list-model'

const conv = (id: string, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  profile_slug: 'aion_std',
  title: id,
  ...extra,
})
const folder = (id: string, name: string): ChatFolder => ({ id, name, position: 0, conversation_count: 0 })

describe('buildSidebarList', () => {
  const all = [
    conv('fav', { metadata: { favorite: true } }),
    conv('inF', {}),
    conv('plain', {}),
    conv('branch', { forked_from_id: 'plain' }),
  ]
  const folderOf = (c: ConversationSummary) => (c.id === 'inF' ? 'f1' : null)

  /** Scenario: no search; every chat lands in exactly one place of the sidebar. */
  it('partitions chats into pinned, folder and root, nesting branches', () => {
    const m = buildSidebarList(all, '', [folder('f1', 'Work')], folderOf)
    expect(m.favorited.map((c) => c.id)).toEqual(['fav'])
    expect(m.normal.map((c) => c.id)).toEqual(['plain'])
    expect(m.byFolder.get('f1')?.map((c) => c.id)).toEqual(['inF'])
    expect(m.tree.branchesOf('plain').map((c) => c.id)).toEqual(['branch'])
  })

  /** Scenario: the user searches; only matching chats stay, and folders without matches vanish. */
  it('filters by title or id and hides folders with no match', () => {
    const m = buildSidebarList(all, 'plain', [folder('f1', 'Work'), folder('f2', 'Plain stuff')], folderOf)
    expect(m.filtered.map((c) => c.id)).toEqual(['plain'])
    // f1 has no matching chat and a non-matching name; f2 matches by name.
    expect(m.visibleFolders.map((f) => f.id)).toEqual(['f2'])
  })
})
