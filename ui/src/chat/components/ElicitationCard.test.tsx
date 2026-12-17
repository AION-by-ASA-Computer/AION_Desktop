// @vitest-environment happy-dom
/**
 * Tests of the approval card for the app's own permissions: what is approved must be readable in full.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ToolsViewMode } from '@/chat/components/WebResearchViews'
import { ElicitationCard } from '@/chat/components/ElicitationCard'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import type { PermissionRequest } from '@/domain/permissions'
import type { ElicitationSegment } from '@/domain/sse/types'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

/** Renders the open card of `permission`. */
const show = (permission: PermissionRequest) =>
  act(async () => {
    const seg = {
      kind: 'elicitation',
      id: 'p1',
      server: 'pi',
      toolName: permission.tool,
      status: 'pending',
      permission,
      options: permission.options.map((o) => ({ value: o, label: o })),
    } as unknown as ElicitationSegment
    root.render(
      <DataProvider value={createAppData()}>
        <ElicitationCard seg={seg} />
      </DataProvider>,
    )
  })

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('ElicitationCard for permissions', () => {
  /** Scenario: a long command hides its dangerous end and a character that reorders the text: both are shown. */
  it('shows the whole command, its invisible characters and the warnings', async () => {
    const command = `echo ${'a '.repeat(2000)}\u202E; rm -rf ~`
    await show({ kind: 'command', tool: 'bash', command, warnings: ['network'], options: ['once', 'chat_command', 'deny'] })
    const text = host.querySelector('pre')!.textContent!
    expect(text).toContain('\\u{202e}; rm -rf ~')
    expect(host.textContent).toContain(t('desktop.permissions.card.command'))
    expect(host.textContent).toContain(t('desktop.permissions.card.long'))
    expect(host.textContent).toContain(t('desktop.permissions.warnings.network'))
  })

  /** Scenario: an unknown tool (such as an MCP tool of a server the agent does not have) asks: its name is in the card and its arguments in the body. */
  it('shows the name and the arguments of an unknown tool', async () => {
    await show({ kind: 'tool', tool: 'wipe', input: { path: '/tmp/x' }, warnings: [], options: ['once', 'deny'] })
    expect(host.textContent).toContain(t('desktop.permissions.card.tool'))
    expect(host.querySelector('pre')!.textContent).toContain('"path": "/tmp/x"')
    expect(host.textContent).toContain('wipe')
  })
})

/** Renders a card of the given segment in a tools view mode. */
const showSeg = (seg: Partial<ElicitationSegment>, toolsView: ToolsViewMode) =>
  act(async () => {
    root.render(
      <DataProvider value={createAppData()}>
        <ElicitationCard
          toolsView={toolsView}
          seg={{ kind: 'elicitation', id: 'e1', server: 'pi', toolName: 'bash', options: [], status: 'answered', choice: 'once', ...seg } as ElicitationSegment}
        />
      </DataProvider>,
    )
  })

describe('ElicitationCard follows the tools view mode once resolved', () => {
  const permission = { kind: 'command', tool: 'bash', command: 'ls -la', warnings: [], options: ['once', 'deny'] } as PermissionRequest

  /** Scenario: "hide" removes the resolved notice entirely. */
  it('shows nothing in hidden mode', async () => {
    await showSeg({ permission }, 'hidden')
    expect(host.textContent).toBe('')
  })

  /** Scenario: partial shows the one-line notice only; full adds the command body. */
  it('shows the line in partial and the details in full', async () => {
    await showSeg({ permission }, 'partial')
    expect(host.textContent).toContain(t('chat.elicitation.granted'))
    expect(host.querySelector('pre')).toBeNull()
    await showSeg({ permission }, 'full')
    expect(host.querySelector('pre')!.textContent).toContain('ls -la')
  })

  /** Scenario: a card still waiting for an answer is shown in every mode, buttons included. */
  it.each(['compact', 'partial', 'full', 'hidden'] as ToolsViewMode[])('keeps a pending card visible in %s', async (mode) => {
    await showSeg({ permission, status: 'pending', choice: null, options: [{ value: 'once', label: 'Once' }] }, mode)
    expect(host.querySelector('button')).not.toBeNull()
  })
})
