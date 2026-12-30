/**
 * Unit tests for `describeContext` (pi/extensions/aion-context-utils.ts): how the messages of a model
 * request are split into the groups of the context meter. Each test states the scenario it covers.
 */
import { describe, expect, it } from 'vitest'
import { describeContext, type ContextMessage, type ContextPayload } from '../../../pi/extensions/aion-context-utils'

/** Text of about `n` tokens at the estimate of four characters each. */
const text = (n: number) => 'x'.repeat(n * 4)

const group = (p: ContextPayload, key: string) => p.parts.find((part) => part.key === key)
const item = (p: ContextPayload, key: string, name: string) => group(p, key)?.items.find((i) => i.key === name)?.tokens

const system = (sections: Record<string, string | null>, more: Partial<ContextMessage> = {}): ContextMessage => ({
  role: 'system',
  content: '',
  sections,
  ...more,
})
const call = (id: string, name: string, args: unknown): ContextMessage => ({
  role: 'assistant',
  content: [{ type: 'toolCall', id, name, arguments: args }],
})
const result = (id: string, toolName: string, body: string): ContextMessage => ({
  role: 'toolResult',
  toolCallId: id,
  toolName,
  content: [{ type: 'text', text: body }],
})

describe('describeContext', () => {
  it('separates the instructions, the plugins and the conversation', () => {
    const p = describeContext(
      [
        system({ preamble: text(100), agent_instructions: text(50), skills: text(30) }),
        { role: 'user', content: [{ type: 'text', text: text(20) }] },
        { role: 'assistant', content: [{ type: 'thinking', thinking: text(5) }, { type: 'text', text: text(10) }] },
      ],
      null,
      1000,
    )
    expect(p).toMatchObject({ total: 215, window: 1000, messages: 2 })
    expect(p.parts.map((x) => x.key)).toEqual(['prompt', 'plugins', 'messages'])
    expect(item(p, 'prompt', 'agent')).toBe(50)
    expect(item(p, 'plugins', 'skills')).toBe(30)
    expect(group(p, 'messages')?.items).toEqual([
      { key: 'user', tokens: 20 },
      { key: 'assistant', tokens: 10 },
      { key: 'reasoning', tokens: 5 },
    ])
  })

  it('counts only the last version of a section, and drops removed sections and tools', () => {
    const p = describeContext(
      [
        system({ agent_instructions: text(500), side_thread: text(40) }, { toolsAdded: [{ name: 'mcp__gmail__send' }, { name: 'read' }] }),
        system({ agent_instructions: text(10), side_thread: null }, { toolsRemoved: [{ name: 'mcp__gmail__send' }] }),
      ],
      null,
      1000,
    )
    expect(item(p, 'prompt', 'agent')).toBe(10)
    expect(item(p, 'prompt', 'thread')).toBeUndefined()
    expect(item(p, 'prompt', 'core_tools')).toBeGreaterThan(0)
    expect(group(p, 'plugins')).toBeUndefined()
  })

  it('counts the tools a plugin declares under its server', () => {
    const p = describeContext([system({}, { toolsAdded: [{ name: 'mcp__plugin_acme_db__run_query' }, { name: 'mcp__plugin_acme_db__list' }] })], null, 1000)
    expect(group(p, 'plugins')?.items.map((i) => i.key)).toEqual(['mcp:plugin_acme_db'])
  })

  it('adds a result to the tool that produced it, and a skill that was opened to the plugins', () => {
    const p = describeContext(
      [
        call('a', 'bash', { command: 'ls' }),
        result('a', 'bash', text(200)),
        call('b', 'read', { path: 'C:\\plugins\\skills\\xlsx\\SKILL.md' }),
        result('b', 'read', text(300)),
        call('c', 'read', { path: 'notes.md' }),
        result('c', 'read', text(50)),
      ],
      null,
      10_000,
    )
    expect(group(p, 'tools')?.items.map((i) => i.key)).toEqual(['bash', 'read'])
    expect(item(p, 'tools', 'bash')).toBeGreaterThanOrEqual(200)
    expect(item(p, 'plugins', 'skill:xlsx')).toBeGreaterThanOrEqual(300)
  })

  it('scales the estimate to the total measured by the model', () => {
    const p = describeContext([system({ preamble: text(100) }), { role: 'user', content: text(300) }], 800, 1000)
    expect(p.total).toBe(800)
    expect(group(p, 'prompt')?.tokens).toBe(200)
    expect(group(p, 'messages')?.tokens).toBe(600)
  })

  it('shows the summary that replaced the older messages', () => {
    const p = describeContext([{ role: 'compactionSummary', summary: text(70) }, { role: 'user', content: text(5) }], null, 1000)
    expect(group(p, 'summary')?.tokens).toBe(70)
  })

  it('keeps the largest entries and adds up the rest', () => {
    const messages = Array.from({ length: 20 }, (_, i) => result(`t${i}`, `tool${i}`, text(100 - i)))
    const tools = group(describeContext(messages, null, 10_000), 'tools')!
    expect(tools.items).toHaveLength(12)
    expect(tools.items.at(-1)?.key).toBe('other')
    expect(tools.items.reduce((s, i) => s + i.tokens, 0)).toBe(tools.tokens)
  })

  it('has no groups for an empty request', () => {
    expect(describeContext([], null, 1000)).toMatchObject({ total: 0, parts: [] })
  })
})
