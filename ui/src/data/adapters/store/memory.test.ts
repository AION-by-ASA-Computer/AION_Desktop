/**
 * Tests of the in-memory conversations/folders store (the adapter that Phase 6's SQLite version
 * must match through the same port interfaces).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { FolderError } from '@/data/folders'
import { createMemoryStore, type MemoryStore } from './memory'

let store: MemoryStore
beforeEach(() => {
  let n = 0
  store = createMemoryStore(() => `id${++n}`)
})

describe('conversations', () => {
  /** Scenario: the first user message names the chat; later messages and renames win over it. */
  it('derives the title from the first user message and keeps a manual rename', async () => {
    await store.conversations.upsertMessage('c1', { id: 'm1', role: 'user', content: '  Hello   world ' })
    expect((await store.conversations.get('c1'))?.title).toBe('Hello world')
    await store.conversations.rename('c1', 'Mine')
    await store.conversations.upsertMessage('c1', { id: 'm2', role: 'user', content: 'another' })
    expect((await store.conversations.get('c1'))?.title).toBe('Mine')
  })

  /** Scenario: a chat the user opened but never wrote in must not clutter the sidebar. */
  it('hides empty chats from the list and orders the rest by recency', async () => {
    await store.conversations.setProfile('empty', 'aion_std')
    await store.conversations.upsertMessage('a', { id: 'a1', role: 'user', content: 'a' })
    await new Promise((r) => setTimeout(r, 5))
    await store.conversations.upsertMessage('b', { id: 'b1', role: 'user', content: 'b' })
    expect((await store.conversations.list()).map((c) => c.id)).toEqual(['b', 'a'])
  })

  /** Scenario: the stream handler saves the final assistant message over the interrupted partial. */
  it('updates a message in place when the id repeats, keeping its position', async () => {
    await store.conversations.upsertMessage('c', { id: 'u', role: 'user', content: 'q' })
    await store.conversations.upsertMessage('c', { id: 'a', role: 'assistant', content: 'part' })
    await store.conversations.upsertMessage('c', { id: 'a', role: 'assistant', content: 'full' })
    const h = await store.conversations.history('c')
    expect(h.map((m) => [m.seq, m.content])).toEqual([[1, 'q'], [2, 'full']])
  })

  /** Scenario: deleting a message renumbers seq so branch positions stay 1-based and dense. */
  it('renumbers seq after deleteMessage', async () => {
    for (const [id, c] of [['1', 'a'], ['2', 'b'], ['3', 'c']]) {
      await store.conversations.upsertMessage('c', { id, role: 'user', content: c })
    }
    await store.conversations.deleteMessage('c', '2')
    expect((await store.conversations.history('c')).map((m) => m.seq)).toEqual([1, 2])
  })

  /** Scenario: the returned data is a copy, so UI mutation cannot corrupt the store. */
  it('returns copies, not live references', async () => {
    await store.conversations.upsertMessage('c', { id: 'u', role: 'user', content: 'q' })
    const h = await store.conversations.history('c')
    h[0].content = 'tampered'
    expect((await store.conversations.history('c'))[0].content).toBe('q')
  })

  /** Scenario: the timeline of an assistant message is patched after the fact (e.g. card resolved). */
  it('patches the timeline of a stored message', async () => {
    await store.conversations.upsertMessage('c', { id: 'a', role: 'assistant', content: 'x' })
    await store.conversations.patchTimeline('c', 'a', [{ kind: 'text', content: 'x' } as never])
    expect((await store.conversations.history('c'))[0].timeline).toHaveLength(1)
  })
})

describe('fork and branches', () => {
  async function seeded() {
    await store.conversations.upsertMessage('root', { id: 'u1', role: 'user', content: 'first' })
    await store.conversations.upsertMessage('root', { id: 'a1', role: 'assistant', content: 'answer' })
    await store.conversations.upsertMessage('root', { id: 'u2', role: 'user', content: 'second' })
  }

  /** Scenario: editing the 2nd user message forks a chat that keeps what came before it. */
  it('copies the messages before the edited one and records the branch point', async () => {
    await seeded()
    const res = await store.conversations.fork('root', 'u2', 'second, edited')
    expect(res).toMatchObject({ root_conversation_id: 'root', fork_seq: 3 })
    const h = await store.conversations.history(res.conversation_id)
    expect(h.map((m) => m.content)).toEqual(['first', 'answer', 'second, edited'])
    expect((await store.conversations.get(res.conversation_id))?.forked_from_id).toBe('root')
  })

  /** Scenario: both versions of the edited message show the branch navigator, linked to each other. */
  it('gives the original and the branch navigator data for the forked message only', async () => {
    await seeded()
    const res = await store.conversations.fork('root', 'u2', 'edited')
    const original = await store.conversations.history('root')
    const branch = await store.conversations.history(res.conversation_id)
    expect(original[0].branches).toBeUndefined()
    expect(original[2].branches).toMatchObject({ total: 2, current_index: 1, next_branch_conversation_id: res.conversation_id })
    expect(branch[2].branches).toMatchObject({ total: 2, current_index: 2, prev_branch_conversation_id: 'root' })
  })

  /** Scenario: deleting the root removes its branches too and reports every removed id. */
  it('deletes the whole branch subtree', async () => {
    await seeded()
    const res = await store.conversations.fork('root', 'u2', 'edited')
    const removed = await store.conversations.delete('root')
    expect(removed.sort()).toEqual(['root', res.conversation_id].sort())
    expect(await store.conversations.get(res.conversation_id)).toBeNull()
  })

  /** Scenario: forking from a message that does not exist is a programming error. */
  it('throws when the source message is unknown', async () => {
    await seeded()
    await expect(store.conversations.fork('root', 'nope', 'x')).rejects.toThrow()
  })
})

describe('folders', () => {
  /** Scenario: names are trimmed/collapsed and unique ignoring case, like on the server. */
  it('normalises names and rejects duplicates, empties and over-long names', async () => {
    const f = await store.folders.create('  My   work ')
    expect(f.name).toBe('My work')
    await expect(store.folders.create('my WORK')).rejects.toMatchObject({ code: 'folder_name_taken' })
    await expect(store.folders.create('   ')).rejects.toMatchObject({ code: 'folder_name_required' })
    await expect(store.folders.create('x'.repeat(129))).rejects.toMatchObject({ code: 'folder_name_too_long' })
    await expect(store.folders.create('  ')).rejects.toBeInstanceOf(FolderError)
  })

  /** Scenario: the folder cap protects the sidebar; the 201st folder is refused. */
  it('refuses more than 200 folders', async () => {
    for (let i = 0; i < 200; i++) await store.folders.create(`f${i}`)
    await expect(store.folders.create('one more')).rejects.toMatchObject({ code: 'folder_limit_reached' })
  })

  /** Scenario: moving chats in and out updates the live count; deleting a folder frees its chats. */
  it('counts chats, filters the list by folder, and returns chats to Recent on delete', async () => {
    await store.conversations.upsertMessage('c', { id: 'u', role: 'user', content: 'q' })
    const f = await store.folders.create('Work')
    await store.folders.moveConversation('c', f.id)
    expect((await store.folders.list())[0].conversation_count).toBe(1)
    expect((await store.conversations.list({ folderId: f.id })).map((c) => c.id)).toEqual(['c'])
    await store.folders.delete(f.id)
    expect((await store.conversations.get('c'))?.folder_id).toBeNull()
    expect(await store.folders.list()).toEqual([])
  })

  /** Scenario: operations on a folder that does not exist report folder_not_found. */
  it('reports folder_not_found for unknown folders', async () => {
    await expect(store.folders.update('x', { name: 'n' })).rejects.toMatchObject({ code: 'folder_not_found' })
    await expect(store.folders.moveConversation('c', 'x')).rejects.toMatchObject({ code: 'folder_not_found' })
  })

  /** Scenario: reorder via position then list returns folders in the new order. */
  it('lists folders by position', async () => {
    const a = await store.folders.create('A')
    await store.folders.create('B')
    await store.folders.update(a.id, { position: 10 })
    expect((await store.folders.list()).map((f) => f.name)).toEqual(['B', 'A'])
  })
})

describe('side threads', () => {
  const anchor = { quote: '  a passage ', prefix: 'before', suffix: 'after' }

  /** A chat with one exchange, whose answer is `a1`. */
  async function chat() {
    await store.conversations.upsertMessage('c', { id: 'u1', role: 'user', content: 'question' })
    await store.conversations.upsertMessage('c', { id: 'a1', role: 'assistant', content: 'a passage of text' })
    await store.conversations.updateMetadata('c', { reasoning_effort: 'high', favorite: true })
  }

  /** Scenario: a thread inherits the chat's settings (not its personal flags) and knows its origin. */
  it('creates a child conversation with the settings of the chat', async () => {
    await chat()
    const thread = await store.sideThreads.create({ conversationId: 'c', parentMessageId: 'a1', anchor })
    expect(thread).toMatchObject({ created: true, title: 'a passage', message_count: 0, parent_message_id: 'a1' })
    expect(await store.conversations.get(thread.id)).toMatchObject({
      parent_conversation_id: 'c',
      parent_title: 'question',
      anchor: { quote: 'a passage', prefix: 'before', suffix: 'after' },
      metadata: { source: 'side_thread', reasoning_effort: 'high' },
    })
    expect((await store.conversations.get(thread.id))?.metadata).not.toHaveProperty('favorite')
  })

  /** Scenario: the same passage of the same message opens the existing thread. */
  it('finds the thread already open on a passage', async () => {
    await chat()
    const first = await store.sideThreads.create({ conversationId: 'c', parentMessageId: 'a1', anchor })
    const again = await store.sideThreads.create({ conversationId: 'c', parentMessageId: 'a1', anchor })
    expect(again).toMatchObject({ id: first.id, created: false })
    expect(await store.sideThreads.list('c')).toHaveLength(1)
  })

  /** Scenario: empty quotes, unknown messages and threads of threads are refused. */
  it('refuses invalid origins', async () => {
    await chat()
    const thread = await store.sideThreads.create({ conversationId: 'c', parentMessageId: 'a1', anchor })
    await expect(store.sideThreads.create({ conversationId: 'c', parentMessageId: 'a1', anchor: { quote: ' ' } })).rejects.toThrow('empty_quote')
    await expect(store.sideThreads.create({ conversationId: 'c', parentMessageId: 'nope', anchor })).rejects.toThrow('not_found')
    await expect(store.sideThreads.create({ conversationId: thread.id, parentMessageId: 'x', anchor })).rejects.toThrow('thread_nested')
  })

  /** Scenario: threads are counted on their chat, hidden from the chat list and deleted with it. */
  it('lists threads under their chat only and deletes them with it', async () => {
    await chat()
    const thread = await store.sideThreads.create({ conversationId: 'c', parentMessageId: 'a1', anchor })
    await store.conversations.upsertMessage(thread.id, { id: 't1', role: 'user', content: 'why?' })
    expect(await store.conversations.list()).toMatchObject([{ id: 'c', thread_count: 1 }])
    expect(await store.conversations.delete('c')).toEqual(['c', thread.id])
    expect(await store.conversations.get(thread.id)).toBeNull()
  })
})
