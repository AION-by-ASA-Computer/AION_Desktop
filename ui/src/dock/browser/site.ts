/**
 * How the browser bar names a page: the site first, the rest of the address after it.
 *
 * Pure helpers of `AddressField.tsx` and `BrowserTabs.tsx`, kept apart so they can be unit-tested.
 */

/** An address split for reading. */
export interface SiteAddress {
  /** Host without `www.`; the whole address when it is not a web page. */
  site: string
  /** Path, query and fragment; empty for the home page of a site. */
  rest: string
  /** Plain `http`: worth saying, since the scheme is hidden otherwise. Never for this computer. */
  insecure: boolean
}

/** Splits an address for the bar; null when there is nothing to show (a blank tab). */
export function siteAddress(url: string): SiteAddress | null {
  if (!url || url === 'about:blank') return null
  try {
    const { protocol, host, hostname, pathname, search, hash } = new URL(url)
    if (protocol !== 'http:' && protocol !== 'https:') return { site: url, rest: '', insecure: false }
    const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost')
    const rest = pathname + search + hash
    return { site: host.replace(/^www\./, ''), rest: rest === '/' ? '' : rest, insecure: protocol === 'http:' && !local }
  } catch {
    return { site: url, rest: '', insecure: false }
  }
}

/** The mark of a site: its initial and a hue that is always the same for that site. */
export function siteMark(url: string): { letter: string; hue: number } | null {
  if (!/^https?:/.test(url)) return null
  const site = siteAddress(url)?.site
  if (!site) return null
  let hash = 0
  for (const char of site) hash = (hash * 31 + char.codePointAt(0)!) % 360
  return { letter: site[0]!.toUpperCase(), hue: hash }
}
