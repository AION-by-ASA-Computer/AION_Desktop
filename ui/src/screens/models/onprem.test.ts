/** Tests for the On-Premise tab helpers: how context sizes are shown to the user. */
import { describe, expect, it } from 'vitest'
import { formatTokens } from './onprem'

describe('formatTokens', () => {
  it('shows large contexts in thousands and small counts as they are', () => {
    expect(formatTokens(262144)).toBe('262K')
    expect(formatTokens(32768)).toBe('33K')
    expect(formatTokens(800)).toBe('800')
  })
})
