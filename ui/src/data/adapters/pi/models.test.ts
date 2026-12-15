/**
 * Tests of the pi-backed `models` port, against a simulated pi that answers commands.
 */
import { describe, expect, it } from 'vitest'
import type { PiCommand } from './client'
import { createPiModels } from './models'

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
  /** Scenario: pi lists models; the one pi currently uses is flagged as default. */
  it('lists models as provider/id slugs and flags pi\'s current model', async () => {
    const pi = fakePi({
      get_available_models: { models: [{ id: 'm1', provider: 'anthropic', name: 'Model One' }, { id: 'm2', provider: 'openai' }] },
      get_state: { model: { id: 'm2', provider: 'openai' } },
    })
    const list = await createPiModels(pi).list()
    expect(list.map((m) => [m.slug, m.display_name, m.is_default])).toEqual([
      ['anthropic/m1', 'Model One', false],
      ['openai/m2', 'm2', true],
    ])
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
