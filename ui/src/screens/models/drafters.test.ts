/** Covers drafter suggestions per model family and the family-compatibility check. */
import { describe, expect, it } from 'vitest'
import { sameFamily, suggestDrafter } from './drafters'

const m = (model_id: string, name: string) => ({ model_id, name })

describe('drafters', () => {
  it('suggests the family drafter for known families', () => {
    expect(suggestDrafter(m('qwen3-8b', 'Qwen3 8B'))?.repo).toBe('unsloth/Qwen3-0.6B-GGUF')
    expect(suggestDrafter(m('hf-x-qwen3-30b-a3b-instruct-2507-gguf', 'Qwen3 30B'))?.family).toBe('Qwen3')
    expect(suggestDrafter(m('gemma-3-12b-it', 'Gemma 3 12B'))?.family).toBe('Gemma 3')
    expect(suggestDrafter(m('llama-3.2-3b-instruct', 'Llama 3.2 3B'))?.family).toBe('Llama 3')
  })

  it('does not confuse Qwen3 with Qwen2.5 and never guesses unknown families', () => {
    expect(suggestDrafter(m('qwen2.5-7b', 'Qwen2.5 7B'))?.family).toBe('Qwen2.5')
    expect(suggestDrafter(m('nanbeige4.3-3b', 'Nanbeige4.3 3B'))).toBeNull()
  })

  it('offers nothing for a model that is already drafter-sized', () => {
    expect(suggestDrafter(m('qwen3-0.6b', 'Qwen3 0.6B'))).toBeNull()
  })

  it('knows which installed models share the vocabulary', () => {
    expect(sameFamily(m('qwen3-8b', 'Qwen3 8B'), m('hf-unsloth-qwen3-0.6b-gguf', 'Qwen3-0.6B'))).toBe(true)
    expect(sameFamily(m('qwen3-8b', 'Qwen3 8B'), m('gemma-3-4b-it', 'Gemma 3 4B'))).toBe(false)
  })
})
