/** Tests of the branch tree used to nest forked chats under their parent in the sidebar. */
import { describe, expect, it } from 'vitest'
import type { ConversationSummary } from '@/domain/entities'
import { buildBranchTree } from './branch-tree'

const conv = (id: string, forked_from_id?: string, created_at = '2026-01-01'): ConversationSummary => ({
  id,
  profile_slug: 'aion_std',
  forked_from_id,
  created_at,
})

describe('buildBranchTree', () => {
  /** Scenario: a fork whose parent is listed is drawn under it, oldest fork first. */
  it('nests branches under their parent, ordered by creation', () => {
    const items = [conv('root'), conv('b2', 'root', '2026-02-02'), conv('b1', 'root', '2026-02-01')]
    const tree = buildBranchTree(items)
    expect(tree.branchesOf('root').map((c) => c.id)).toEqual(['b1', 'b2'])
    expect(tree.isNested(items[1])).toBe(true)
    expect(tree.isNested(items[0])).toBe(false)
  })

  /** Scenario: a search hides the parent; the orphan branch must stay visible as a top-level row. */
  it('keeps a branch top-level when its parent is not in the list', () => {
    const orphan = conv('b', 'gone')
    expect(buildBranchTree([orphan]).isNested(orphan)).toBe(false)
  })

  /** Scenario: the open chat is a grandchild; the root row must know it holds it (auto-open). */
  it('finds a target at any depth and survives malformed cycles', () => {
    const tree = buildBranchTree([conv('a'), conv('b', 'a'), conv('c', 'b')])
    expect(tree.holds('a', ['c'])).toBe(true)
    expect(tree.holds('a', ['zzz', null])).toBe(false)
    expect(tree.holds('a', [])).toBe(false)
    // A chat that claims to be its own fork is ignored instead of looping.
    expect(buildBranchTree([conv('x', 'x')]).isNested(conv('x', 'x'))).toBe(false)
  })
})
