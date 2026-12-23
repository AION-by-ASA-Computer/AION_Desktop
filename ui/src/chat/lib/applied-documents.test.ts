/**
 * Tests of `appliedDocuments`: which `apply_file` results get a "Ripristina originale" button.
 */
import { describe, expect, it } from 'vitest'

import type { TurnSegment } from '@/domain/sse/types'

import { appliedDocuments } from './applied-documents'

const tool = (id: string, extra: Partial<Extract<TurnSegment, { kind: 'tool' }>>): TurnSegment =>
  ({
    kind: 'tool',
    id,
    name: 'apply_file',
    input: { source: 'out.docx', destination: 'C:/Users/me/Offerta.docx', summary: 'Prezzi aggiornati' },
    status: 'done',
    ...extra,
  }) as TurnSegment

describe('appliedDocuments', () => {
  it('reads the mode and the ids of created, replaced and copied documents', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(32))
    const done = 'This file is done: do not generate or apply it again.'
    const segments = [
      tool('t1', { output: `Replaced C:/Users/me/Offerta.docx. The original was saved and the user can restore it.\n${done}\nDocument id: ${a}\nBackup id: ${a}` }),
      tool('t2', { output: `Saved as a copy: C:/Users/me/Offerta (1).docx. The original was left unchanged.\n${done}\nDocument id: ${b}` }),
      tool('t3', { input: { source: 'n.docx', destination: 'C:/Users/me/Nuovo.docx', summary: 'Nuovo' }, output: `Created C:/Users/me/Nuovo.docx (it did not exist before).\n${done}\nDocument id: ${c}` }),
      // Written before the ids existed: listed, without download.
      tool('t4', { input: { destination: 'C:/Users/me/Vecchio.docx' }, output: `Applied to C:/Users/me/Vecchio.docx.\nBackup id: ${d}` }),
    ]
    expect(appliedDocuments(segments)).toEqual([
      { id: 't1', path: 'C:/Users/me/Offerta.docx', source: 'out.docx', mode: 'replaced', summary: 'Prezzi aggiornati', documentId: a, backupId: a },
      { id: 't2', path: 'C:/Users/me/Offerta (1).docx', source: 'out.docx', mode: 'copy', summary: 'Prezzi aggiornati', documentId: b },
      { id: 't3', path: 'C:/Users/me/Nuovo.docx', source: 'n.docx', mode: 'created', summary: 'Nuovo', documentId: c },
      { id: 't4', path: 'C:/Users/me/Vecchio.docx', source: '', mode: 'replaced', summary: '', backupId: d },
    ])
  })

  /** Scenario: the agent applies a document, corrects it and applies it again: one card, and "restore" gives back the user's file. */
  it('lists a document applied twice once, with the first backup', () => {
    const [a, b] = ['a'.repeat(32), 'b'.repeat(32)]
    const replaced = (id: string) => `Replaced C:/Users/me/Offerta.docx. The original was saved and the user can restore it.\nDocument id: ${id}\nBackup id: ${id}`
    const twice = appliedDocuments([tool('t1', { output: replaced(a) }), tool('t2', { output: replaced(b) })])
    expect(twice).toMatchObject([{ id: 't2', mode: 'replaced', documentId: b, backupId: a }])

    const created = `Created C:/Users/me/Offerta.docx (it did not exist before).\nDocument id: ${a}`
    const fresh = appliedDocuments([tool('t1', { output: created }), tool('t2', { output: replaced(b) })])
    expect(fresh).toMatchObject([{ id: 't2', mode: 'created', documentId: b }])
    expect(fresh[0]).not.toHaveProperty('backupId')
  })

  it('ignores failed, running and other tools, and malformed ids', () => {
    const segments = [
      tool('t1', { isError: true, output: `Backup id: ${'b'.repeat(32)}` }),
      tool('t2', { status: 'running' }),
      tool('t3', { name: 'write' }),
      tool('t4', { output: 'Backup id: not-an-id' }),
    ]
    expect(appliedDocuments(segments)).toEqual([{ id: 't4', path: 'C:/Users/me/Offerta.docx', source: 'out.docx', mode: 'replaced', summary: 'Prezzi aggiornati' }])
  })
})
