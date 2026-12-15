/** Public surface of the router: import from `@/router`, never from the individual files. */
export { default as Link } from './Link'
export type { LinkProps } from './Link'
export { useRouter, usePathname, useSearchParams } from './hooks'
export type { AppRouter } from './hooks'
export { navigate } from './history'
