// @vitest-environment happy-dom
/**
 * Tests of the shell `files` adapter against a mocked Tauri IPC: upload headers/body, listing,
 * reads, the asset URL built by `downloadUrl` (data dir + root chat folder) and the shared tool
 * ledger. `mockIPC` serves `app_paths`, `conv_get`, `files_*` like the real shell would.
 */
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatHistoryMessage } from '@/domain/entities'
import { createShellFiles } from './files'

afterEach(() => clearMocks())

/**
 * `mockIPC` does not provide `convertFileSrc`; install the non-Windows implementation of the real
 * API (`asset://localhost/<percent-encoded path>`) on the mocked internals.
 */
function mockAssetProtocol(): void {
  const internals = (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__
  internals.convertFileSrc = (path: string, protocol: string) => `${protocol}://localhost/${encodeURIComponent(path)}`
}

const noHistory = { history: async () => [] as ChatHistoryMessage[] }

describe('shell files', () => {
  /**
   * Scenario: upload sends the raw bytes with the metadata in headers (name percent-encoded, mime
   * as is) and reports progress 0 then 1.
   */
  it('uploads raw bytes with metadata headers', async () => {
    let seen: { cmd: string; payload: unknown; headers?: Record<string, string> } | null = null
    mockIPC(async (cmd) => {
      if (cmd === 'files_upload') {
        return { relative_path: 'uploads/u1/relazione finale.txt', original_name: 'relazione finale è.txt', mime: 'text/plain' }
      }
      if (cmd === 'app_paths') return { data_dir: '/data' }
      return null
    })
    // `mockIPC` drops the third `invoke` argument (headers): wrap the mocked internals to capture it.
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => Promise<unknown> } }).__TAURI_INTERNALS__
    const mocked = internals.invoke
    internals.invoke = (cmd, payload, options) => {
      if (cmd === 'files_upload') seen = { cmd, payload, headers: (options as { headers: Record<string, string> }).headers }
      return mocked(cmd, payload, options)
    }
    const files = createShellFiles({ conversations: noHistory })
    const progress: number[] = []
    const ref = await files.upload('c1', new File(['ciao'], 'relazione finale è.txt', { type: 'text/plain' }), (f) => progress.push(f))
    expect(ref.relative_path).toBe('uploads/u1/relazione finale.txt')
    expect(progress).toEqual([0, 1])
    expect(seen!.headers).toMatchObject({
      'x-conversation-id': 'c1',
      'x-file-name': encodeURIComponent('relazione finale è.txt'),
      'x-file-mime': 'text/plain',
    })
    expect(new TextDecoder().decode(seen!.payload as Uint8Array)).toBe('ciao')
  })

  /** Scenario: listings call `files_list` with the subdir and uploads become AttachmentRefs. */
  it('lists uploads and files through files_list', async () => {
    const calls: [string, unknown][] = []
    mockIPC(async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'files_list') return [{ relative_path: 'uploads/u/a.txt', name: 'a.txt', mime: 'text/plain', size_bytes: 3 }]
      if (cmd === 'app_paths') return { data_dir: '/data' }
      return null
    })
    const files = createShellFiles({ conversations: noHistory })
    expect(await files.listUploads('c1')).toEqual([{ relative_path: 'uploads/u/a.txt', original_name: 'a.txt', mime: 'text/plain' }])
    expect((await files.listFiles('c1', 'workspace/'))[0].size_bytes).toBe(3)
    expect(calls).toContainEqual(['files_list', { conversationId: 'c1', subdir: 'uploads' }])
    expect(calls).toContainEqual(['files_list', { conversationId: 'c1', subdir: 'workspace/' }])
  })

  /**
   * Scenario: `downloadUrl` is null before anything was listed, then becomes an asset-protocol URL
   * of `<data>/sessions/<root chat>/<rel>` — the ROOT folder for a branch, not the branch id.
   */
  it('builds asset URLs from the data dir and the root chat folder', async () => {
    mockIPC(async (cmd) => {
      if (cmd === 'app_paths') return { data_dir: '/Users/x/Library/aion' }
      if (cmd === 'conv_get') return { id: 'branch', root_conversation_id: 'root' }
      if (cmd === 'files_list') return []
      return null
    })
    mockAssetProtocol()
    const files = createShellFiles({ conversations: noHistory })
    expect(files.downloadUrl('branch', 'uploads/u/a.pdf')).toBeNull()
    await files.listFiles('branch', 'uploads/')
    const url = files.downloadUrl('branch', 'uploads/u/a.pdf')!
    expect(url.startsWith('asset://localhost/')).toBe(true)
    expect(decodeURIComponent(url.slice('asset://localhost/'.length))).toBe('/Users/x/Library/aion/sessions/root/uploads/u/a.pdf')
  })

  /** Scenario: a chat without an index row yet uses its own id as folder (same rule as the shell). */
  it('falls back to the conversation id when the chat has no row', async () => {
    mockIPC(async (cmd) => (cmd === 'app_paths' ? { data_dir: '/d' } : null))
    mockAssetProtocol()
    const files = createShellFiles({ conversations: noHistory })
    await files.listUploads('new').catch(() => {})
    expect(decodeURIComponent(files.downloadUrl('new', 'uploads/u/a.txt')!)).toContain('/d/sessions/new/uploads/u/a.txt')
  })

  /** Scenario: reads return text/bytes, and a missing file yields null bytes but real errors throw. */
  it('reads text and bytes; not_found gives null', async () => {
    mockIPC(async (cmd, args) => {
      if (cmd !== 'files_read') return null
      const rel = (args as { relativePath: string }).relativePath
      if (rel === 'missing') throw { code: 'not_found', message: 'file not found' }
      if (rel === 'bad') throw { code: 'invalid_input', message: 'invalid relative path' }
      return new TextEncoder().encode('riga').buffer
    })
    const files = createShellFiles({ conversations: noHistory })
    expect(await files.readText('c', 'a.txt')).toBe('riga')
    expect(Array.from((await files.readBytes('c', 'a.txt'))!)).toEqual([114, 105, 103, 97])
    expect(await files.readBytes('c', 'missing')).toBeNull()
    await expect(files.readBytes('c', 'bad')).rejects.toMatchObject({ code: 'invalid_input' })
  })

  /** Scenario: the ledger comes from the stored history via the shared builder (write tool path). */
  it('derives the tool ledger from the history', async () => {
    const history = [
      { id: 'a', role: 'assistant', content: '', timeline: [{ kind: 'tool', name: 'write', input: { path: 'out.md' }, status: 'done' }] },
    ] as unknown as ChatHistoryMessage[]
    const files = createShellFiles({ conversations: { history: async () => history } })
    expect(await files.toolLedger('c')).toMatchObject([{ seq: 0, tool: 'write', path: 'out.md', ok: true }])
  })
})
