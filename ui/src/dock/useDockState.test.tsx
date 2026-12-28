// @vitest-environment happy-dom
/**
 * Test of the dock state machine (`useDockState`) inside the real providers (Phase 5, Traccia A T1).
 *
 * Covers the acceptance points of docs/piano-fase-5-dock.md §4: tab visibility from the capability
 * registry, auto-open on artifact activity (at most once per turn, vetoed by a manual close until
 * `turn_started`), header toggle restore semantics, the dynamic `file` tab and the files listing.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { ShellProvider } from '@/shell/ShellProvider'
import { useShellChrome, type ShellChromeState } from '@/shell/shell-context'
import type { ChatChunk } from '@/domain/sse/types'
import { useDockState, type DockStateApi } from './useDockState'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const captured: { api: DockStateApi | null; chrome: ShellChromeState | null } = { api: null, chrome: null }
const api = (): DockStateApi => captured.api!
const chrome = (): ShellChromeState => captured.chrome!

/** Probe: mounts the dock hook for one conversation and captures its api + the shell chrome. */
function DockProbe({ conversationId, hasPlan = false, hasThread = false, hasProject = false }: { conversationId: string; hasPlan?: boolean; hasThread?: boolean; hasProject?: boolean }) {
  const a = useDockState(conversationId, hasPlan, hasThread, hasProject)
  const c = useShellChrome()
  useEffect(() => {
    captured.api = a
    captured.chrome = c
  })
  return null
}

/** Mount the probe over real providers; returns the data object for seeding. */
async function mount(data: AppData, conversationId = 'c1', hasThread = false, hasProject = false) {
  await act(async () => {
    root.render(
      <DataProvider value={data}>
        <ShellProvider>
          <DockProbe conversationId={conversationId} hasThread={hasThread} hasProject={hasProject} />
        </ShellProvider>
      </DataProvider>,
    )
  })
  return data
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  captured.api = null
  captured.chrome = null
  vi.unstubAllGlobals()
})

describe('useDockState', () => {
  /** Scenario: initial state — closed dock, only the capability-registry tabs offered. */
  it('starts closed with the static tabs (artifacts, browser)', async () => {
    await mount(createAppData())
    expect(api().dockTab).toBe('none')
    expect(api().availableTabs).toEqual(['artifacts', 'browser'])
    expect(api().filePreview).toBeNull()
  })

  /** Scenario: a project chat also offers the files of its project, beside the artifacts. */
  it('offers the project tab in a project chat', async () => {
    await mount(createAppData(), 'c1', false, true)
    expect(api().availableTabs).toEqual(['artifacts', 'project', 'browser'])
  })

  /** Scenario: artifact activity auto-opens the artifacts tab, at most once per turn. */
  it('auto-opens once on artifact activity, then stays closed after a manual close', async () => {
    await mount(createAppData())
    await act(async () => api().notifyArtifactActivity({ type: 'artifact_start', artifact: { identifier: 'a', type: 'md', title: 'a.md' } }))
    expect(chrome().dockTab).toBe('artifacts')
    await act(async () => api().closeDock())
    expect(chrome().dockTab).toBe('none')
    // Second artifact in the same turn: the one-shot auto-open already fired → stays closed.
    await act(async () => api().notifyArtifactActivity({ type: 'artifact_start', artifact: { identifier: 'b', type: 'md', title: 'b.md' } }))
    expect(chrome().dockTab).toBe('none')
    // New turn re-arms both the one-shot and the manual-close veto.
    await act(async () => api().notifyArtifactActivity({ type: 'turn_started' } as unknown as ChatChunk))
    await act(async () => api().notifyArtifactActivity({ type: 'artifact_end', artifact: { identifier: 'b', path: 'workspace/b.md' } }))
    expect(chrome().dockTab).toBe('artifacts')
  })

  /** Scenario: plan artifacts never auto-open (the plan tab is not shipped on the desktop). */
  it('does not auto-open for plan artifacts', async () => {
    await mount(createAppData())
    await act(async () => api().notifyArtifactActivity({ type: 'artifact_start', artifact: { identifier: 'p', type: 'plan', title: 'plan' } }))
    expect(chrome().dockTab).toBe('none')
  })

  /** Scenario: the Piano tab is offered only while the chat has a plan. */
  it('offers the plan tab only when hasPlan is set', async () => {
    await mount(createAppData())
    expect(api().availableTabs).not.toContain('plan')
    await act(async () => root.render(
      <DataProvider value={createAppData()}>
        <ShellProvider>
          <DockProbe conversationId="c1" hasPlan />
        </ShellProvider>
      </DataProvider>,
    ))
    expect(api().availableTabs).toContain('plan')
  })

  /** Scenario: a plan proposed by the agent opens the plan tab, unless the user closed the dock this turn. */
  it('auto-opens the plan tab on orchestration_plan_pending, respecting a manual close', async () => {
    await mount(createAppData())
    const pending = { type: 'orchestration_plan_pending', plan_id: 'pi-plan' } as unknown as ChatChunk
    await act(async () => api().notifyArtifactActivity(pending))
    expect(chrome().dockTab).toBe('plan')
    await act(async () => api().closeDock())
    await act(async () => api().notifyArtifactActivity(pending))
    expect(chrome().dockTab).toBe('none')
    // A new turn re-arms the auto-open.
    await act(async () => api().notifyArtifactActivity({ type: 'turn_started' } as unknown as ChatChunk))
    await act(async () => api().notifyArtifactActivity(pending))
    expect(chrome().dockTab).toBe('plan')
  })

  /** Scenario: header toggle closes and restores the last active tab. */
  it('toggle closes then restores the last active tab', async () => {
    await mount(createAppData())
    await act(async () => api().openTab('artifacts'))
    expect(chrome().dockTab).toBe('artifacts')
    await act(async () => api().toggleDock())
    expect(chrome().dockTab).toBe('none')
    await act(async () => api().toggleDock())
    expect(chrome().dockTab).toBe('artifacts')
  })

  /** Scenario: opening a file preview adds the dynamic `file` tab and activates it. */
  it('openFilePreview opens the file tab and offers it', async () => {
    await mount(createAppData())
    await act(async () => api().openFilePreview('c1', 'workspace/report.md'))
    expect(chrome().dockTab).toBe('file')
    expect(api().filePreview).toMatchObject({ conversationId: 'c1', relativePath: 'workspace/report.md', name: 'report.md' })
    expect(api().availableTabs).toEqual(['artifacts', 'browser', 'file'])
  })

  /**
   * Scenario: a side thread is open while the chat produces a file: the files tab must not take its
   * place. Once the thread is gone its tab closes, and the toggle goes back to the files.
   */
  it('keeps the thread tab during the turn and closes it with the thread', async () => {
    const data = createAppData()
    await mount(data, 'c1', true)
    expect(api().availableTabs).toEqual(['artifacts', 'browser', 'thread'])
    await act(async () => api().openTab('thread'))
    await act(async () => {
      api().notifyArtifactActivity({ type: 'turn_started' } as ChatChunk)
      api().notifyArtifactActivity({ type: 'artifact_end', artifact: { path: 'workspace/a.md' } } as unknown as ChatChunk)
    })
    expect(chrome().dockTab).toBe('thread')

    await mount(data, 'c1', false)
    expect(chrome().dockTab).toBe('none')
    await act(async () => api().toggleDock())
    expect(chrome().dockTab).toBe('artifacts')
  })

  /** Scenario: the session file list merges persisted uploads and ledger-derived workspace files. */
  it('loads session files from the data ports', async () => {
    const data = createAppData()
    await data.conversations.upsertMessage('c1', {
      id: 'u1',
      role: 'user',
      content: 'x',
      attachments: [{ relative_path: 'uploads/a.txt', original_name: 'a.txt', mime: 'text/plain' }],
    })
    await data.conversations.upsertMessage('c1', {
      id: 'a1',
      role: 'assistant',
      content: '',
      timeline: [{ kind: 'tool', id: 't1', name: 'write', input: { path: 'workspace/out.md' }, status: 'done' }],
    })
    await mount(data)
    expect(api().sessionFiles.map((r) => r.relative_path)).toEqual(['uploads/a.txt', 'workspace/out.md'])
  })
})
