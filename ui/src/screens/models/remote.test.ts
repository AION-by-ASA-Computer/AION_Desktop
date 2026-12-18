/** Tests for the Remote tab helpers: names, defaults, and when the form may test or save. */
import { describe, expect, it } from 'vitest'
import { canSave, inferParams, resolveParams, canTest, formatModelDisplayName, formatTokens, needsBaseUrl, parseTokens, suggestName, type FormState } from './remote'

const base: FormState = { kind: 'openai', baseUrl: '', apiKey: '', modelId: '', displayName: '', keyAlreadyStored: false }

describe('formatTokens', () => {
  it('shows large contexts in thousands and small counts as they are', () => {
    expect(formatTokens(262144)).toBe('262K')
    expect(formatTokens(32768)).toBe('33K')
    expect(formatTokens(800)).toBe('800')
  })
})

describe('model names', () => {
  it('capitalizes words and keeps known acronyms upper-case', () => {
    expect(formatModelDisplayName('gpt-4o-mini')).toBe('GPT 4o Mini')
    expect(formatModelDisplayName('claude-sonnet-4-5')).toBe('Claude Sonnet 4 5')
    expect(formatModelDisplayName('org/some_model')).toBe('Some Model')
  })
  it('prefers the name the provider gives', () => {
    expect(suggestName({ id: 'x-y', display_name: 'Provider Name' })).toBe('Provider Name')
    expect(suggestName({ id: 'x-y', display_name: null })).toBe('X Y')
  })
})

describe('form rules', () => {
  it('only compatible servers need an address', () => {
    expect(needsBaseUrl('openai_compatible')).toBe(true)
    expect(needsBaseUrl('gemini')).toBe(false)
  })
  it('official providers need a key to test; compatible ones may test without', () => {
    expect(canTest(base)).toBe(false)
    expect(canTest({ ...base, apiKey: 'sk' })).toBe(true)
    expect(canTest({ ...base, kind: 'openai_compatible' })).toBe(false) // address missing
    expect(canTest({ ...base, kind: 'openai_compatible', baseUrl: 'http://h' })).toBe(true)
  })
  it('a stored key lets the field stay empty', () => {
    expect(canTest({ ...base, keyAlreadyStored: true })).toBe(true)
  })
  it('saving needs a key, a model and a name', () => {
    const ok = { ...base, apiKey: 'k', modelId: 'm', displayName: 'M' }
    expect(canSave(ok)).toBe(true)
    expect(canSave({ ...ok, modelId: '' })).toBe(false)
    expect(canSave({ ...ok, displayName: ' ' })).toBe(false)
    // A compatible server with no key typed still needs some value to save.
    expect(canSave({ ...ok, kind: 'openai_compatible', baseUrl: 'http://h', apiKey: '' })).toBe(false)
  })
})

describe('parseTokens', () => {
  it('returns null for empty, invalid or non-positive input', () => {
    expect(parseTokens('')).toBeNull()
    expect(parseTokens('abc')).toBeNull()
    expect(parseTokens('0')).toBeNull()
    expect(parseTokens('4096.4')).toBe(4096)
  })
})

describe('automatic advanced parameters', () => {
  it('guesses limits and capabilities of known model families', () => {
    expect(inferParams('openai', 'gpt-4o-mini')).toMatchObject({ context_window: 128_000, vision: true, reasoning: false })
    expect(inferParams('openai', 'o3')).toMatchObject({ reasoning: true })
    expect(inferParams('anthropic', 'claude-sonnet-4-5')).toMatchObject({ context_window: 200_000, reasoning: true, vision: true })
    expect(inferParams('gemini', 'gemini-2.5-pro')).toMatchObject({ context_window: 1_048_576, reasoning: true })
  })
  it('uses safe defaults for compatible servers and guesses nothing for unknown OpenAI ids', () => {
    expect(inferParams('openai', 'my-model').context_window).toBeNull()
    expect(inferParams('openai_compatible', 'gpt-4o')).toEqual({ context_window: 128_000, max_output_tokens: 16_384, reasoning: false, vision: false })
  })
  it('prefers what the provider reported and fills only the gaps', () => {
    const found = { id: 'gpt-4o', display_name: null, context_window: 64_000, max_output_tokens: null, reasoning: false, vision: false }
    expect(resolveParams('openai', 'gpt-4o', found)).toEqual({ context_window: 64_000, max_output_tokens: 16_384, reasoning: false, vision: true })
  })
})
