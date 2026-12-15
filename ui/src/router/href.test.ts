/** Tests for the href helpers: URL-object serialisation and external-link detection. */
import { describe, expect, it } from 'vitest'
import { isExternalHref, toHref } from './href'

describe('toHref', () => {
  it('returns strings untouched', () => {
    expect(toHref('/c/abc?x=1')).toBe('/c/abc?x=1')
  })

  it('serialises pathname, query and hash, skipping undefined values', () => {
    expect(toHref({ pathname: '/c/abc', query: { thread: 't1', skip: undefined, n: 2 }, hash: '#end' })).toBe(
      '/c/abc?thread=t1&n=2#end',
    )
  })

  it('handles an object with only a pathname', () => {
    expect(toHref({ pathname: '/models' })).toBe('/models')
  })
})

describe('isExternalHref', () => {
  it('flags absolute and protocol-relative URLs', () => {
    expect(isExternalHref('https://example.com')).toBe(true)
    expect(isExternalHref('mailto:a@b.c')).toBe(true)
    expect(isExternalHref('//cdn.example.com/x')).toBe(true)
  })

  it('keeps in-app paths internal', () => {
    expect(isExternalHref('/c/abc')).toBe(false)
    expect(isExternalHref('?x=1')).toBe(false)
  })
})
