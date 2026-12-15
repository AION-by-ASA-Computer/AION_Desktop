/**
 * Shim of `next/navigation` for the vendored chat-ui (aliased in vite.config.ts).
 *
 * Role: gives chat-ui components the hooks they expect from Next.js, backed by the light
 * History-API router in src/router/history.ts. Only the subset chat-ui really uses is provided:
 * `useRouter`, `usePathname`, `useSearchParams`, `useParams`, `redirect` and `notFound`.
 */
import { useMemo, useSyncExternalStore } from 'react'
import { getPathname, getSearch, navigate, subscribeLocation } from '../router/history'

/** Options accepted (and mostly ignored) by Next's `router.push` / `router.replace`. */
interface NavigateOptions {
  scroll?: boolean
}

/** Router object returned by {@link useRouter}; stable across renders. */
export interface AppRouterInstance {
  push(href: string, options?: NavigateOptions): void
  replace(href: string, options?: NavigateOptions): void
  back(): void
  forward(): void
  refresh(): void
  prefetch(href: string): void
}

// One module-level instance: the router holds no per-component state.
const router: AppRouterInstance = {
  push: (href) => navigate(href),
  replace: (href) => navigate(href, true),
  back: () => history.back(),
  forward: () => history.forward(),
  // Nothing to refresh or prefetch: there is no server rendering in the desktop app.
  refresh: () => {},
  prefetch: () => {},
}

/** Next-compatible `useRouter()`. */
export function useRouter(): AppRouterInstance {
  return router
}

/** Next-compatible `usePathname()`: re-renders on every navigation. */
export function usePathname(): string {
  return useSyncExternalStore(subscribeLocation, getPathname)
}

/** Next-compatible `useSearchParams()`: read-only `URLSearchParams` of the current location. */
export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(subscribeLocation, getSearch)
  // Memoised on the raw string so consumers get a stable object between navigations.
  return useMemo(() => new URLSearchParams(search), [search])
}

/** Next-compatible `useParams()`: the desktop app has no dynamic route segments (yet). */
export function useParams<T extends Record<string, string> = Record<string, string>>(): T {
  return {} as T
}

/** Next-compatible `redirect()`: navigates (replacing the entry) instead of throwing. */
export function redirect(href: string): void {
  navigate(href, true)
}

/** Next-compatible `notFound()`: there is no 404 page, so it is reported as an error. */
export function notFound(): never {
  throw new Error('notFound() called: the desktop app has no 404 page')
}
