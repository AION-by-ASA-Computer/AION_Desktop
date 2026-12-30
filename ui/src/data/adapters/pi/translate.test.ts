/**
 * Tests of the pi -> chat-ui chunk translator.
 *
 * Each test feeds records shaped as in pi/bin/pi/docs/json.md and rpc-extension-ui.md (hand-written
 * until real recordings are added under fixtures/) and checks the chunks, replies and settled flag.
 * Final assertions run the chunks through chat-ui's real `reduceChunk` to prove the end result
 * (segments) is what the timeline renders.
 */
import { t } from '@/i18n/i18n-store'
import { describe, expect, it, vi } from 'vitest'
import fixture from './__fixtures__/write-edit-run.json'
import { newTurn, reduceChunk } from '@/domain/sse/reducer'
import type { ChatChunk } from '@/domain/sse/types'
import type { PiRecord } from './client'
import { buildUiResponse, createTranslator, parseChoice } from './translate'

/** Run a list of records through a fresh translator, collecting everything it produced. */
function run(records: PiRecord[]) {
  const t = createTranslator()
  const chunks: ChatChunk[] = []
  const replies: unknown[] = []
  let settled = false
  for (const r of records) {
    const res = t.push(r)
    chunks.push(...res.chunks)
    replies.push(...res.replies)
    settled ||= res.settled
  }
  return { chunks, replies, settled, state: chunks.reduce(reduceChunk, newTurn()) }
}

const assistantStart: PiRecord = { type: 'message_start', message: { role: 'assistant', content: [] } }
const delta = (text: string): PiRecord => ({
  type: 'message_update',
  assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
})

describe('plain streamed answer', () => {
  it('turns text deltas into tokens and closes the turn at agent_settled', () => {
    const { chunks, settled, state } = run([
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'user', content: 'hi' } },
      assistantStart,
      delta('Hel'),
      delta('lo'),
      { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Hello' }] } },
      { type: 'agent_settled', aborted: false },
    ])
    expect(chunks.map((c) => c.type)).toEqual(['llm_step', 'token', 'token', 'final'])
    expect(settled).toBe(true)
    expect(state.assistantContent).toBe('Hello')
    expect(state.finalReceived).toBe(true)
  })

  it('does not duplicate text already streamed when message_end repeats it', () => {
    const { state } = run([
      assistantStart,
      delta('Hi'),
      { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Hi' }] } },
    ])
    expect(state.assistantContent).toBe('Hi')
  })

  it('falls back to message_end content for providers that do not stream', () => {
    const { state } = run([
      assistantStart,
      { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'All at once' }] } },
    ])
    expect(state.assistantContent).toBe('All at once')
  })
})

describe('reasoning and steps', () => {
  it('maps thinking deltas to reasoning segments and counts one step per assistant message', () => {
    const { state } = run([
      assistantStart,
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'hmm' } },
      { type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [] } },
      assistantStart,
      delta('done'),
    ])
    expect(state.segments.map((s) => s.kind)).toEqual(['reasoning', 'text'])
    expect(state.llmStep).toBe(2)
  })
})

describe('tools', () => {
  it('shows a running tool card then completes it with the text result', () => {
    const { state } = run([
      { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'read', args: { path: 'a.txt' } },
      { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'read', isError: false, result: { content: [{ type: 'text', text: 'file body' }] } },
    ])
    const tool = state.segments.find((s) => s.kind === 'tool')
    expect(tool).toMatchObject({ id: 'c1', name: 'read', status: 'done', output: 'file body' })
  })

  it('marks the tool card as failed when pi reports isError', () => {
    const { state } = run([
      { type: 'tool_execution_start', toolCallId: 'c2', toolName: 'bash', args: {} },
      { type: 'tool_execution_end', toolCallId: 'c2', toolName: 'bash', isError: true, result: { content: [{ type: 'text', text: 'boom' }] } },
    ])
    expect(state.segments.find((s) => s.kind === 'tool')).toMatchObject({ status: 'error' })
  })
})

describe('errors and outcomes', () => {
  it('reports a provider failure (stopReason error) as a stream error', () => {
    const { state } = run([
      assistantStart,
      { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '401 invalid x-api-key', content: [] } },
    ])
    expect(state.error).toBe('401 invalid x-api-key')
  })

  it('adds an outcome notice when the run was aborted', () => {
    const { chunks, settled } = run([{ type: 'agent_settled', aborted: true }])
    expect(chunks.map((c) => c.type)).toEqual(['turn_outcome', 'final'])
    expect(settled).toBe(true)
  })

  it('shows retries as a status line and compaction as a flag', () => {
    const { state, chunks } = run([
      { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: '529 overloaded' },
      { type: 'compaction_start', reason: 'threshold' },
    ])
    expect(state.segments[0]).toMatchObject({ kind: 'status' })
    expect(chunks[1]).toMatchObject({ type: 'context_compacting', active: true })
  })
})

describe('extension approvals', () => {
  const confirmReq: PiRecord = { type: 'extension_ui_request', id: 'u1', method: 'confirm', title: 'Clear session?', message: 'All messages will be lost.', timeout: 5000 }

  it('turns a confirm request into a pending approval card with encoded choices', () => {
    const { state } = run([confirmReq])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    expect(card).toMatchObject({ id: 'u1', status: 'pending', title: 'Clear session?' })
    expect(card && card.kind === 'elicitation' && card.options.map((o) => o.value)).toEqual(['ALLOW:confirm', 'DENY:confirm'])
  })

  it('expires cards still open when the run settles', () => {
    const { state } = run([confirmReq, { type: 'agent_settled', aborted: false }])
    expect(state.segments.find((s) => s.kind === 'elicitation')).toMatchObject({ status: 'expired' })
  })

  it('encodes select options so refusing ones read as denied', () => {
    const { state } = run([{ type: 'extension_ui_request', id: 'u2', method: 'select', title: 'Run?', options: ['Allow', 'Block'] }])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    expect(card && card.kind === 'elicitation' && card.options.map((o) => o.value)).toEqual(['ALLOW:select:Allow', 'DENY:select:Block'])
  })

  /** A question of the aion-permissions extension about `details`, offering `options` (by default, its own). */
  const ask = (details: Record<string, unknown>, options = details.options) => ({
    type: 'extension_ui_request',
    id: 'p1',
    method: 'select',
    title: `aion-permission:${JSON.stringify({ warnings: [], ...details })}`,
    options,
  })

  /** Scenario: a command asks for approval; the card holds it whole, with translated labels, and the values stay the codes the shell compares. */
  it('turns a permission question into a card with the whole command', () => {
    const command = `curl https://example.com/${'a'.repeat(5000)}`
    const { state, replies } = run([ask({ kind: 'command', tool: 'bash', command, warnings: ['network'], options: ['once', 'chat_command', 'deny'] })])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    if (!card || card.kind !== 'elicitation') throw new Error('no card')
    expect(replies).toEqual([])
    expect(card.permission).toMatchObject({ kind: 'command', command, warnings: ['network'] })
    expect(card.options.map((o) => o.value)).toEqual(['ALLOW:select:once', 'ALLOW:select:chat_command', 'DENY:select:deny'])
    expect(card.options.map((o) => o.label)).toEqual(['once', 'chat_command', 'deny'].map((o) => t(`desktop.permissions.choices.${o}`)))
  })

  /** Scenario: a request to install Python packages becomes a card listing them, offering only "once" and "deny". */
  it('turns a package installation into a card with the packages', () => {
    const { state } = run([ask({ kind: 'packages', tool: 'sandbox_install', packages: ['seaborn', 'reportlab>=4'], warnings: ['network'], options: ['once', 'deny'] })])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    if (!card || card.kind !== 'elicitation') throw new Error('no card')
    expect(card.permission).toMatchObject({ kind: 'packages', packages: ['seaborn', 'reportlab>=4'] })
    expect(card.options.map((o) => o.value)).toEqual(['ALLOW:select:once', 'DENY:select:deny'])
  })

  /** Scenario: `apply_file` becomes a card whose "once" button says it replaces the file with a backup. */
  it('turns a document replacement into a card with replace / copy / refuse', () => {
    const request = { kind: 'apply', tool: 'apply_file', access: 'write', path: 'C:/Users/me/Offerta.docx', source: 'out.docx', summary: 'Prezzi', warnings: [], options: ['once', 'copy', 'deny'] }
    const { state } = run([ask(request)])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    if (!card || card.kind !== 'elicitation') throw new Error('no card')
    expect(card.permission).toMatchObject({ kind: 'apply', source: 'out.docx', summary: 'Prezzi' })
    expect(card.options.map((o) => o.label)).toEqual(['replace', 'copy', 'deny'].map((o) => t(`desktop.permissions.choices.${o}`)))
    expect(card.options.map((o) => o.value)).toEqual(['ALLOW:select:once', 'ALLOW:select:copy', 'DENY:select:deny'])
  })

  /** Scenario: a file open in Word becomes a card offering retry, copy and refuse. */
  it('turns a locked document into a retry card', () => {
    const { state } = run([ask({ kind: 'locked', tool: 'apply_file', path: 'C:/Users/me/Offerta.docx', warnings: [], options: ['retry', 'copy', 'deny'] })])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    if (!card || card.kind !== 'elicitation') throw new Error('no card')
    expect(card.options.map((o) => o.value)).toEqual(['ALLOW:select:retry', 'ALLOW:select:copy', 'DENY:select:deny'])
  })

  /** Scenario: the button that enables a folder names it, for paths of every system. */
  it.each(['/Users/me/Progetti', 'C:\\Users\\me\\Progetti'])('names the folder %s in its button', (folder) => {
    const { state } = run([ask({ kind: 'path', tool: 'read', access: 'read', path: `${folder}/a.txt`, folder, options: ['once', 'chat_file', 'chat_folder', 'deny'] })])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    expect(card && card.kind === 'elicitation' && card.options[2].label).toBe(t('desktop.permissions.choices.chat_folder', { folder: 'Progetti' }))
  })

  /** Scenario: a question that cannot be shown faithfully is refused, never shown in part. */
  it.each([
    ['broken JSON', { ...ask({ kind: 'command', options: ['once'] }), title: 'aion-permission:{oops' }],
    ['unknown kind', ask({ kind: 'other', tool: 'x', options: ['once', 'deny'] })],
    ['missing command', ask({ kind: 'command', tool: 'bash', options: ['once', 'deny'] })],
    ['a description that is not text', ask({ kind: 'command', tool: 'bash', command: 'ls', description: {}, options: ['once', 'deny'] })],
    ['no packages', ask({ kind: 'packages', tool: 'sandbox_install', packages: [], options: ['once', 'deny'] })],
    ['packages that are not text', ask({ kind: 'packages', tool: 'sandbox_install', packages: [1], options: ['once', 'deny'] })],
    ['a replacement without its source', ask({ kind: 'apply', tool: 'apply_file', path: '/u/a.docx', warnings: [], options: ['once', 'deny'] })],
    ['unknown choice', ask({ kind: 'command', tool: 'bash', command: 'ls', options: ['forever', 'deny'] })],
    ['options that differ from the described ones', ask({ kind: 'command', tool: 'bash', command: 'ls', options: ['once', 'deny'] }, ['chat_command', 'deny'])],
  ])('refuses a permission question with %s', (_case, request) => {
    const { chunks, replies } = run([request as Parameters<typeof run>[0][number]])
    expect(chunks).toEqual([])
    expect(replies).toEqual([{ type: 'extension_ui_response', id: 'p1', cancelled: true }])
  })

  /** Scenario: a question of another extension stays a plain card. */
  it('leaves other select questions alone', () => {
    const { state } = run([{ type: 'extension_ui_request', id: 'm2', method: 'select', title: 'Run wipe on srv?\n{}', options: ['Yes', 'No'] }])
    const card = state.segments.find((s) => s.kind === 'elicitation')
    expect(card).toMatchObject({ server: 'pi', toolName: '' })
    expect(card).not.toHaveProperty('permission')
  })

  it('cancels unsupported dialogs (input) instead of leaving pi waiting', () => {
    const { replies, chunks } = run([{ type: 'extension_ui_request', id: 'u3', method: 'input', title: 'Value?' }])
    expect(chunks).toEqual([])
    expect(replies).toEqual([{ type: 'extension_ui_response', id: 'u3', cancelled: true }])
  })

  it('shows notify requests as a status line', () => {
    const { state } = run([{ type: 'extension_ui_request', id: 'u4', method: 'notify', message: 'Blocked', notifyType: 'warning' }])
    expect(state.segments[0]).toMatchObject({ kind: 'status', content: 'Blocked' })
  })

  it('builds the pi response for each kind of answer', () => {
    expect(buildUiResponse('a', parseChoice('ALLOW:confirm'))).toEqual({ type: 'extension_ui_response', id: 'a', confirmed: true })
    expect(buildUiResponse('a', parseChoice('DENY:confirm'))).toEqual({ type: 'extension_ui_response', id: 'a', confirmed: false })
    expect(buildUiResponse('a', parseChoice('ALLOW:select:Yes: really'))).toEqual({ type: 'extension_ui_response', id: 'a', value: 'Yes: really' })
    expect(buildUiResponse('a', parseChoice('DENY:select:Block'))).toEqual({ type: 'extension_ui_response', id: 'a', cancelled: true })
    expect(buildUiResponse('a', null)).toEqual({ type: 'extension_ui_response', id: 'a', cancelled: true })
  })
})

describe('Translator.answer / expire (cards closed from the UI side)', () => {
  /** Scenario: the user clicks Allow; the card must end "answered", not "expired" at agent_settled. */
  it('closes an answered card as answered and does not expire it again at the end of the run', () => {
    const t = createTranslator()
    const chunks: ChatChunk[] = []
    chunks.push(...t.push({ type: 'extension_ui_request', id: 'c1', method: 'confirm', title: 'Run?' }).chunks)
    const answered = t.answer('c1', 'ALLOW:confirm')
    expect(answered).toEqual({ type: 'tool_event', event: { type: 'mcp_elicitation_resolved', id: 'c1', status: 'answered', choice: 'ALLOW:confirm' } })
    chunks.push(answered!)
    chunks.push(...t.push({ type: 'agent_settled', aborted: false }).chunks)
    const expired = chunks.some((c) => {
      const ev = (c as { event?: { type?: string; status?: string } }).event
      return ev?.type === 'mcp_elicitation_resolved' && ev.status === 'expired'
    })
    expect(expired).toBe(false)
    const card = chunks.reduce(reduceChunk, newTurn()).segments.find((s) => s.kind === 'elicitation')
    expect(card).toMatchObject({ status: 'answered' })
  })

  /** Scenario: the client-side timer fires for a card that is still open. */
  it('expires an open card once and ignores a second expire or an unknown id', () => {
    const t = createTranslator()
    t.push({ type: 'extension_ui_request', id: 'c2', method: 'confirm', title: 'Run?' })
    expect(t.expire('c2')).toMatchObject({ event: { type: 'mcp_elicitation_resolved', id: 'c2', status: 'expired' } })
    expect(t.expire('c2')).toBeNull()
    expect(t.expire('nope')).toBeNull()
  })

  /** Scenario: an answer arrives for a card that already timed out. */
  it('returns null when answering a card that is no longer open', () => {
    const t = createTranslator()
    expect(t.answer('gone', 'ALLOW:confirm')).toBeNull()
  })
})

/**
 * Phase 5, Traccia A / T3: successful pi `write`/`edit` calls must become timeline artifacts
 * (docs/piano-fase-5-dock.md). pi's write/edit `execute()` ignores `_onUpdate` (verified against
 * the pinned binary), so the translator emits start+content+end together at tool_execution_end —
 * these tests pin exactly that contract, including "no artifact for failed tools".
 */
describe('write/edit artifact synthesis (dock, Phase 5)', () => {
  const writeStart: PiRecord = {
    type: 'tool_execution_start',
    toolCallId: 'w1',
    toolName: 'write',
    args: { path: 'hello.md', content: '# Hello\n' },
  }
  const writeEnd = (isError = false): PiRecord => ({
    type: 'tool_execution_end',
    toolCallId: 'w1',
    toolName: 'write',
    isError,
    result: { content: [{ type: 'text', text: isError ? 'ENOENT: no such file' : 'Successfully wrote 8 bytes to hello.md' }] },
  })

  /** Scenario: a successful `write` produces one completed artifact with a workspace path. */
  it('synthesizes a completed artifact after a successful write', () => {
    const { chunks, state } = run([assistantStart, writeStart, writeEnd()])
    // message_start(assistant) opens an agent step, then the two tool events, then the artifact triple.
    expect(chunks.map((c) => c.type)).toEqual([
      'llm_step',
      'tool_event',
      'tool_event',
      'artifact_start',
      'artifact_content',
      'artifact_end',
    ])
    expect(chunks[3]).toMatchObject({ artifact: { identifier: 'w1', title: 'hello.md', type: 'md' } })
    expect(chunks[4]).toMatchObject({ artifact_id: 'w1', content: '# Hello\n' })
    expect(chunks[5]).toMatchObject({ artifact: { identifier: 'w1', path: 'workspace/hello.md', version: 1 } })
    const seg = state.segments.find((s) => s.kind === 'artifact')
    expect(seg).toMatchObject({ id: 'w1', savedPath: 'workspace/hello.md', buffer: '# Hello\n' })
  })

  /** Scenario: the tool fails — no artifact may leak into the timeline (acceptance of T3). */
  it('emits no artifact when the write fails', () => {
    const { chunks, state } = run([assistantStart, writeStart, writeEnd(true)])
    expect(chunks.some((c) => c.type.startsWith('artifact'))).toBe(false)
    expect(state.segments.some((s) => s.kind === 'artifact')).toBe(false)
  })

  /** Scenario: `edit` has no content in args — the artifact is born path-only (Phase 6 serves bytes). */
  it('synthesizes a path-only artifact for a successful edit', () => {
    const { chunks } = run([
      assistantStart,
      { type: 'tool_execution_start', toolCallId: 'e1', toolName: 'edit', args: { path: 'notes/a.md', edits: [] } },
      { type: 'tool_execution_end', toolCallId: 'e1', toolName: 'edit', isError: false, result: { content: [{ type: 'text', text: 'ok' }] } },
    ])
    expect(chunks.some((c) => c.type === 'artifact_content')).toBe(false)
    const start = chunks.find((c) => c.type === 'artifact_start')! as { artifact?: Record<string, unknown> }
    const end = chunks.find((c) => c.type === 'artifact_end')! as { artifact?: Record<string, unknown> }
    expect(start.artifact?.path).toBeUndefined()
    expect(start.artifact?.title).toBe('a.md')
    expect(end.artifact).toMatchObject({ path: 'workspace/notes/a.md' })
  })

  /** Scenario: absolute or traversal paths never become artifacts (files-port contract). */
  it('drops artifacts for absolute or ..-traversing paths', () => {
    for (const path of ['/etc/passwd', '../../outside.md', 'a/../../b.md']) {
      const { chunks } = run([
        assistantStart,
        { type: 'tool_execution_start', toolCallId: 'x', toolName: 'write', args: { path, content: 'x' } },
        { type: 'tool_execution_end', toolCallId: 'x', toolName: 'write', isError: false, result: { content: [] } },
      ])
      expect(chunks.some((c) => c.type === 'artifact_start')).toBe(false)
    }
  })

  /**
   * Scenario: playback of the recorded write+edit run (fixture) — two tool cards and one artifact
   * per successful call, both pointing at the same normalized workspace path.
   */
  it('plays the write+edit fixture end to end', () => {
    const { chunks, state } = run(fixture.records as unknown as PiRecord[])
    expect(settledOf(chunks)).toBe(true)
    expect(chunks.filter((c) => c.type === 'artifact_start')).toHaveLength(2)
    const paths = chunks
      .filter((c) => c.type === 'artifact_end')
      .map((c) => (c as { artifact?: { path?: string } }).artifact?.path)
    expect(paths).toEqual(['workspace/hello.md', 'workspace/hello.md'])
    const tools = state.segments.filter((s) => s.kind === 'tool')
    expect(tools.map((s) => (s as { name: string }).name)).toEqual(['write', 'edit'])
    expect(state.segments.filter((s) => s.kind === 'artifact')).toHaveLength(2)
    // Both assistant messages contribute their text to the turn (reducer concatenates segments).
    expect(state.assistantContent).toBe('Creo il file.Fatto: hello.md scritto e corretto.')
  })
})

function settledOf(chunks: ChatChunk[]): boolean {
  return chunks.some((c) => c.type === 'final')
}

describe('aion-plan widget (Plan Mode)', () => {
  const steps = [
    { step: 1, text: 'Read the code', completed: false },
    { step: 2, text: 'Write the fix', completed: false },
  ]
  /** Build the `setWidget` record the aion-plan extension publishes. */
  const widget = (payload: unknown): PiRecord => ({
    type: 'extension_ui_request',
    id: 'w1',
    method: 'setWidget',
    widgetKey: 'aion-plan',
    widgetLines: [typeof payload === 'string' ? payload : JSON.stringify(payload)],
  })
  const snapshot = (over: Record<string, unknown>) => ({
    v: 1, mode: 'plan', status: 'review', steps, revision: 1, markdown: '1. Read the code\n2. Write the fix', ...over,
  })

  /** Scenario: a draft plan awaiting review feeds the existing plan dock event and the new snapshot. */
  it('emits orchestration_plan_pending and plan_execution for status review', () => {
    const { chunks, state } = run([widget(snapshot({}))])
    expect(chunks.map((c) => c.type)).toEqual(['orchestration_plan_pending', 'plan_execution'])
    expect(chunks[0]).toMatchObject({
      plan_id: 'pi-plan',
      revision: 1,
      plan_markdown: '1. Read the code\n2. Write the fix',
      plan: { tasks: [{ id: 'step-1', title: 'Read the code' }, { id: 'step-2', title: 'Write the fix' }] },
    })
    expect(state.planState).toMatchObject({ mode: 'plan', status: 'review', revision: 1 })
    expect(state.lastPlanEvent).toMatchObject({ plan_id: 'pi-plan' })
  })

  /** Scenario: progress while executing yields only plan_execution (no new review card). */
  it('emits only plan_execution with the completed flags while executing', () => {
    const done = [{ ...steps[0], completed: true }, steps[1]]
    const { chunks, state } = run([widget(snapshot({ mode: 'execute', status: 'executing', steps: done, revision: 2 }))])
    expect(chunks.map((c) => c.type)).toEqual(['plan_execution'])
    expect(state.planState?.steps.map((s) => s.completed)).toEqual([true, false])
  })

  /** Scenario: the final snapshot (mode normal, status done) is passed through. */
  it('emits plan_execution for status done', () => {
    const all = steps.map((s) => ({ ...s, completed: true }))
    const { state } = run([widget(snapshot({ mode: 'normal', status: 'done', steps: all, revision: 3 }))])
    expect(state.planState).toMatchObject({ mode: 'normal', status: 'done', revision: 3 })
  })

  /** Scenario: widgetLines missing means the extension cleared the plan: planState goes back to null. */
  it('clears the plan state when widgetLines is missing', () => {
    const { chunks, state } = run([
      widget(snapshot({})),
      { type: 'extension_ui_request', id: 'w2', method: 'setWidget', widgetKey: 'aion-plan' },
    ])
    expect(chunks.at(-1)).toMatchObject({ type: 'plan_execution', status: 'none', steps: [] })
    expect(state.planState).toBeNull()
  })

  /** Scenario: a malformed widget must not throw nor change state; it only warns. */
  it('warns and ignores invalid JSON or an unknown contract', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { chunks } = run([widget('{not json'), widget({ v: 2, mode: 'plan', status: 'review', steps: [] })])
    expect(chunks).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  /** Scenario: widgets of other extensions stay ignored. */
  it('ignores widgets with another key', () => {
    const { chunks } = run([{ type: 'extension_ui_request', id: 'w3', method: 'setWidget', widgetKey: 'other', widgetLines: ['x'] }])
    expect(chunks).toEqual([])
  })
})

/** Scenario: the `render_chart` tool result becomes a `chart` event the reducer turns into an inline chart segment. */
describe('render_chart tool (inline charts)', () => {
  const chart = { query: 'Sales', chart_kind: 'bar', x_key: 'q', stacked: false, legend_off: false, data: [{ q: 'Q1', v: 3 }] }
  const end = (isError: boolean): PiRecord => ({
    type: 'tool_execution_end',
    toolCallId: 'ch1',
    toolName: 'render_chart',
    isError,
    result: { content: [{ type: 'text', text: 'shown' }], details: isError ? {} : { chart } },
  })

  it('emits a chart segment after a successful call', () => {
    const { state } = run([{ type: 'tool_execution_start', toolCallId: 'ch1', toolName: 'render_chart', args: {} }, end(false)])
    expect(state.segments.find((s) => s.kind === 'chart')).toMatchObject({ id: 'ch1', chart })
  })

  it('emits no chart when the call failed', () => {
    const { state } = run([{ type: 'tool_execution_start', toolCallId: 'ch1', toolName: 'render_chart', args: {} }, end(true)])
    expect(state.segments.some((s) => s.kind === 'chart')).toBe(false)
  })
})

describe('context widget', () => {
  const widget = (body: unknown) => ({
    type: 'extension_ui_request',
    id: 'w1',
    method: 'setWidget',
    widgetKey: 'aion-context',
    widgetLines: [typeof body === 'string' ? body : JSON.stringify(body)],
  })
  const payload = {
    v: 1,
    total: 40,
    window: 100,
    reserve: 16,
    messages: 2,
    parts: [{ key: 'tools', tokens: 40, items: [{ key: 'bash', tokens: 40 }] }, { key: 'broken' }],
  }

  /** Scenario: a reading reaches the turn state, without its malformed parts. */
  it('becomes the context reading of the turn', () => {
    expect(run([widget(payload)]).state.contextBudget).toEqual({
      total: 40,
      maxPrompt: 100,
      trigger: 84,
      messageCount: 2,
      parts: [{ key: 'tools', tokens: 40, items: [{ key: 'bash', tokens: 40 }] }],
    })
  })

  /** Scenario: a damaged record, or one of another version, must not wipe the reading already shown. */
  it('keeps the previous reading when the record cannot be read', () => {
    const { state } = run([widget(payload), widget('{'), widget({ ...payload, v: 2, total: 1 }), widget({ ...payload, window: 0 })])
    expect(state.contextBudget?.total).toBe(40)
  })
})
