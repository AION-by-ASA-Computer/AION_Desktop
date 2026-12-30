/** Tests of how the browser bar names a page (site.ts). */
import { describe, expect, it } from 'vitest'

import { siteAddress, siteMark } from './site'

describe('siteAddress', () => {
  /** The site comes first, without the parts that are the same everywhere. */
  it('splits a web address', () => {
    expect(siteAddress('https://www.google.com/')).toEqual({ site: 'google.com', rest: '', insecure: false })
    expect(siteAddress('https://a.it:8443/x?q=1#y')).toEqual({ site: 'a.it:8443', rest: '/x?q=1#y', insecure: false })
  })

  /** Hiding the scheme must not hide that a page is not protected; a local server is no risk. */
  it('tells plain http', () => {
    expect(siteAddress('http://a.it/')?.insecure).toBe(true)
    expect(siteAddress('http://localhost:3000/')?.insecure).toBe(false)
    expect(siteAddress('http://127.0.0.1/')?.insecure).toBe(false)
    // A site cannot pass for this computer by its name.
    expect(siteAddress('http://localhost.evil.it/')?.insecure).toBe(true)
  })

  /** Whatever is not a web page is shown as it is; a blank tab shows nothing. */
  it('keeps other addresses whole', () => {
    expect(siteAddress('chrome-error://chromewebdata/')?.site).toBe('chrome-error://chromewebdata/')
    expect(siteAddress('not a url')?.site).toBe('not a url')
    expect(siteAddress('about:blank')).toBeNull()
    expect(siteAddress('')).toBeNull()
  })
})

describe('siteMark', () => {
  /** Two pages of one site have the same mark; what is not a site has none. */
  it('depends on the site only', () => {
    expect(siteMark('https://www.a.it/x')).toEqual(siteMark('https://a.it/y'))
    expect(siteMark('https://a.it/')?.letter).toBe('A')
    expect(siteMark('about:blank')).toBeNull()
  })
})
