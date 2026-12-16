// @vitest-environment happy-dom
/**
 * Tests of `useChatAgent` over the in-memory ports: choosing an agent in new and started chats, the default
 * agent of new chats and the fallbacks for deleted agents and failed writes.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useChatAgent, type ChatAgent } from '@/chat/useChatAgent'
import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { LOCAL_PROFILE_SLUG } from '@/data/adapters/store/profiles'
import type { ConversationSummary } from '@/domain/entities'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let data: AppData
/** Latest value returned by the hook (an object, so the probe mutates it instead of reassigning). */
const captured: { agent: ChatAgent | null } = { agent: null }
const agent = (): ChatAgent => captured.agent!

/** Runs the hook and exposes its result to the test. */
function Probe({ id, row, ready }: { id: string; row: ConversationSummary | null; ready: boolean }) {
  const value = useChatAgent(id, row, ready)
  useEffect(() => {
    captured.agent = value
  })
  return null
}

/** Open the chat `id` as `ChatView` does: its stored row (null for a new chat) is already loaded. */
async function open(id: string, ready = true) {
  const row = await data.conversations.get(id)
  await act(async () => {
    root.render(
      <DataProvider value={data}>
        <Probe key={id} id={id} row={row} ready={ready} />
      </DataProvider>,
    )
  })
}

/** Create an agent and return its slug. */
const create = async (name: string) => (await data.profiles.create({ name, description: '', instructions: '' })).slug
/** Agent stored on the chat, which is the one the next prompt runs with. */
const storedAgent = async (id: string) => (await data.conversations.get(id))?.profile_slug

beforeEach(() => {
  localStorage.clear()
  data = createAppData()
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(async () => root.unmount()))

describe('useChatAgent', () => {
  /** Scenario: fresh install, new chat → AION is in use and opening the chat stores nothing. */
  it('starts with the built-in agent', async () => {
    await open('c1')
    expect(agent().active?.slug).toBe(LOCAL_PROFILE_SLUG)
    expect(await storedAgent('c1')).toBeUndefined()
  })

  /** Scenario: the agent of a chat that already has messages is changed, as in the web chat. */
  it('changes the agent of a started chat', async () => {
    const slug = await create('Poeta')
    await data.conversations.upsertMessage('c1', { id: 'm1', role: 'user', content: 'ciao' })
    await open('c1')
    await act(async () => agent().choose(slug))
    expect(agent().active?.name).toBe('Poeta')
    expect(await storedAgent('c1')).toBe(slug)
  })

  /** Scenario: the starred agent is used here and by the next new chats, not by chats that have their own. */
  it('uses the default agent in new chats only', async () => {
    const slug = await create('Poeta')
    await data.conversations.setProfile('old', LOCAL_PROFILE_SLUG)
    await open('c1')
    await act(async () => agent().setDefault(slug))
    expect(await storedAgent('c1')).toBe(slug)

    await open('c2')
    expect(agent().active?.slug).toBe(slug)
    expect(await storedAgent('c2')).toBe(slug)

    await open('old')
    expect(agent().active?.slug).toBe(LOCAL_PROFILE_SLUG)
    expect(await storedAgent('old')).toBe(LOCAL_PROFILE_SLUG)
  })

  /** Scenario: the row could not be read; a null row must not be taken for a new chat and overwritten. */
  it('does not store the default agent while the chat is not loaded', async () => {
    const slug = await create('Poeta')
    await open('c1')
    await act(async () => agent().setDefault(slug))
    await open('c2', false)
    expect(await storedAgent('c2')).toBeUndefined()
  })

  /** Scenario: the default agent, also used by a chat, was deleted → both fall back to AION. */
  it('falls back to the built-in agent when the agent was deleted', async () => {
    const slug = await create('Poeta')
    await open('c1')
    await act(async () => agent().setDefault(slug))
    await data.profiles.delete(slug)

    await open('c2')
    expect(agent().defaultSlug).toBe(LOCAL_PROFILE_SLUG)
    expect(agent().active?.slug).toBe(LOCAL_PROFILE_SLUG)
    // The test renders one chat at a time, so reopening c1 reads the list again.
    await open('c1')
    expect(agent().active?.slug).toBe(LOCAL_PROFILE_SLUG)
  })

  /** Scenario: the choice cannot be saved → the menu shows the agent really in use, with the error. */
  it('goes back to the previous agent when saving fails', async () => {
    const slug = await create('Poeta')
    await open('c1')
    data.conversations.setProfile = async () => {
      throw new Error('disk full')
    }
    await act(async () => agent().choose(slug))
    expect(agent().active?.slug).toBe(LOCAL_PROFILE_SLUG)
    expect(agent().error).toContain('disk full')
  })
})
