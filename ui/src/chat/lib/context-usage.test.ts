/** Tests of the context meter's logic: thresholds, change of model, stored reading and number format. */
import { describe, expect, it } from 'vitest'
import { contextView, formatPercent, formatTokens, storedContext } from './context-usage'

/** A reading on a 100k model that summarizes at 84k. */
const reading = (total: number) => ({ total, maxPrompt: 100_000, trigger: 84_000, messageCount: 3, parts: [] })

describe('contextView', () => {
  it('warns by distance from the point where messages get summarized, not from the full window', () => {
    expect(contextView(reading(60_000)).tier).toBe('ok')
    expect(contextView(reading(70_000)).tier).toBe('filling')
    expect(contextView(reading(82_000))).toMatchObject({ tier: 'full', percent: 82, free: 18_000 })
  })

  it('measures the same chat against the model selected now, keeping the reserve', () => {
    expect(contextView(reading(60_000), 200_000)).toMatchObject({ window: 200_000, limit: 184_000, percent: 30, tier: 'ok' })
  })

  it('never goes over 100% when the chat does not fit a smaller model', () => {
    expect(contextView(reading(60_000), 32_000)).toMatchObject({ percent: 100, free: 0, tier: 'full' })
  })

  it('has no limit for a window smaller than the reserve', () => {
    expect(contextView(reading(2_000), 8_000)).toMatchObject({ limit: null, percent: 25, tier: 'ok' })
    expect(contextView({ ...reading(2_000), maxPrompt: 8_000, trigger: 0 }).limit).toBeNull()
  })
})

describe('storedContext', () => {
  it('returns the reading saved with the chat, and null for none or for another shape', () => {
    const saved = { ...reading(10), parts: [{ key: 'prompt', tokens: 10, items: [] }] }
    expect(storedContext({ context_usage: saved })).toEqual(saved)
    expect(storedContext(undefined)).toBeNull()
    expect(storedContext({ context_usage: { total: 5 } })).toBeNull()
    expect(storedContext({ context_usage: { ...saved, parts: [{ key: 'prompt', tokens: 10 }] } })).toBeNull()
  })
})

describe('formats', () => {
  it('shortens tokens in the language of the user', () => {
    expect(formatTokens(950, 'it')).toBe('950')
    expect(formatTokens(42_310, 'it')).toBe('42,3k')
    expect(formatTokens(42_310, 'en')).toBe('42.3k')
    expect(formatTokens(199_999, 'en')).toBe('200k')
    expect(formatTokens(999_990, 'en')).toBe('1M')
    expect(formatTokens(1_048_576, 'en')).toBe('1M')
  })

  it('does not show 0% for something', () => {
    expect([formatPercent(0), formatPercent(0.2), formatPercent(21.4)]).toEqual(['0', '<1', '21'])
  })
})
