/**
 * Integration tests of the pi `chat` port: a full turn through `createPiChat`, a simulated pi
 * (`PiTransport`) and the in-memory conversations store. No Tauri, no network, no real pi.
 *
 * The simulated pi answers commands and, when it gets `prompt`, plays back a scripted list of pi
 * records (shaped as in pi/bin/pi/docs/json.md), exactly as the real process would stream them.
 */
import { describe, expect, it, vi } from 'vitest'
import { storedContext } from '@/chat/lib/context-usage'
import type { ChatChunk } from '@/domain/sse/types'
import { createMemoryStore } from '../store/memory'
import { createPiChat, uploadAbsolutePath, withImageHint } from './chat'
import type { PiCommand, PiExit, PiRecord } from './client'
import { createPiModels } from './models'
import type { PiTransport } from './transport'

/** Simulated pi: logs commands, answers them, and plays `script` after a `prompt`. */
function fakePi(opts: { script?: PiRecord[]; disposition?: string; failPrompt?: string; hold?: boolean } = {}) {
  const records = new Set<(r: PiRecord) => void>()
  const exits = new Set<(e: PiExit) => void>()
  const sent: PiCommand[] = []
  /** Types of the commands sent with `request` (awaiting a response). */
  const requested: string[] = []
  const emit = (r: PiRecord) => records.forEach((h) => h(r))
  const client: PiTransport = {
    subscribe: (h) => (records.add(h), () => records.delete(h)),
    onProcessExit: (h) => (exits.add(h), () => exits.delete(h)),
    async request<T>(cmd: PiCommand) {
      sent.push(cmd)
      requested.push(String(cmd.type))
      if (cmd.type === 'prompt') {
        if (opts.failPrompt) throw new Error(opts.failPrompt)
        // Stream the script after the response, like pi (response first, events after).
        if (!opts.hold) queueMicrotask(() => opts.script?.forEach(emit))
        return { disposition: opts.disposition ?? 'started' } as T
      }
      return {} as T
    },
    async send(cmd) {
      sent.push(cmd)
    },
  }
  return { client, sent, requested, emit, exit: () => exits.forEach((h) => h({ code: 1 })) }
}

const assistantStart: PiRecord = { type: 'message_start', message: { role: 'assistant', content: [] } }
const delta = (text: string): PiRecord => ({
  type: 'message_update',
  assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
})
const helloTurn: PiRecord[] = [
  { type: 'agent_start' },
  assistantStart,
  delta('Hel'),
  delta('lo'),
  { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Hello' }] } },
  { type: 'agent_settled', aborted: false },
]

/** Wire a chat port to a fresh store and a simulated pi. */
function setup(piOpts?: Parameters<typeof fakePi>[0]) {
  const pi = fakePi(piOpts)
  const store = createMemoryStore()
  let n = 0
  const chat = createPiChat({
    client: pi.client,
    conversations: store.conversations,
    models: createPiModels(pi.client),
    // Keys echo back so assertions do not depend on the locale dictionaries.
    translate: (key, vars) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
    newId: () => `gen${++n}`,
  })
  return { pi, store, chat }
}

/** Drain a turn into its chunks. */
async function drain(it: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
  const out: ChatChunk[] = []
  for await (const c of it) out.push(c)
  return out
}

describe('turn persistence ordering', () => {
  /**
   * Scenario: the conversations write is slow (IPC). The stream must NOT end before the assistant
   * message is stored, otherwise the chat view's post-turn history re-read misses it.
   */
  it('closes the stream only after the assistant message write resolved', async () => {
    const pi = fakePi({ script: helloTurn })
    const store = createMemoryStore()
    let releaseWrite: () => void = () => {}
    let assistantStored = false
    const conversations = {
      updateMetadata: store.conversations.updateMetadata,
      upsertMessage: async (id: string, m: Parameters<typeof store.conversations.upsertMessage>[1]) => {
        if (m.role === 'assistant') {
          await new Promise<void>((r) => (releaseWrite = r))
          assistantStored = true
        }
        return store.conversations.upsertMessage(id, m)
      },
    }
    const chat = createPiChat({ client: pi.client, conversations, models: createPiModels(pi.client), translate: (k) => k })
    let ended = false
    const turn = drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' })).then(() => (ended = true))
    await new Promise((r) => setTimeout(r, 20))
    expect(ended).toBe(false)
    releaseWrite()
    await turn
    expect(assistantStored).toBe(true)
    expect((await store.conversations.history('c1')).map((m) => m.role)).toContain('assistant')
  })

  /** Scenario: a files adapter without `recordUpload` (shell) must not break a turn with attachments. */
  it('runs a turn with attachments when the files adapter has no recordUpload', async () => {
    const pi = fakePi({ script: helloTurn })
    const store = createMemoryStore()
    const chat = createPiChat({ client: pi.client, conversations: store.conversations, models: createPiModels(pi.client), files: {}, translate: (k) => k })
    const chunks = await drain(
      chat.runTurn({
        conversationId: 'c1',
        prompt: 'look',
        attachments: [{ relative_path: 'uploads/u/a.png' }],
        images: [{ data: 'AAAA', mimeType: 'image/png' }],
      }),
    )
    expect(chunks.at(-1)?.type).toBe('final')
  })
})

describe('context reading', () => {
  /** What the `aion-context` extension publishes. */
  const widget: PiRecord = {
    type: 'extension_ui_request',
    id: 'w1',
    method: 'setWidget',
    widgetKey: 'aion-context',
    widgetLines: [JSON.stringify({ v: 1, total: 500, window: 1000, reserve: 200, messages: 1, parts: [{ key: 'prompt', tokens: 500, items: [] }] })],
  }

  /** Scenario: the last reading is stored with the chat before the stream ends, so the meter survives a reopening. */
  it('is kept in the metadata of the chat', async () => {
    const { store, chat } = setup({ script: [widget, ...helloTurn] })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    const row = await store.conversations.get('c1')
    expect(storedContext(row?.metadata)).toMatchObject({ total: 500, maxPrompt: 1000, trigger: 800 })
  })
})

describe('full turn', () => {
  /** Scenario: the happy path — send a prompt, stream tokens, settle, and find both messages stored. */
  it('streams turn_started, tokens and final, and persists user and assistant messages', async () => {
    const { pi, store, chat } = setup({ script: helloTurn })
    const chunks = await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi', model: 'anthropic/claude-x', thinking: 'high' }))

    expect(chunks.map((c) => c.type)).toEqual(['turn_started', 'llm_step', 'token', 'token', 'final'])
    expect(chunks[0]).toMatchObject({ user_message_id: 'gen1', assistant_message_id: 'gen2' })
    // Command order: fresh session, runtime settings, then the prompt itself.
    expect(pi.sent.map((c) => c.type)).toEqual(['new_session', 'set_model', 'set_thinking_level', 'prompt'])
    expect(pi.sent[1]).toMatchObject({ provider: 'anthropic', modelId: 'claude-x' })

    const history = await store.conversations.history('c1')
    expect(history.map((m) => [m.role, m.content])).toEqual([['user', 'hi'], ['assistant', 'Hello']])
    expect(history[1].timeline?.length).toBeGreaterThan(0)
    expect((await store.conversations.get('c1'))?.title).toBe('hi')
    expect(chat.isStreaming('c1')).toBe(false)
  })

  /** Scenario: a second turn in the same conversation continues pi's session (no new_session). */
  it('only starts a new pi session when the conversation changes', async () => {
    const { pi, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'one' }))
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'two' }))
    await drain(chat.runTurn({ conversationId: 'c2', prompt: 'three' }))
    expect(pi.sent.filter((c) => c.type === 'new_session')).toHaveLength(2)
  })

  /** Scenario: the UI names the message ids itself (optimistic rendering) and they must be kept. */
  it('uses the message ids supplied by the caller', async () => {
    const { store, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c', prompt: 'q', userMessageId: 'U', assistantMessageId: 'A' }))
    expect((await store.conversations.history('c')).map((m) => m.id)).toEqual(['U', 'A'])
  })

  /** Scenario: the explicit "default model" pick must not switch models. */
  it('does not send set_model for the default-model slug', async () => {
    const { pi, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c', prompt: 'q', model: '__default__' }))
    expect(pi.sent.some((c) => c.type === 'set_model')).toBe(false)
  })
})

describe('attachments and images', () => {
  /**
   * Scenario: image attachments travel in the pi `prompt` request as `images` (type 'image'), and the
   * stored user message keeps the chips so a reopened chat still shows them.
   */
  it('forwards images to pi and persists the attachment chips', async () => {
    const { pi, store, chat } = setup({ script: helloTurn })
    const attachments = [{ relative_path: 'inline/1/a.png', original_name: 'a.png', mime: 'image/png' }]
    await drain(
      chat.runTurn({
        conversationId: 'c1',
        prompt: 'look',
        attachments,
        images: [{ data: 'QUJD', mimeType: 'image/png' }],
      }),
    )
    const prompt = pi.sent.find((c) => c.type === 'prompt') as unknown as { images?: unknown[] }
    expect(prompt.images).toEqual([{ type: 'image', data: 'QUJD', mimeType: 'image/png' }])
    const history = await store.conversations.history('c1')
    expect(history[0].attachments).toEqual(attachments)
  })

  /**
   * Scenario: a text file attachment is cited in the prompt sent to pi (path relative to the chat
   * folder, quoted) while the stored user message keeps the original text and the chip.
   */
  it('cites non-image attachments in the pi prompt but stores the original text', async () => {
    const { pi, store, chat } = setup({ script: helloTurn })
    const attachments = [
      { relative_path: 'uploads/u1/my notes.md', original_name: 'my notes.md', mime: 'text/markdown' },
      { relative_path: 'uploads/u2/a.png', original_name: 'a.png', mime: 'image/png' },
    ]
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'summarize', attachments }))
    const prompt = pi.sent.find((c) => c.type === 'prompt') as unknown as { message: string }
    expect(prompt.message).toContain('summarize')
    expect(prompt.message).toContain('- "uploads/u1/my notes.md"')
    // Images travel inline, so they are not listed for `read`.
    expect(prompt.message).not.toContain('a.png')
    const history = await store.conversations.history('c1')
    expect(history[0].content).toBe('summarize')
    expect(history[0].attachments).toEqual(attachments)
  })

  /** Scenario: absolute upload paths keep the separator style of the chat folder (Windows data dir). */
  it('builds upload paths with the separator of the chat folder', () => {
    expect(uploadAbsolutePath('/d/sessions/r', 'uploads/u/a b.md')).toBe('/d/sessions/r/uploads/u/a b.md')
    expect(uploadAbsolutePath('/d/sessions/r/', 'uploads/u/a.md')).toBe('/d/sessions/r/uploads/u/a.md')
    expect(uploadAbsolutePath('C:\\d\\sessions\\r', 'uploads/u/a.md')).toBe('C:\\d\\sessions\\r\\uploads\\u\\a.md')
  })

  /** Scenario: a text-only turn sends no `images` key at all. */
  it('omits images when there are none', async () => {
    const { pi, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'plain' }))
    const prompt = pi.sent.find((c) => c.type === 'prompt') as unknown as Record<string, unknown>
    expect('images' in prompt).toBe(false)
  })
})

describe('provider errors', () => {
  /** pi records of a turn the provider rejected with a 400 before producing anything. */
  const rejectedTurn: PiRecord[] = [
    assistantStart,
    {
      type: 'message_end',
      message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: "Client error '400 Bad Request' for url 'http://h:8000/v1/chat/completions'" },
    },
    { type: 'agent_settled', aborted: false },
  ]

  /**
   * Scenario: an image prompt rejected with 400 (model served without vision). The turn must be
   * stored with the error and the image hint, so the warning stays after the history re-read.
   */
  it('persists the error of an image turn, with the image hint', async () => {
    const { store, chat } = setup({ script: rejectedTurn })
    const chunks = await drain(
      chat.runTurn({ conversationId: 'c1', prompt: 'cosa c\'è scritto', images: [{ data: 'QUJD', mimeType: 'image/png' }] }),
    )
    const error = chunks.find((c) => c.type === 'llm_error') as { message?: string }
    expect(error.message).toContain('400 Bad Request')
    expect(error.message).toContain('desktop.chat.imageRejected')

    const history = await store.conversations.history('c1')
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant'])
    // Stored as text ("chat.error" + message), so the reply renders and is its content.
    expect(history[1].content).toContain('chat.error')
    expect(history[1].content).toContain('400 Bad Request')
    expect(history[1].content).toContain('desktop.chat.imageRejected')
    expect(history[1].timeline).toEqual([expect.objectContaining({ kind: 'text', id: 'turn_error' })])
  })

  /** Scenario: the same 400 on a text-only turn is stored as is, with no image hint. */
  it('adds no image hint to a text-only turn', async () => {
    const { store, chat } = setup({ script: rejectedTurn })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    const history = await store.conversations.history('c1')
    expect(history[1].content).toContain('400 Bad Request')
    expect(history[1].content).not.toContain('imageRejected')
  })

  /** Scenario: a turn that streamed text and then failed keeps its text, followed by the error. */
  it('appends the error after the text already streamed', async () => {
    const { store, chat } = setup({
      script: [
        assistantStart,
        delta('Partial'),
        { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Partial' }], stopReason: 'error', errorMessage: 'boom' } },
        { type: 'agent_settled', aborted: false },
      ],
    })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    const history = await store.conversations.history('c1')
    expect(history[1].content).toBe('Partial\n\nchat.error {"msg":"boom"}')
  })

  /** Scenario: only a status code of 400 triggers the hint, not other errors or other chunks. */
  it('withImageHint touches only llm_error chunks that mention a 400', () => {
    expect(withImageHint({ type: 'llm_error', message: '500 Internal' }, true, 'H')).toEqual({ type: 'llm_error', message: '500 Internal' })
    expect(withImageHint({ type: 'llm_error', message: 'port 14000 refused' }, true, 'H')).toMatchObject({ message: 'port 14000 refused' })
    expect(withImageHint({ type: 'token', content: '400' }, true, 'H')).toEqual({ type: 'token', content: '400' })
    expect(withImageHint({ type: 'llm_error', message: '400 Bad Request' }, true, 'H')).toMatchObject({ message: '400 Bad Request\nH' })
  })
})

describe('failure and edge paths', () => {
  /** Scenario: a second turn is requested while one is running; it is refused, not queued. */
  it('refuses a concurrent turn with a busy error', async () => {
    const { pi, chat } = setup({ script: helloTurn, hold: true })
    const first = chat.runTurn({ conversationId: 'c1', prompt: 'a' })
    const second = await drain(chat.runTurn({ conversationId: 'c2', prompt: 'b' }))
    expect(second.map((c) => c.type)).toEqual(['error', 'final'])
    expect(second[0]).toMatchObject({ content: 'desktop.chat.busy' })
    expect(chat.activeConversationIds()).toEqual(['c1'])
    // Finish the first turn so the test leaves no running turn behind.
    await new Promise((r) => setTimeout(r, 0))
    helloTurn.forEach(pi.emit)
    await drain(first)
  })

  /** Scenario: pi rejects the prompt (no model configured); the user sees an error, it is stored, the lock is freed. */
  it('turns a rejected prompt into llm_error + final and releases the lock', async () => {
    const { store, chat } = setup({ failPrompt: 'No model selected' })
    const chunks = await drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    expect(chunks.map((c) => c.type)).toEqual(['turn_started', 'llm_error', 'final'])
    expect(chat.isStreaming('c')).toBe(false)
    // The user message is still stored so the chat is not lost, and so is the error: an
    // assistant message whose text is the error (it would otherwise vanish on history re-read).
    const history = await store.conversations.history('c')
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(history[1].content).toContain('No model selected')
  })

  /** Scenario: an extension consumed the prompt (e.g. a slash command); no run, no agent_settled. */
  it('finishes immediately when pi reports the prompt as handled', async () => {
    const { chat } = setup({ disposition: 'handled' })
    const chunks = await drain(chat.runTurn({ conversationId: 'c', prompt: '/mcp' }))
    expect(chunks.map((c) => c.type)).toEqual(['turn_started', 'final'])
  })

  /** Scenario: pi dies mid-turn; the stream must end with an error instead of hanging. */
  it('ends the turn with a piStopped error when the pi process exits', async () => {
    const { pi, chat } = setup({ script: [assistantStart, delta('par')], hold: false })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.exit()
    const chunks = await turn
    expect(chunks.slice(-2).map((c) => c.type)).toEqual(['error', 'final'])
    expect(chunks.slice(-2)[0]).toMatchObject({ content: 'desktop.chat.piStopped' })
  })
})

describe('stop', () => {
  /** Scenario: the user presses stop; the queue is cleared first, then the run aborted. */
  it('sends clear_queue then abort, and the turn ends when pi settles', async () => {
    const { pi, store, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.emit(assistantStart)
    pi.emit(delta('partial'))
    await chat.stop()
    pi.emit({ type: 'agent_settled', aborted: true })
    const chunks = await turn
    const tail = pi.sent.map((c) => c.type).slice(-2)
    expect(tail).toEqual(['clear_queue', 'abort'])
    // No response is awaited (pi does not answer `abort`): both are plain writes.
    expect(pi.requested.filter((t) => t === 'abort' || t === 'clear_queue')).toEqual([])
    expect(chunks.map((c) => c.type)).toContain('turn_outcome')
    // The partial answer is persisted even though the turn was aborted.
    expect((await store.conversations.history('c')).at(-1)?.content).toBe('partial')
  })

  /** Scenario: pi never settles after Stop; the turn still ends after the grace period. */
  it('ends the turn locally when pi does not settle after a stop', async () => {
    vi.useFakeTimers()
    try {
      const { pi, chat } = setup({ hold: true })
      const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
      await vi.advanceTimersByTimeAsync(0)
      pi.emit(assistantStart)
      await chat.stop()
      await vi.advanceTimersByTimeAsync(5000)
      const chunks = await turn
      expect(chunks).toContainEqual(expect.objectContaining({ type: 'error', content: 'desktop.chat.stopForced' }))
      expect(chunks.at(-1)?.type).toBe('final')
    } finally {
      vi.useRealTimers()
    }
  })

  /** Scenario: the UI stops iterating (navigates away); that must abort pi, not leak the turn. */
  it('aborts pi when the consumer leaves the stream early', async () => {
    const { pi, chat } = setup({ hold: true })
    for await (const _chunk of chat.runTurn({ conversationId: 'c', prompt: 'q' })) {
      break
    }
    await new Promise((r) => setTimeout(r, 0))
    expect(pi.sent.map((c) => c.type)).toContain('abort')
  })

  /** Scenario: the caller's AbortSignal fires. */
  it('aborts pi when the AbortSignal fires', async () => {
    const { pi, chat } = setup({ hold: true })
    const ac = new AbortController()
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }, ac.signal))
    await new Promise((r) => setTimeout(r, 0))
    ac.abort()
    await new Promise((r) => setTimeout(r, 0))
    expect(pi.sent.map((c) => c.type)).toContain('abort')
    pi.emit({ type: 'agent_settled', aborted: true })
    await turn
  })
})

describe('approval cards (extension_ui_request)', () => {
  const confirmReq: PiRecord = { type: 'extension_ui_request', id: 'u1', method: 'confirm', title: 'Run?', timeout: 60000 }

  /** Scenario: the user allows a card mid-turn; pi gets the response and the card ends "answered". */
  it('forwards the answer to pi and closes the card as answered', async () => {
    const { pi, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.emit(confirmReq)
    await chat.answerElicitation('c', 'u1', { action: 'accept', choice: 'ALLOW:confirm' })
    pi.emit({ type: 'agent_settled', aborted: false })
    const chunks = await turn
    expect(pi.sent).toContainEqual({ type: 'extension_ui_response', id: 'u1', confirmed: true })
    const resolved = chunks.filter((c) => c.type === 'tool_event').map((c) => (c as { event: { status?: string } }).event.status)
    expect(resolved).toContain('answered')
    expect(resolved).not.toContain('expired')
  })

  /** Scenario: pi is gone, so the answer cannot be delivered; the UI must be told the card expired. */
  it('throws elicitation_expired when the response cannot be sent', async () => {
    const { pi, chat } = setup()
    pi.client.send = async () => {
      throw new Error('pi is not running')
    }
    await expect(chat.answerElicitation('c', 'u1', { action: 'accept', choice: 'ALLOW:confirm' })).rejects.toThrow('elicitation_expired')
  })

  /** Scenario: nobody answers; the local timer expires the card (pi never announces timeouts). */
  it('expires a card on its local timeout', async () => {
    const { pi, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.emit({ ...confirmReq, timeout: 10 })
    await new Promise((r) => setTimeout(r, 40))
    pi.emit({ type: 'agent_settled', aborted: false })
    const chunks = await turn
    const statuses = chunks.filter((c) => c.type === 'tool_event').map((c) => (c as { event: { status?: string } }).event.status)
    expect(statuses).toContain('expired')
  })
})

describe('questions of the agent (ask_user)', () => {
  const questions = [{ question: 'Format?', options: [{ label: 'PDF' }], multiSelect: false }]
  const request: PiRecord = {
    type: 'extension_ui_request',
    id: 'q1',
    method: 'input',
    title: `aion-question:${JSON.stringify({ v: 1, questions })}`,
    timeout: 300000,
  }
  const events = (chunks: { type: string }[]) =>
    chunks.filter((c) => c.type === 'tool_event').map((c) => (c as unknown as { event: Record<string, unknown> }).event)

  /** Scenario: the question becomes a card (no generic tool card), the answer reaches pi and is kept. */
  it('shows the card and forwards the answers', async () => {
    const { pi, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.emit({ type: 'tool_execution_start', toolCallId: 't', toolName: 'ask_user', args: { questions } })
    pi.emit(request)
    const answers = [{ selected: ['PDF'], text: 'A4' }]
    await chat.answerElicitation('c', 'q1', { action: 'respond', answers })
    pi.emit({ type: 'agent_settled', aborted: false })
    const evs = events(await turn)
    expect(pi.sent).toContainEqual({ type: 'extension_ui_response', id: 'q1', value: JSON.stringify({ answers }) })
    expect(evs.map((e) => e.type)).toEqual(['mcp_elicitation', 'mcp_elicitation_resolved'])
    expect(evs[0]).toMatchObject({ questions })
    expect(evs[1]).toMatchObject({ status: 'answered', answers })
  })

  /** Scenario: skipping is an answer too (not a cancelled dialog), so the agent knows it must decide. */
  it('forwards a skip', async () => {
    const { pi, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.emit(request)
    await chat.answerElicitation('c', 'q1', { action: 'skip' })
    pi.emit({ type: 'agent_settled', aborted: false })
    expect(events(await turn).at(-1)).toMatchObject({ status: 'declined' })
    expect(pi.sent).toContainEqual({ type: 'extension_ui_response', id: 'q1', value: '{"skipped":true}' })
  })

  /** Scenario: a question that cannot be read is cancelled, so the agent does not wait for nothing. */
  it('cancels an unreadable question', async () => {
    const { pi, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c', prompt: 'q' }))
    await new Promise((r) => setTimeout(r, 0))
    pi.emit({ ...request, title: 'aion-question:{' })
    pi.emit({ type: 'agent_settled', aborted: false })
    expect(events(await turn)).toEqual([])
    expect(pi.sent).toContainEqual({ type: 'extension_ui_response', id: 'q1', cancelled: true })
  })
})

describe('pi session per conversation (Phase 6)', () => {
  /** Wire a chat port that has a session sync; `log` records the order of sync calls and pi commands. */
  function withSession(opts: { failEnsure?: boolean; piOpts?: Parameters<typeof fakePi>[0] } = {}) {
    const pi = fakePi(opts.piOpts ?? { script: helloTurn })
    const store = createMemoryStore()
    const log: string[] = []
    let n = 0
    const chat = createPiChat({
      client: pi.client,
      conversations: store.conversations,
      models: createPiModels(pi.client),
      translate: (key, vars) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
      newId: () => `gen${++n}`,
      session: {
        async ensureSession(conversationId, userMessageId) {
          log.push(`ensure:${conversationId}:${userMessageId}:users=${(await store.conversations.history(conversationId)).filter((m) => m.role === 'user').length}`)
          if (opts.failEnsure) throw new Error('switch failed')
          return {
            sessionRoot: '/data/sessions/root',
            async recordEntry() {
              log.push(`record:${userMessageId}`)
            },
          }
        },
      },
    })
    return { pi, store, chat, log }
  }

  /**
   * Scenario: with a session sync pi's cwd is `workspace/`, next to `uploads/`, so uploads are cited
   * with their ABSOLUTE path under the chat folder instead of the stored relative one.
   */
  it('cites uploads by absolute path when the chat folder is known', async () => {
    const { pi, chat } = withSession()
    const attachments = [{ relative_path: 'uploads/u1/my notes.md', original_name: 'my notes.md', mime: 'text/markdown' }]
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'summarize', attachments }))
    const prompt = pi.sent.find((c) => c.type === 'prompt') as unknown as { message: string }
    expect(prompt.message).toContain('- "/data/sessions/root/uploads/u1/my notes.md"')
    expect(prompt.message).not.toContain('- "uploads/')
  })

  /**
   * Scenario: a converted document is cited through its text, with the original next to it for when it must
   * be changed; of one that could not be converted the agent knows that `read` is of no use.
   */
  it('cites the extracted text and the original of a document', async () => {
    const { pi, chat } = withSession()
    const attachments = [
      { relative_path: 'uploads/u1/a.docx', text_path: 'uploads/u1/a.docx.md' },
      { relative_path: 'uploads/u2/b.xlsx', text_error: 'unreadable' },
    ]
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'summarize', attachments }))
    const { message } = pi.sent.find((c) => c.type === 'prompt') as unknown as { message: string }
    expect(message).toContain(
      '- "/data/sessions/root/uploads/u1/a.docx.md" (text extracted from "/data/sessions/root/uploads/u1/a.docx")\n' +
        '- "/data/sessions/root/uploads/u2/b.xlsx" (binary file, its text could not be extracted)',
    )
  })

  /** Scenario: with a session sync the adapter never sends new_session; the sync runs before the prompt and sees the stored user message, and the entry is recorded when the turn settles. */
  it('delegates the session to the sync instead of new_session', async () => {
    const { pi, chat, log } = withSession()
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    expect(pi.sent.map((c) => c.type)).toEqual(['prompt'])
    // The sync ran after the user message was written (users=1) and the entry was recorded for it.
    expect(log).toEqual(['ensure:c1:gen1:users=1', 'record:gen1'])
  })

  /** Scenario: switching to another chat and back only calls the sync each time; pi commands carry no new_session. */
  it('calls the sync on every turn, whichever conversation ran last', async () => {
    const { pi, chat, log } = withSession()
    for (const c of ['c1', 'c2', 'c1']) await drain(chat.runTurn({ conversationId: c, prompt: 'x' }))
    expect(log.filter((l) => l.startsWith('ensure:')).map((l) => l.split(':')[1])).toEqual(['c1', 'c2', 'c1'])
    expect(pi.sent.some((c) => c.type === 'new_session')).toBe(false)
  })

  /** Scenario: the sync fails (pi refused to switch): the turn ends with a send-failure error and the lock is released. */
  it('reports a sync failure as a send error and releases the lock', async () => {
    const { pi, chat } = withSession({ failEnsure: true })
    const chunks = await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    expect(chunks.map((c) => c.type)).toEqual(['turn_started', 'llm_error', 'final'])
    expect(pi.sent.some((c) => c.type === 'prompt')).toBe(false)
    expect(chat.isStreaming('c1')).toBe(false)
  })

  /** Scenario: a prompt consumed by an extension ("handled") still goes through the sync and records nothing harmful. */
  it('works with handled prompts', async () => {
    const { chat, log } = withSession({ piOpts: { disposition: 'handled' } })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: '/cmd' }))
    expect(log[0]).toMatch(/^ensure:c1/)
  })
})

describe('Plan Mode commands', () => {
  /** Plan widget record as pi would emit it after a plan command. */
  const planWidget = (status: string): PiRecord => ({
    type: 'extension_ui_request',
    id: 'w',
    method: 'setWidget',
    widgetKey: 'aion-plan',
    widgetLines: [JSON.stringify({ v: 1, mode: 'plan', status, steps: [{ step: 1, text: 'a', completed: false }], revision: 2, markdown: '1. a' })],
  })
  const prompts = (pi: ReturnType<typeof fakePi>) => pi.sent.filter((c) => c.type === 'prompt').map((c) => String(c.message))

  /** Scenario: the Piano chip sends `/aion-plan mode plan` before the real prompt, after model settings. */
  it('sends the mode command before the prompt', async () => {
    const { pi, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi', thinking: 'high', agentMode: 'plan' }))
    expect(pi.sent.map((c) => c.type)).toEqual(['new_session', 'set_thinking_level', 'prompt', 'prompt'])
    expect(prompts(pi)).toEqual(['/aion-plan mode plan', 'hi'])
  })

  /** Scenario: "Esegui" sends the approved steps (one-line JSON, text only) and no separate mode command. */
  it('sends the execute command with the approved steps', async () => {
    const { pi, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'go', agentMode: 'plan', planExecute: [{ text: 'a\nb' }, { text: 'c' }] }))
    const [first, second] = prompts(pi)
    expect(first).toBe('/aion-plan execute [{"text":"a\\nb"},{"text":"c"}]')
    expect(first).not.toContain('\n')
    expect(second).toBe('go')
  })

  /** Scenario: no mode/plan input sends no plan command at all. */
  it('sends no plan command by default', async () => {
    const { pi, chat } = setup({ script: helloTurn })
    await drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    expect(prompts(pi)).toEqual(['hi'])
  })

  /** Scenario: a manual edit outside a turn sends `update` and returns the republished plan chunks. */
  it('planCommand update sends the command and returns the plan chunks', async () => {
    const { pi, chat } = setup()
    const origRequest = pi.client.request.bind(pi.client)
    pi.client.request = async <T,>(cmd: PiCommand) => {
      const res = await origRequest<T>(cmd)
      if (cmd.type === 'prompt') pi.emit(planWidget('review'))
      return res
    }
    const chunks = await chat.planCommand('c1', { type: 'update', steps: [{ text: 'a' }] })
    expect(prompts(pi)).toEqual(['/aion-plan update [{"text":"a"}]'])
    expect(chunks.map((c) => c.type)).toEqual(['orchestration_plan_pending', 'plan_execution'])
  })

  /** Scenario: discard sends `/aion-plan discard`; a cleared widget returns status none. */
  it('planCommand discard returns the cleared state', async () => {
    const { pi, chat } = setup()
    const origRequest = pi.client.request.bind(pi.client)
    pi.client.request = async <T,>(cmd: PiCommand) => {
      const res = await origRequest<T>(cmd)
      if (cmd.type === 'prompt') pi.emit({ type: 'extension_ui_request', id: 'w', method: 'setWidget', widgetKey: 'aion-plan' })
      return res
    }
    const chunks = await chat.planCommand('c1', { type: 'discard' })
    expect(prompts(pi)).toEqual(['/aion-plan discard'])
    expect(chunks).toEqual([{ type: 'plan_execution', mode: 'normal', status: 'none', steps: [], revision: 0 }])
  })

  /** Scenario: a command while a turn is running is refused (single pi session). */
  it('planCommand is refused while a turn is active', async () => {
    const { pi, chat } = setup({ hold: true })
    const turn = drain(chat.runTurn({ conversationId: 'c1', prompt: 'hi' }))
    await new Promise((r) => setTimeout(r, 10))
    await expect(chat.planCommand('c1', { type: 'discard' })).rejects.toThrow('plan_busy')
    pi.emit({ type: 'agent_settled', aborted: false })
    await turn
  })
})
