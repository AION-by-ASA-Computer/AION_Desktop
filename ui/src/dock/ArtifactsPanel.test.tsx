// @vitest-environment happy-dom
/**
 * Test of what a click on a session-file row of the dock artifacts panel does (`ArtifactsPanel`).
 *
 * Covers the routing rule: rendered documents (Word, PDF, …) open in the dock file tab even when the
 * agent wrote them with an artifact card in the chat; code with an artifact card scrolls to that
 * card instead; files without a card open in the file tab.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { ArtifactsPanel, type DockArtifactItem } from './ArtifactsPanel'

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Artifact card the agent produced for `path` (its chat element has id `artifact-<id>`). */
function artifact(id: string, path: string): DockArtifactItem {
  return { key: id, id, title: path, language: '', typeLabel: 'file', savedPath: path, source: 'history', order: 1 }
}

/** Render the panel with the given session files and artifacts, returning the open-file spy. */
async function renderPanel(paths: string[], items: DockArtifactItem[]) {
  const onOpenFile = vi.fn()
  await act(async () =>
    // The row actions (open / download) read the files port, so the panel needs the data provider.
    root.render(
      <DataProvider value={createAppData()}>
        <ArtifactsPanel
          items={items}
          sessionFiles={paths.map((p) => ({ relative_path: p, name: p.split('/').pop() }))}
          conversationId="c1"
          onOpenFile={onOpenFile}
        />
      </DataProvider>,
    ),
  )
  return onOpenFile
}

/** Click the file row showing `name`. */
function clickRow(name: string) {
  const row = [...host.querySelectorAll<HTMLElement>('[role="button"]')].find((el) => el.textContent?.includes(name))
  if (!row) throw new Error(`row ${name} not found`)
  act(() => row.click())
}

describe('ArtifactsPanel file rows', () => {
  it('opens an uploaded Office file in the dock file tab', async () => {
    const onOpenFile = await renderPanel(['uploads/offerta.docx'], [])
    clickRow('offerta.docx')
    expect(onOpenFile).toHaveBeenCalledWith('c1', 'uploads/offerta.docx')
  })

  it('opens a rendered document in the file tab even when it has an artifact card', async () => {
    const onOpenFile = await renderPanel(['workspace/report.md'], [artifact('a1', 'workspace/report.md')])
    clickRow('report.md')
    expect(onOpenFile).toHaveBeenCalledWith('c1', 'workspace/report.md')
  })

  it('scrolls to the artifact card for code instead of opening the preview', async () => {
    const card = document.createElement('div')
    card.id = 'artifact-a2'
    card.scrollIntoView = vi.fn()
    document.body.appendChild(card)
    const onOpenFile = await renderPanel(['workspace/make.py'], [artifact('a2', 'workspace/make.py')])
    clickRow('make.py')
    expect(onOpenFile).not.toHaveBeenCalled()
    expect(card.scrollIntoView).toHaveBeenCalled()
    card.remove()
  })
})
