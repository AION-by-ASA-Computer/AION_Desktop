/**
 * State and actions of a connector (Gmail, Microsoft 365) for its plugin page.
 *
 * Role: asks the shell who is signed in and runs sign-in, cancel and sign-out. It lives in `PluginReader.tsx` because
 * two sections need it: the account (`ConnectorSetup.tsx`) and the server list, which can try the server only once
 * someone is signed in.
 */
import { useCallback, useEffect, useState } from 'react'

import { useData } from '@/data/data-context'
import type { ConnectorStatus } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { pluginErrorText } from './plugin-form'

/** State and actions of the connector shown on the page. */
export interface ConnectorApi {
  /** Null until the shell answered. */
  status: ConnectorStatus | null
  /** The sign-in is waiting for the user in the browser. */
  signingIn: boolean
  /** Why the last action failed, already translated. */
  error: string | null
  refresh: () => void
  signIn: () => Promise<void>
  cancel: () => void
  signOut: () => Promise<void>
}

/** Follows connector `pluginId`; null for a plugin that is not one (hooks cannot be called conditionally). */
export function useConnector(pluginId: string | null): ConnectorApi | null {
  const t = useT()
  const { plugins } = useData()
  const [status, setStatus] = useState<ConnectorStatus | null>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(() => {
    if (!pluginId) return
    plugins
      .connectorStatus(pluginId)
      .then(setStatus)
      .catch((err: unknown) => setError(pluginErrorText(err, t)))
  }, [plugins, pluginId, t])
  useEffect(refresh, [refresh])

  if (!pluginId) return null
  return {
    status,
    signingIn,
    error,
    refresh,
    signIn: async () => {
      setSigningIn(true)
      setError(null)
      try {
        setStatus(await plugins.connectorSignIn(pluginId))
      } catch (err) {
        setError(pluginErrorText(err, t))
      } finally {
        setSigningIn(false)
      }
    },
    cancel: () => void plugins.connectorCancel(),
    signOut: async () => {
      setError(null)
      try {
        setStatus(await plugins.connectorSignOut(pluginId))
      } catch (err) {
        setError(pluginErrorText(err, t))
      }
    },
  }
}
