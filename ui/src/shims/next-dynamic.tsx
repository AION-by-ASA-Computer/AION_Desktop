/**
 * Shim of `next/dynamic` for the vendored chat-ui (aliased in vite.config.ts).
 *
 * Role: implements `dynamic(loader, { loading })` on top of `React.lazy` + `Suspense`, which is
 * what Next does under the hood. Used by chat-ui to code-split heavy widgets (charts, PDF viewer,
 * mermaid), which also keeps the initial bundle small.
 */
import { createElement, lazy, Suspense } from 'react'
import type { ComponentType, ReactNode } from 'react'

/** Options of Next's `dynamic()` that matter here; `ssr` is accepted and ignored (no SSR). */
interface DynamicOptions {
  loading?: ComponentType<{ isLoading?: boolean; pastDelay?: boolean; error?: unknown }> | (() => ReactNode)
  ssr?: boolean
}

/** A loader may resolve to the component itself or to a module with a `default` export. */
type Loader<P> = () => Promise<ComponentType<P> | { default: ComponentType<P> }>

/**
 * Create a lazily loaded component.
 *
 * @param loader dynamic import returning the component or `{ default }`
 * @param options `loading` is rendered as the Suspense fallback while the chunk loads
 */
export default function dynamic<P extends object = object>(
  loader: Loader<P>,
  options: DynamicOptions = {},
): ComponentType<P> {
  const LazyComponent = lazy(async () => {
    const mod = await loader()
    // Normalise the "component itself" form to the `{ default }` shape React.lazy needs.
    return 'default' in (mod as object) ? (mod as { default: ComponentType<P> }) : { default: mod as ComponentType<P> }
  })
  const Loading = options.loading
  const fallback = Loading ? createElement(Loading as ComponentType<object>) : null
  return function DynamicComponent(props: P) {
    // `createElement` keeps the generic props type intact for the lazy component.
    return <Suspense fallback={fallback}>{createElement(LazyComponent as ComponentType<P>, props)}</Suspense>
  }
}
