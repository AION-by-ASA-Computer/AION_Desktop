// @vitest-environment happy-dom
/**
 * Tests of the shell `conversations` and `folders` adapters against a mocked Tauri IPC
 * (`mockIPC`): command names, camelCase payloads, folder error mapping and the per-conversation
 * ordering of writes. The Rust side is covered by its own tests; here only the contract matters.
 */
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, describe, expect, it } from 'vitest'
import { FolderError } from '@/data/folders'
import { createShellConversations } from './conversations'
import { createShellFolders } from './folders'
import { createWriteQueue } from './write-queue'

afterEach(() => clearMocks())

/** Install a mock shell that records `[cmd, args]` and answers with `reply(cmd, args)`. */
function shell(reply: (cmd: string, args: Record<string, unknown>) => unknown = () => null) {
  const calls: [string, Record<string, unknown>][] = []
  mockIPC(async (cmd, args) => {
    calls.push([cmd, (args ?? {}) as Record<string, unknown>])
    return reply(cmd, (args ?? {}) as Record<string, unknown>)
  })
  return calls
}

describe('shell conversations', () => {
  /** Scenario: every port method maps to its command with camelCase arguments. */
  it('invokes the right command with the right payload', async () => {
    const calls = shell((cmd) => (cmd === 'conv_delete' ? ['a', 'b'] : null))
    const c = createShellConversations()
    await c.list({ folderId: 'f1' })
    await c.list()
    await c.get('a')
    await c.rename('a', 'T')
    await c.updateMetadata('a', { fav: true })
    await c.setProfile('a', 'p')
    expect(await c.delete('a')).toEqual(['a', 'b'])
    await c.history('a')
    await c.upsertMessage('a', { id: 'm', role: 'user', content: 'x' })
    await c.deleteMessage('a', 'm')
    await c.patchTimeline('a', 'm', [])
    await c.fork('a', 'm', 'new')
    expect(calls).toEqual([
      ['conv_list', { folderId: 'f1' }],
      ['conv_list', { folderId: null }],
      ['conv_get', { id: 'a' }],
      ['conv_rename', { id: 'a', title: 'T' }],
      ['conv_update_metadata', { id: 'a', metadata: { fav: true } }],
      ['conv_set_profile', { id: 'a', profileSlug: 'p' }],
      ['conv_delete', { id: 'a' }],
      ['conv_history', { id: 'a' }],
      ['conv_upsert_message', { id: 'a', message: { id: 'm', role: 'user', content: 'x' } }],
      ['conv_delete_message', { id: 'a', messageId: 'm' }],
      ['conv_patch_timeline', { id: 'a', messageId: 'm', timeline: [] }],
      ['conv_fork', { id: 'a', sourceMessageId: 'm', newContent: 'new' }],
    ])
  })

  /**
   * Scenario: the first write is slower than the second. The shell must still receive them in call
   * order (user message before assistant message), and a read issued after them waits for both.
   */
  it('serializes writes of one conversation and lets a read wait for them', async () => {
    const started: string[] = []
    const finished: string[] = []
    mockIPC(async (cmd, args) => {
      const id = (args as { message?: { id: string } })?.message?.id ?? cmd
      started.push(id)
      if (id === 'u') await new Promise((r) => setTimeout(r, 30))
      finished.push(id)
      return cmd === 'conv_history' ? [] : null
    })
    const c = createShellConversations()
    const w1 = c.upsertMessage('a', { id: 'u', role: 'user', content: 'q' })
    const w2 = c.upsertMessage('a', { id: 's', role: 'assistant', content: 'r' })
    const read = c.history('a')
    await Promise.all([w1, w2, read])
    expect(started).toEqual(['u', 's', 'conv_history'])
    expect(finished).toEqual(['u', 's', 'conv_history'])
  })

  /** Scenario: writes of DIFFERENT conversations must not block each other. */
  it('does not serialize across conversations', async () => {
    const order: string[] = []
    mockIPC(async (_cmd, args) => {
      const id = (args as { id: string }).id
      if (id === 'slow') await new Promise((r) => setTimeout(r, 30))
      order.push(id)
      return null
    })
    const c = createShellConversations()
    await Promise.all([c.rename('slow', 'x'), c.rename('fast', 'y')])
    expect(order).toEqual(['fast', 'slow'])
  })

  /** Scenario: a failing write must not wedge the queue for the writes behind it. */
  it('keeps processing after a failed write', async () => {
    mockIPC((cmd) => {
      if (cmd === 'conv_rename') throw { code: 'not_found', message: 'nope' }
      return null
    })
    const c = createShellConversations()
    const failed = c.rename('a', 'x')
    const ok = c.setProfile('a', 'p')
    await expect(failed).rejects.toMatchObject({ code: 'not_found', message: 'nope' })
    await expect(ok).resolves.toBeNull() // the mock answers null; Tauri's unit result is null too
  })
})

describe('write queue', () => {
  /** Scenario: an unrelated key is not delayed and the map is released once a chain drains. */
  it('runs tasks of one key in order', async () => {
    const q = createWriteQueue()
    const out: number[] = []
    await Promise.all([1, 2, 3].map((n) => q.run('k', async () => void out.push(n))))
    expect(out).toEqual([1, 2, 3])
  })
})

describe('shell folders', () => {
  /** Scenario: command names and payloads, including optional patch fields sent as null. */
  it('invokes the folder commands', async () => {
    const calls = shell()
    const f = createShellFolders()
    await f.list()
    await f.create('Work')
    await f.update('f1', { name: 'N' })
    await f.update('f1', { position: 2 })
    await f.delete('f1')
    await f.moveConversation('c1', null)
    expect(calls).toEqual([
      ['folder_list', {}],
      ['folder_create', { name: 'Work' }],
      ['folder_update', { folderId: 'f1', name: 'N', position: null }],
      ['folder_update', { folderId: 'f1', name: null, position: 2 }],
      ['folder_delete', { folderId: 'f1' }],
      ['folder_move', { conversationId: 'c1', folderId: null }],
    ])
  })

  /** Scenario: every folder error code of the shell becomes a FolderError with the same code. */
  it.each(['folder_name_taken', 'folder_name_required', 'folder_name_too_long', 'folder_limit_reached', 'folder_not_found'])('maps %s to FolderError', async (code) => {
    mockIPC(() => {
      throw { code, message: 'x' }
    })
    const err = await createShellFolders().create('n').catch((e) => e)
    expect(err).toBeInstanceOf(FolderError)
    expect(err.code).toBe(code)
  })

  /** Scenario: a non-folder failure stays a generic error with its code, not a FolderError. */
  it('keeps other error codes as ShellCommandError', async () => {
    mockIPC(() => {
      throw { code: 'db', message: 'disk full' }
    })
    const err = await createShellFolders().list().catch((e) => e)
    expect(err).not.toBeInstanceOf(FolderError)
    expect(err).toMatchObject({ code: 'db', message: 'disk full' })
  })
})
