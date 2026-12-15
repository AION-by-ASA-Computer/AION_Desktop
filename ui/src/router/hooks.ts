/**
 * Router hooks of the desktop UI (`useRouter`, `usePathname`, `useSearchParams`).
 *
 * Role: the same names and shapes the ported chat-ui components were written against (they came
 * from Next.js), implemented over the History-API store in `history.ts` so the components need no
 * change. Only the subset actually used is provided; add more only when a ported file needs it.
 * Used by every screen and by `Link.tsx`.
 */
import { useMemo, useSyncExternalStore } from 'react'
import { getPathname, getSearch, navigate, subscribeLocation } from './history'

/** Imperative navigation handle returned by {@link useRouter}; one stable instance for the app. */
export interface AppRouter {
  push(href: string): void
  replace(href: string): void
  back(): void
  forward(): void
}

// Module-level: the router holds no per-component state, so every caller gets the same object
// (stable identity keeps it safe in hook dependency arrays).
const router: AppRouter = {
  push: (href) => navigate(href),
  replace: (href) => navigate(href, true),
  back: () => history.back(),
  forward: () => history.forward(),
}

/** Imperative router (`push`, `replace`, `back`, `forward`). */
export function useRouter(): AppRouter {
  return router
}

/** Current path without query string; re-renders on every navigation. */
export function usePathname(): string {
  return useSyncExternalStore(subscribeLocation, getPathname)
}

/** Read-only `URLSearchParams` of the current location; stable between navigations that keep the query. */
export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(subscribeLocation, getSearch)
  return useMemo(() => new URLSearchParams(search), [search])
}
