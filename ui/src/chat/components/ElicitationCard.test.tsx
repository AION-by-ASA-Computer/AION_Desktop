// @vitest-environment happy-dom
/**
 * Tests of the approval card for the app's own permissions: what is approved must be readable in full.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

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
