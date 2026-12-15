/**
 * Href helpers shared by `<Link>` and the router hooks.
 *
 * Role: the ported chat components pass either a plain string or a Next-style URL object
 * (`{ pathname, query, hash }`) as `href`; this module normalises both to a string and tells
 * whether a URL leaves the app. Pure functions, unit-tested in `href.test.ts`.
 */

/** Subset of Next's `UrlObject` that the ported components use. */
export interface UrlObject {
  pathname?: string
  query?: Record<string, string | number | boolean | undefined>
  hash?: string
}

/** Convert a string or `UrlObject` into a URL string; `undefined` query values are skipped. */
export function toHref(href: string | UrlObject): string {
  if (typeof href === 'string') return href
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(href.query ?? {})) {
    if (v !== undefined) query.set(k, String(v))
  }
  const qs = query.toString()
  return `${href.pathname ?? ''}${qs ? `?${qs}` : ''}${href.hash ?? ''}`
}

/** True for absolute URLs (`https:`, `mailto:`, ...) and protocol-relative ones (`//host`). */
export function isExternalHref(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
}
