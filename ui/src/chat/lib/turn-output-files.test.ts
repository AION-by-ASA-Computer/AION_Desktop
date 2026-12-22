/**
 * Tests of `attachTurnOutputFiles`: which assistant message gets a card for an output file the
 * agent made (by modification time), and which files are left out.
 */
import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@/chat/lib/chat-message'
import type { SessionFileRow } from '@/domain/entities'
import { attachTurnOutputFiles } from './turn-output-files'

const at = (iso: string) => Date.parse(iso)

/** Two turns: 10:00 → 10:01 and 11:00 → 11:02 (assistant messages are stored at turn end). */
function transcript(extra: Partial<ChatMessage> = {}): ChatMessage[] {
  return [
    { id: 'u1', role: 'user', content: 'primo', createdAt: '2026-12-21T10:00:00.000Z' },
    { id: 'a1', role: 'assistant', content: 'ok', createdAt: '2026-12-21T10:01:00.000Z' },
    { id: 'u2', role: 'user', content: 'fammi un word', createdAt: '2026-12-21T11:00:00.000Z' },
    { id: 'a2', role: 'assistant', content: 'fatto', createdAt: '2026-12-21T11:02:00.000Z', ...extra },
  ]
}

/** A workspace file modified at `iso`. */
function file(path: string, iso: string): SessionFileRow {
  return { relative_path: path, name: path.split('/').pop(), modified_ms: at(iso) }
}

describe('attachTurnOutputFiles', () => {
  it('gives a script-made Word file a card under the turn that made it', () => {
    const out = attachTurnOutputFiles(transcript(), [file('workspace/report.docx', '2026-12-21T11:01:30.000Z')])
    expect(out[3].generatedFiles).toEqual([{ rp: 'workspace/report.docx', label: 'report.docx' }])
    expect(out[1].generatedFiles).toBeUndefined()
  })

  it('accepts a file stamped just after the stored answer (mtime rounding slack)', () => {
    const out = attachTurnOutputFiles(transcript(), [file('workspace/r.pdf', '2026-12-21T11:02:03.000Z')])
    expect(out[3].generatedFiles?.map((f) => f.rp)).toEqual(['workspace/r.pdf'])
  })

  it('leaves out scripts, uploads and files without a modification time', () => {
    const files: SessionFileRow[] = [
      file('workspace/make_docx.py', '2026-12-21T11:01:00.000Z'),
      file('uploads/foto.png', '2026-12-21T11:01:00.000Z'),
      { relative_path: 'workspace/no-time.docx', name: 'no-time.docx' },
    ]
    const messages = transcript()
    const out = attachTurnOutputFiles(messages, files)
    // Nothing matched: the same array comes back, so memoized rows do not re-render.
    expect(out).toBe(messages)
  })

  it('does not repeat a file that already has an artifact card in that answer', () => {
    const segments = [{ kind: 'artifact', id: 'x', title: 'report.md', savedPath: 'report.md' }] as ChatMessage['segments']
    const out = attachTurnOutputFiles(transcript({ segments }), [
      file('workspace/report.md', '2026-12-21T11:01:00.000Z'),
      file('workspace/report.docx', '2026-12-21T11:01:10.000Z'),
    ])
    expect(out[3].generatedFiles?.map((f) => f.rp)).toEqual(['workspace/report.docx'])
  })

  it('ignores files modified outside every turn window', () => {
    const out = attachTurnOutputFiles(transcript(), [file('workspace/old.xlsx', '2026-12-21T09:00:00.000Z')])
    expect(out.every((m) => !m.generatedFiles)).toBe(true)
  })
})
