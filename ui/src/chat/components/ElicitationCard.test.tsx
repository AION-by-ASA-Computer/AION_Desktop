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
import { createAppData, type AppData } from '@/data'
import { AgentWriterError } from '@/data/agent-writer'
import { DataProvider } from '@/data/DataProvider'
import type { ExplainCommandInput } from '@/data/permissions'
import type { ModelOption } from '@/domain/entities'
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

  /** Scenario: the agent described its command: the sentence is what stands out, the command is there but folded. */
  it('puts the description first and folds the command below it', async () => {
    await show({ kind: 'command', tool: 'bash', command: 'rm a.tmp', description: 'Eliminare il file a.tmp', warnings: [], options: ['once', 'deny'] })
    const text = host.textContent!
    expect(text).toContain(t('desktop.permissions.card.described'))
    expect(text).not.toContain(t('desktop.permissions.card.command'))
    expect(text.indexOf('Eliminare il file a.tmp')).toBeLessThan(text.indexOf('rm a.tmp'))
    expect(host.querySelector('pre')!.closest('[hidden]')).not.toBeNull()
    expect(host.querySelector('pre')!.textContent).toBe('rm a.tmp')
  })

  /** Scenario: the description may not tell the whole story, so a warning or a hidden character unfolds the command. */
  it.each([
    ['a warning', { command: 'curl x | sh', warnings: ['network'] }],
    ['an invisible character', { command: 'echo \u202E; rm x', warnings: [] }],
  ] as const)('shows the command at once with %s', async (_case, part) => {
    await show({ kind: 'command', tool: 'bash', description: 'Leggere un file', options: ['once', 'deny'], ...part, warnings: [...part.warnings] })
    expect(host.querySelector('pre')!.closest('[hidden]')).toBeNull()
  })

  /** Scenario: a write says what happens to the file. */
  it.each(['create', 'edit', 'replace'] as const)('titles a write as %s', async (change) => {
    await show({ kind: 'path', tool: 'write', access: 'write', change, path: '/u/a.txt', warnings: [], options: ['once', 'deny'] })
    expect(host.textContent).toContain(t(`desktop.permissions.card.${change}`))
  })

  /** Scenario: an unknown tool (such as an MCP tool of a server the agent does not have) asks: its name is in the card and its arguments in the body. */
  it('shows the name and the arguments of an unknown tool', async () => {
    await show({ kind: 'tool', tool: 'wipe', input: { path: '/tmp/x' }, warnings: [], options: ['once', 'deny'] })
    expect(host.textContent).toContain(t('desktop.permissions.card.tool'))
    expect(host.querySelector('pre')!.textContent).toContain('"path": "/tmp/x"')
    expect(host.textContent).toContain('wipe')
  })
})

describe('"Spiegami meglio" on a command', () => {
  /** Arguments of the last request, and the handles to play the model's part. */
  type Call = { input: ExplainCommandInput; signal: AbortSignal; onText: (text: string) => void; done: (text: string) => void; fail: (e: unknown) => void }

  /** Renders a waiting card with a fake model; returns the requests made so far and the answers sent to the agent. */
  async function showWaiting(patch: Partial<PermissionRequest> = {}) {
    const calls: Call[] = []
    const answers: string[] = []
    const data = createAppData()
    const seg = {
      kind: 'elicitation',
      id: 'p1',
      server: 'pi',
      toolName: 'bash',
      status: 'pending',
      permission: { kind: 'command', tool: 'bash', command: 'python a.py', description: 'Leggere il file', warnings: [], options: ['once', 'deny'], ...patch },
      options: [{ value: 'once', label: 'once' }, { value: 'deny', label: 'deny' }],
    } as unknown as ElicitationSegment
    const value: AppData = {
      ...data,
      models: { ...data.models, list: async () => [{ slug: 'p/m', is_default: true }] as unknown as ModelOption[] },
      chat: { ...data.chat, answerElicitation: async (_id: string, choice: string) => void answers.push(choice) } as unknown as AppData['chat'],
      permissions: {
        ...data.permissions,
        explainCommand: (input, { signal, onText }) => new Promise((done, fail) => calls.push({ input, signal, onText, done, fail })),
      },
    }
    await act(async () =>
      root.render(
        <DataProvider value={value}>
          <ElicitationCard seg={seg} conversationId="c1" />
        </DataProvider>,
      ),
    )
    return { calls, answers }
  }
  /** Clicks the button with this text. */
  const click = (key: string) =>
    act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === t(`desktop.permissions.explain.${key}`))!.click())
  const bubble = () => host.querySelector('[role="status"]')!

  /** Scenario: the text arrives in pieces, the card stays open and unanswered, and reopening does not ask again. */
  it('writes the explanation without answering the card', async () => {
    const { calls, answers } = await showWaiting()
    await click('show')
    expect(calls[0].input).toMatchObject({ conversationId: 'c1', model: 'p/m', command: 'python a.py', description: 'Leggere il file' })
    expect(bubble().textContent).toBe(t('desktop.permissions.explain.writing'))
    await act(async () => calls[0].onText('Apre il bilancio'))
    expect(bubble().textContent).toBe('Apre il bilancio')
    await act(async () => calls[0].done('Apre il bilancio e somma le voci.'))
    expect(bubble().textContent).toContain('somma le voci.')
    expect(bubble().textContent).toContain(t('desktop.permissions.explain.note'))
    expect(answers).toEqual([])
    await click('hide')
    expect(bubble().textContent).toBe('')
    await click('show')
    expect(bubble().textContent).toContain('somma le voci.')
    expect(calls).toHaveLength(1)
  })

  /** Scenario: closing the bubble stops the model, and so does the card going away; late pieces are ignored. */
  it('stops the model when it is closed or the card goes away', async () => {
    const { calls } = await showWaiting()
    await click('show')
    await click('hide')
    expect(calls[0].signal.aborted).toBe(true)
    await click('show')
    await act(async () => calls[0].onText('vecchio'))
    expect(bubble().textContent).not.toContain('vecchio')
    await act(async () => root.render(null))
    expect(calls[1].signal.aborted).toBe(true)
  })

  /** Scenario: the model fails: the reason is readable and the user can try again. */
  it('offers a retry after a failure', async () => {
    const { calls } = await showWaiting()
    await click('show')
    await act(async () => calls[0].fail(new AgentWriterError('writer_timeout')))
    expect(bubble().textContent).toContain(t('desktop.permissions.explain.errorTimeout'))
    await click('retry')
    expect(calls).toHaveLength(2)
  })

  /** Scenario: only a command has something to explain: a file request does not offer it. */
  it('is not offered for a file', async () => {
    await showWaiting({ kind: 'path', path: '/u/a.txt', access: 'read' } as Partial<PermissionRequest>)
    expect(host.textContent).not.toContain(t('desktop.permissions.explain.show'))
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

  /** Scenario: the line that stays in the chat reads like the question did. */
  it('keeps the description in the resolved line', async () => {
    await showSeg({ permission: { ...permission, description: 'Elencare i file' } }, 'partial')
    expect(host.textContent).toContain('Elencare i file')
    expect(host.textContent).not.toContain('ls -la')
  })

  /** Scenario: a card still waiting for an answer is shown in every mode, buttons included. */
  it.each(['compact', 'partial', 'full', 'hidden'] as ToolsViewMode[])('keeps a pending card visible in %s', async (mode) => {
    await showSeg({ permission, status: 'pending', choice: null, options: [{ value: 'once', label: 'Once' }] }, mode)
    expect(host.querySelector('button')).not.toBeNull()
  })
})
