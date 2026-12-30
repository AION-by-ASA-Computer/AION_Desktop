/**
 * Tests of the download list helpers of the Browser panel's downloads strip.
 */
import { describe, expect, it } from 'vitest'
import { downloadPercent, mergeDownload, type BrowserDownload } from './downloads'

const d = (id: string, over: Partial<BrowserDownload> = {}): BrowserDownload => ({
  id,
  name: `${id}.pdf`,
  path: '',
  session: null,
  state: 'progress',
  received: 0,
  total: 0,
  ...over,
})

describe('mergeDownload', () => {
  it('puts a new download on top', () => {
    expect(mergeDownload([d('a')], d('b')).map((x) => x.id)).toEqual(['b', 'a'])
  })

  it('replaces an update in place, keeping the order', () => {
    const list = mergeDownload([d('b'), d('a')], d('a', { state: 'completed', name: 'a (1).pdf' }))
    expect(list.map((x) => x.id)).toEqual(['b', 'a'])
    expect(list[1].name).toBe('a (1).pdf')
  })
})

describe('downloadPercent', () => {
  it('is unknown when the site gave no size', () => {
    expect(downloadPercent(d('a', { received: 50 }))).toBeNull()
  })

  it('rounds and never passes 100', () => {
    expect(downloadPercent(d('a', { received: 1, total: 3 }))).toBe(33)
    expect(downloadPercent(d('a', { received: 5, total: 4 }))).toBe(100)
  })
})
