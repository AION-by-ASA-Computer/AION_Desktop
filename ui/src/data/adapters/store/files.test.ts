/**
 * Tests of the in-memory `files` port adapter (Phase 5, docs/piano-fase-5-dock.md T2).
 *
 * The adapter derives listings from the persisted conversation store and keeps upload bytes only
 * for the app session — so the tests stub the `conversations.history` read side and exercise:
 * attachment-derived uploads, ledger-derived workspace rows, byte round-trip and the Phase 6 gap
 * (workspace rows listed but not downloadable).
 */
import { describe, expect, it } from 'vitest'
import type { ChatHistoryMessage } from '@/domain/entities'
import type { TurnSegment } from '@/domain/sse/types'
import { createMemoryFiles } from './files'

/** Build a stored user message carrying attachment refs. */
function userMsg(id: string, attachments: ChatHistoryMessage['attachments']): ChatHistoryMessage {
  return { id, role: 'user', content: 'x', created_at: '', seq: 0, attachments }
}

/** Build a stored assistant message carrying a timeline. */
function asstMsg(id: string, timeline: TurnSegment[]): ChatHistoryMessage {
  return { id, role: 'assistant', content: '', created_at: '', seq: 0, timeline }
}

/** Successful/failed write-family tool segment. */
function toolSeg(name: string, path: string, ok = true): Extract<TurnSegment, { kind: 'tool' }> {
  return { kind: 'tool', id: `t_${name}_${path}_${ok}`, name, input: { path }, status: ok ? 'done' : 'error', isError: !ok }
}

/** Adapter over a fixed history. */
function adapter(messages: ChatHistoryMessage[]) {
  return createMemoryFiles({ conversations: { history: async () => messages } })
}

describe('memory files adapter', () => {
  /** Scenario: uploads are the persisted attachment refs, deduped by path (listUploads contract). */
  it('lists uploads from stored user attachments, deduped', async () => {
    const f = adapter([
      userMsg('u1', [{ relative_path: 'uploads/a.txt', original_name: 'a.txt', mime: 'text/plain' }]),
      userMsg('u2', [
        { relative_path: 'uploads/a.txt', original_name: 'a.txt' },
        { relative_path: 'uploads/b.png', original_name: 'b.png', mime: 'image/png' },
      ]),
    ])
    const rows = await f.listUploads('c1')
    expect(rows.map((r) => r.relative_path)).toEqual(['uploads/a.txt', 'uploads/b.png'])
  })

  /** Scenario: workspace rows derive from successful write-family tool segments only. */
  it('derives workspace rows from the tool ledger (dedupe, errors and non-write tools excluded)', async () => {
    const f = adapter([
      asstMsg('a1', [
        toolSeg('write', 'workspace/report.md'),
        toolSeg('write', 'workspace/report.md'), // duplicate path -> one row
        toolSeg('edit', 'workspace/notes.txt'),
        toolSeg('write', 'workspace/broken.md', false), // failed write is not a file
        { ...toolSeg('read', 'workspace/readme.md'), input: { path: 'workspace/readme.md' } }, // read is not a write
      ]),
    ])
    const rows = await f.listFiles('c1', 'workspace/')
    expect(rows.map((r) => r.relative_path)).toEqual(['workspace/report.md', 'workspace/notes.txt'])
    expect(rows[0]).toMatchObject({ name: 'report.md', mime: 'text/markdown' })
  })

  /** Scenario: the root listing is uploads first, then workspace files. */
  it('lists root as uploads + workspace', async () => {
    const f = adapter([
      userMsg('u1', [{ relative_path: 'uploads/a.txt', original_name: 'a.txt' }]),
      asstMsg('a1', [toolSeg('write', 'workspace/out.md')]),
    ])
    const rows = await f.listFiles('c1', '')
    expect(rows.map((r) => r.relative_path)).toEqual(['uploads/a.txt', 'workspace/out.md'])
  })

  /** Scenario: recorded upload bytes round-trip and produce a stable blob download URL. */
  it('serves recorded upload bytes (readText + stable downloadUrl)', async () => {
    const f = adapter([])
    const ref = { relative_path: 'uploads/hello.txt', original_name: 'hello.txt', mime: 'text/plain' }
    f.recordUpload('c1', ref, new TextEncoder().encode('ciao'))
    expect(await f.readText('c1', 'uploads/hello.txt')).toBe('ciao')
    const url = f.downloadUrl('c1', 'uploads/hello.txt')
    expect(url).toBeTruthy()
    expect(f.downloadUrl('c1', 'uploads/hello.txt')).toBe(url) // cached, stable across calls
  })

  /** Scenario: workspace rows are listed but not downloadable until Phase 6 (no bytes). */
  it('returns null bytes/url for workspace paths and unknown uploads', async () => {
    const f = adapter([asstMsg('a1', [toolSeg('write', 'workspace/out.md')])])
    expect(f.downloadUrl('c1', 'workspace/out.md')).toBeNull()
    expect(await f.readBytes('c1', 'workspace/out.md')).toBeNull()
    expect(await f.readBytes('c1', 'uploads/missing.txt')).toBeNull()
    await expect(f.readText('c1', 'uploads/missing.txt')).rejects.toThrow(/file not available/)
  })

  /** Scenario: `upload()` stores bytes for the session and returns an uploads/<name> ref. */
  it('upload() keeps bytes and returns the ref', async () => {
    const f = adapter([])
    const file = new File(['one two'], 'notes.TXT', { type: 'text/plain' })
    let progress = 0
    const ref = await f.upload('c1', file, (p) => (progress = p))
    expect(ref.relative_path).toBe('uploads/notes.TXT')
    expect(progress).toBe(1)
    expect(await f.readText('c1', ref.relative_path)).toBe('one two')
  })

  /** Scenario: the tool ledger also covers legacy `steps` rows (timeline column absent). */
  it('flattens legacy steps rows into the ledger', async () => {
    const legacy: ChatHistoryMessage = {
      id: 'a9',
      role: 'assistant',
      content: '',
      created_at: '',
      seq: 0,
      steps: [{ id: 's1', name: 'write', type: 'tool', input: JSON.stringify({ path: 'legacy.md' }), is_error: false, created_at: '' }],
    }
    const ledger = await adapter([legacy]).toolLedger('c1')
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ tool: 'write', path: 'legacy.md', ok: true })
  })
})
