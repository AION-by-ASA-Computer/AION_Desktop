/**
 * Provider that creates the app's adapters once and exposes them through `useData`.
 *
 * Role: mounted at the top of `App`, so the in-memory store (and later the pi adapters) live for the
 * whole session. Tests may pass `value` to inject their own ports.
 */
import { useState, type ReactNode } from 'react'
import { DataContext } from './data-context'
import { createAppData, type AppData } from './index'

/**
 * @param value optional ready-made ports (tests); by default `createAppData()` runs once per mount
 */
export function DataProvider({ children, value }: { children: ReactNode; value?: AppData }) {
  // Lazy initialiser: the store must be created once, not on every render.
  const [data] = useState<AppData>(() => value ?? createAppData())
  return <DataContext.Provider value={data}>{children}</DataContext.Provider>
}
