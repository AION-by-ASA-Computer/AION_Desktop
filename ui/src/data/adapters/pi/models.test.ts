/**
 * Tests of the pi-backed `models` port, against a simulated pi that answers commands.
 */
import { describe, expect, it } from 'vitest'
import type { PiCommand } from './client'
import { createPiModels, isAionProvider } from './models'

/** Simulated pi: records the commands and answers them from a table (rejects unknown ones). */
function fakePi(answers: Record<string, unknown>) {
  const sent: PiCommand[] = []
  return {
    sent,
    request: async <T,>(cmd: PiCommand) => {
      sent.push(cmd)
      if (!(cmd.type in answers)) throw new Error(`no answer for ${cmd.type}`)
      return answers[cmd.type] as T
    },
  }
}

describe('createPiModels', () => {
  /** Scenario: pi lists AION models; the one pi currently uses is flagged as default. */
  it('lists models as provider/id slugs and flags pi\'s current model', async () => {
    const pi = fakePi({
      get_available_models: { models: [{ id: 'm1', provider: 'aion-local', name: 'Model One' }, { id: 'm2', provider: 'aion-remote-openai-abcd1234' }] },
      get_state: { model: { id: 'm2', provider: 'aion-remote-openai-abcd1234' } },
    })
    const list = await createPiModels(pi).list()
    expect(list.map((m) => [m.slug, m.display_name, m.is_default])).toEqual([
      ['aion-local/m1', 'Model One', false],
      ['aion-remote-openai-abcd1234/m2', 'm2', true],
    ])
  })

  /** Scenario: pi also lists leftovers (hand-made provider, built-ins unlocked by a stray key): never offered. */
  it('drops models of providers AION did not configure', async () => {
    const pi = fakePi({
      get_available_models: { models: [{ id: 'a', provider: 'custom' }, { id: 'b', provider: 'anthropic' }, { id: 'c', provider: 'aion-local' }] },
      get_state: { model: { id: 'a', provider: 'custom' } },
    })
    const list = await createPiModels(pi).list()
    expect(list.map((m) => [m.slug, m.is_default])).toEqual([['aion-local/c', false]])
  })

  it('recognises AION providers only', () => {
    expect(isAionProvider('aion-local')).toBe(true)
    expect(isAionProvider('aion-remote-compat-c18fbccf')).toBe(true)
    expect(isAionProvider('aion-ollama')).toBe(false)
    expect(isAionProvider('custom')).toBe(false)
    expect(isAionProvider('llama.cpp')).toBe(false)
  })

  /** Scenario: pi is not running yet, the composer must get an empty list rather than an error. */
  it('returns an empty list when pi cannot answer', async () => {
    expect(await createPiModels(fakePi({})).list()).toEqual([])
  })

  /** Scenario: picking a model splits the slug at the first slash (model ids may contain slashes). */
  it('selects a model by splitting provider and model id', async () => {
    const pi = fakePi({ set_model: {} })
    await createPiModels(pi).select('openrouter/meta/llama')
    expect(pi.sent).toEqual([{ type: 'set_model', provider: 'openrouter', modelId: 'meta/llama' }])
  })

  /** Scenario: a malformed slug must fail loudly instead of sending a bad command. */
  it('rejects a slug without provider', async () => {
    await expect(createPiModels(fakePi({})).select('nope')).rejects.toThrow(/Invalid model slug/)
  })

  /** Scenario: the reasoning level chosen in the composer is forwarded to pi. */
  it('forwards the thinking level', async () => {
    const pi = fakePi({ set_thinking_level: {} })
    await createPiModels(pi).setThinkingLevel('high')
    expect(pi.sent).toEqual([{ type: 'set_thinking_level', level: 'high' }])
  })
})
