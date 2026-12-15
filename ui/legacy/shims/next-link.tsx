/**
 * Shim of `next/link` for the vendored chat-ui (aliased in vite.config.ts).
 *
 * Role: renders a plain `<a>` and performs client-side navigation through the History-API
 * router, so chat-ui links (e.g. SubagentCard) work without Next.js.
 */
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react'
import { navigate } from '../router/history'

/** Subset of Next's `UrlObject` that chat-ui uses. */
interface UrlObject {
  pathname?: string
  query?: Record<string, string | number | boolean | undefined>
  hash?: string
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string | UrlObject
  replace?: boolean
  // Accepted for API compatibility with Next; they have no effect here.
  scroll?: boolean
  prefetch?: boolean
  children?: ReactNode
}

/** Convert a Next-style `href` (string or object) into a URL string. */
function toHref(href: string | UrlObject): string {
  if (typeof href === 'string') return href
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(href.query ?? {})) {
    if (v !== undefined) query.set(k, String(v))
  }
  const qs = query.toString()
  return `${href.pathname ?? ''}${qs ? `?${qs}` : ''}${href.hash ?? ''}`
}

/** Next-compatible `<Link>`. */
export default function Link({ href, replace, scroll: _scroll, prefetch: _prefetch, onClick, children, ...rest }: LinkProps) {
  // `scroll` and `prefetch` are Next-only: destructured away so they never reach the DOM `<a>`.
  const url = toHref(href)
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    // Leave the browser alone for modified clicks, new-tab targets and external links.
    const external = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      rest.target === '_blank' ||
      external
    ) {
      return
    }
    event.preventDefault()
    navigate(url, replace)
  }
  return (
    <a {...rest} href={url} onClick={handleClick}>
      {children}
    </a>
  )
}
