// @vitest-environment happy-dom
/** Tests of the dock frame in a project chat: the project tab opens a file, the arrows move between tabs. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { t } from '@/i18n/i18n-store'
import { DockShell } from './DockShell'
import type { DockStateApi } from './useDockState'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Renders the dock of chat `c1` on the project tab, with one file in the project; returns the spies. */
async function mount() {
  const data = createAppData()
  const project = await data.projects.create({ name: 'Acme' })
  await data.projects.upload(project.slug, 'notes.md', new Uint8Array([1]))
  const state = {
    dockTab: 'project',
    availableTabs: ['artifacts', 'project', 'browser'],
    sessionFiles: [],
    openTab: vi.fn(),
    openFilePreview: vi.fn(),
  } as unknown as DockStateApi
  await act(async () =>
    root.render(
      <DataProvider value={data}>
        <DockShell state={state} artifacts={[]} chatFiles={[]} projectSlug={project.slug} conversationId="c1" />
      </DataProvider>,
    ),
  )
  return state
}

describe('DockShell in a project chat', () => {
  // Scenario: a click on a project file opens it in the file tab, under the prefix the shell gives to the project folder.
  it('opens a project file', async () => {
    const state = await mount()
    expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe(t('dock.tab_project'))
    const row = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('notes.md'))!
    act(() => row.click())
    expect(state.openFilePreview).toHaveBeenCalledWith('c1', 'workspace/notes.md')
  })

  // Scenario: keyboard use of the row of tabs.
  it('moves between tabs with the arrows', async () => {
    const state = await mount()
    const press = (key: string) => act(() => void host.querySelector('[role="tablist"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    press('ArrowRight')
    expect(state.openTab).toHaveBeenLastCalledWith('browser')
    press('ArrowLeft')
    expect(state.openTab).toHaveBeenLastCalledWith('artifacts')
  })
})
