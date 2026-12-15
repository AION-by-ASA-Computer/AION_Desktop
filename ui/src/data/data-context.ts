/**
 * React context carrying the {@link AppData} ports, plus the `useData` hook.
 *
 * Role: lets hooks and components reach the ports without importing adapters, and lets tests inject
 * a store of their own. The provider component lives in `DataProvider.tsx` (kept apart so this file
 * exports no component and fast refresh keeps working). Used by every hook that talks to a port.
 */
import { createContext, useContext } from 'react'
import type { AppData } from './index'

/** Null outside a provider, so a missing `DataProvider` fails loudly instead of using stale ports. */
export const DataContext = createContext<AppData | null>(null)

/** The ports of the running app. @throws when called outside `DataProvider`. */
export function useData(): AppData {
  const data = useContext(DataContext)
  if (!data) throw new Error('useData must be used within DataProvider')
  return data
}
