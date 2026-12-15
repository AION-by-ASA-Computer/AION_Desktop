/**
 * Tests of the local backend (route table + chat stream + store) with a fake pi.
 *
 * Scenario covered: chat-ui calls the unmodified vendor HTTP client, which our fetch wrapper
 * answers locally. pi is replaced by an in-memory fake that answers commands and replays a short
 * assistant turn, so the full path (request -> SSE frames -> stored messages -> history re-read)
 * runs without Tauri.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiRecord } from '../pi/client'

/** Fake pi: records the commands it receives and lets a test push records to subscribers. */
const fake = vi.hoisted(() => {
  const subscribers = new Set<(r: PiRecord) => void>()
  const commands: Array<Record<string, unknown>> = []
  return {
    subscribers,
    commands,
    emit: (r: PiRecord) => subscribers.forEach((s) => s(r)),
  }
})

vi.mock('../pi/client', () => ({
  piClient: {
    subscribe: (h: (r: PiRecord) => void) => {
      fake.subscribers.add(h)
      return () => fake.subscribers.delete(h)
    },
    onProcessExit: () => () => {},
    send: async () => {},
    request: async (command: Record<string, unknown>) => {
      fake.commands.push(command)
      if (command.type === 'get_available_models') return { models: [{ id: 'm1', provider: 'acme', name: 'Model One' }] }
      if (command.type === 'get_state') return { model: { id: 'm1', provider: 'acme' } }
      if (command.type === 'prompt') {
        // pi answers the prompt, then streams the turn asynchronously like the real process.
        queueMicrotask(() => {
          fake.emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
          fake.emit({
            type: 'message_update',
            assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello' },
          })
          fake.emit({ type: 'agent_settled', aborted: false })
        })
      }
      return {}
    },
  },
}))

import { handleLocalRequest } from './routes'
import { resetStore } from './store'

const ORIGIN = 'http://aion-desktop-no-backend.invalid'
const call = (method: string, path: string, body?: unknown) =>
  handleLocalRequest(
    new Request(ORIGIN + path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  )

beforeEach(() => {
  resetStore()
  fake.commands.length = 0
})

describe('static routes', () => {
  it('lists the single local agent and the pi models as providers', async () => {
    expect(await (await call('GET', '/profiles')).json()).toEqual([
      { name: 'AION', slug: 'aion_std', description: 'AION Desktop' },
    ])
    const providers = await (await call('GET', '/v1/llm-providers')).json()
    expect(providers).toEqual([
      { slug: 'acme/m1', display_name: 'Model One', description: 'acme', is_default: true, enabled: true },
    ])
  })

  it('answers unknown paths with a 404 JSON the vendor callers understand', async () => {
    const res = await call('GET', '/v1/integrations/pending')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ detail: 'not_available_in_desktop' })
  })
})

describe('chat turn', () => {
  it('streams chunks as SSE, then exposes both messages through the history route', async () => {
    const res = await call('POST', '/v1/chat/stream', {
      message: 'hi',
      conversation_id: 'c1',
      user_message_id: 'u1',
      assistant_message_id: 'a1',
      llm_provider_name: 'acme/m1',
    })
    const frames = (await res.text())
      .split('\n\n')
      .filter(Boolean)
      .map((f) => JSON.parse(f.replace(/^data: /, '')) as { type: string })
    expect(frames.map((f) => f.type)).toEqual(['turn_started', 'llm_step', 'token', 'final'])

    // The new conversation got a fresh pi session, the chosen model, then the prompt.
    expect(fake.commands.map((c) => c.type)).toEqual(['new_session', 'set_model', 'prompt'])

    const history = (await (await call('GET', '/chat-ui/conversations/c1/messages')).json()) as {
      messages: Array<{ id: string; role: string; content: string }>
    }
    expect(history.messages.map((m) => [m.id, m.role, m.content])).toEqual([
      ['u1', 'user', 'hi'],
      ['a1', 'assistant', 'Hello'],
    ])

    // The sidebar lists the conversation, titled after the first user message.
    const list = (await (await call('GET', '/chat-ui/conversations?limit=80')).json()) as {
      data: Array<{ id: string; title: string }>
    }
    expect(list.data).toMatchObject([{ id: 'c1', title: 'hi' }])
  })
})
