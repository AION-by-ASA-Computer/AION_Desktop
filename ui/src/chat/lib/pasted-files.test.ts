/** Tests of which pastes become attachments (`pasted-files.ts`). */
import { describe, expect, it } from 'vitest'
import { pastedFiles } from './pasted-files'

const now = new Date(2026, 11, 30, 9, 5, 7)
const png = (name: string) => new File(['x'], name, { type: 'image/png' })
/** Names of the files attached by a paste with these files and this text. */
const paste = (files: File[], text = '') =>
  pastedFiles({ files, getData: (f) => (f === 'text/plain' ? text : '') }, 'Immagine incollata', now).map((f) => f.name)

describe('pastedFiles', () => {
  /** Scenario: a screenshot has no name of its own and gets one with the time; its type is kept. */
  it('names a pasted screenshot', () => {
    expect(paste([png('image.png')])).toEqual(['Immagine incollata 09.05.07.png'])
    expect(pastedFiles({ files: [png('image.png')], getData: () => '' }, 'x', now)[0].type).toBe('image/png')
  })

  /** Scenario: files copied in the file manager keep their names, also when macOS adds them as text. */
  it('keeps the names of copied files', () => {
    expect(paste([png('foto.png'), new File(['x'], 'a.pdf')])).toEqual(['foto.png', 'a.pdf'])
    expect(paste([png('foto.png')], 'foto.png')).toEqual(['foto.png'])
  })

  /** Scenario: cells copied from Excel come with a picture of them; the user wants the text. */
  it('leaves text pastes alone', () => {
    expect(paste([png('image.png')], 'Mese\tVendite')).toEqual([])
    expect(paste([], 'ciao')).toEqual([])
  })
})
