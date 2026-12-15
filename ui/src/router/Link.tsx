/**
 * `<Link>`: client-side navigation anchor.
 *
 * Role: renders a real `<a href>` (so middle-click, copy link and accessibility keep working) and
 * turns plain left-clicks into History-API navigation instead of a page load. Same props the
 * ported chat-ui components pass to Next's `Link`, minus the Next-only ones (`prefetch`, `scroll`).
 */
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react'
import { isExternalHref, toHref, type UrlObject } from './href'
import { navigate } from './history'

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string | UrlObject
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean
  children?: ReactNode
}

export default function Link({ href, replace, onClick, children, ...rest }: LinkProps) {
  const url = toHref(href)
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    // Leave the browser alone for modified clicks, new-tab targets and external links.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      rest.target === '_blank' ||
      isExternalHref(url)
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
